"""
main.py - FastAPI Offline Edge Entrypoint for MedicScribe EMS

EDGE COMPUTING ARCHITECTURE & ASYNC DESIGN:
1. Pure Offline Operation:
   - Zero outbound requests to cloud LLM or ASR providers.
   - Runs `stt_engine` (Silero VAD ONNX + faster-whisper INT8 + ITN) and
     Field-to-Record Text-to-JSON (`nlp`) locally on CPU.

2. Async I/O with asyncio.to_thread() / run_in_threadpool():
   - CPU-intensive ASR inference, clinical extraction, and fpdf2 PDF rendering
     execute in worker threads so the FastAPI event loop remains responsive.

3. Zero-Copy In-Memory Audio Routing:
   - Reads raw browser (WebM/Ogg) and Android (WAV/M4A/MP4/3GP) audio bytes into RAM
     and decodes directly via io.BytesIO without temp files.

4. Cryptographic Non-Repudiation:
   - Every encounter is SHA-256 hashed and chained into the local SQLite audit ledger.
"""

import asyncio
import base64
import json
import os
import re
import sqlite3
import time
import uuid
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from fastapi import FastAPI, File, Form, HTTPException, Response, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.concurrency import run_in_threadpool
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from ai_engine import edge_ai_instance
from ledger import ledger_instance
from normalizer import convert_to_fhir_bundle, normalize_clinical_data
from pdf_generator import generate_handover_pdf
from schemas import (
    AuditBlock,
    ClinicalExtraction,
    GeneratePDFRequest,
    LedgerVerificationResult,
    ProcessNoteRequest,
    ProcessNoteResponse,
    TranscribeResponse,
)
from stt_engine.pipeline import TranscriptionEvent


app = FastAPI(
    title="MedicScribe EMS • Offline Edge Clinical Scribe",
    description="Offline Edge AI for stt-engine Voice Transcriptions, Field-to-Record Clinical JSON, FHIR-lite Bundles, fpdf2 Handover Sheets, and SHA-256 Ledger",
    version="2.0.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ============================================================================
# SHARED PIPELINE FINALIZER
# ============================================================================

async def _run_text_to_record_pipeline(
    *,
    transcript: str,
    encounter_id: Optional[str],
    call_sign: Optional[str],
    start_total: float,
    asr_time_ms: Optional[float] = None,
    asr_meta: Optional[Dict[str, Any]] = None,
) -> ProcessNoteResponse:
    """Shared extraction, normalization, FHIR synthesis, and SHA-256 ledger chaining."""
    enc_id = encounter_id or f"EMS-{datetime.now().strftime('%Y%m%d')}-{uuid.uuid4().hex[:6].upper()}"
    resolved_unit = call_sign or "Medic 1"

    t_slm = time.perf_counter()
    raw_extraction, slm_meta = await asyncio.to_thread(
        edge_ai_instance.extract_clinical_data,
        transcript=transcript,
    )
    slm_time_ms = (time.perf_counter() - t_slm) * 1000.0

    raw_extraction.patient.incident_id = enc_id
    if not raw_extraction.patient.call_sign_or_unit or call_sign:
        raw_extraction.patient.call_sign_or_unit = resolved_unit

    normalized_clinical = normalize_clinical_data(raw_extraction)
    fhir_bundle = convert_to_fhir_bundle(normalized_clinical, encounter_id=enc_id)

    ledger_payload = {
        "encounter_id": enc_id,
        "call_sign": normalized_clinical.patient.call_sign_or_unit or resolved_unit,
        "transcript": transcript,
        "clinical_data": normalized_clinical.model_dump(),
        "fhir_bundle_id": fhir_bundle.id,
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }
    audit_block = await asyncio.to_thread(
        ledger_instance.append_record,
        encounter_id=enc_id,
        clinical_payload=ledger_payload,
    )

    total_elapsed_ms = (time.perf_counter() - start_total) * 1000.0
    edge_metrics: Dict[str, Any] = {
        "slm_duration_ms": round(slm_time_ms, 1),
        "slm_engine": slm_meta.get("engine", "field-to-record-nlp"),
        "text_to_json_engine": slm_meta.get("engine", "field-to-record-nlp"),
        "grammar_constrained": slm_meta.get("grammar_constrained", False),
        "events_extracted": slm_meta.get("events_extracted", 0),
        "observations_extracted": slm_meta.get("observations_extracted", 0),
    }
    if asr_meta is not None:
        edge_metrics.update({
            "asr_duration_ms": round(asr_time_ms or 0.0, 1),
            "asr_engine": asr_meta.get("engine", "stt-engine"),
            "asr_model": asr_meta.get("model", edge_ai_instance.whisper_model_size),
            "vad_filtered": asr_meta.get("vad_filtered", False),
            "vad_backend": asr_meta.get("vad_backend", "silero"),
            "container_format": asr_meta.get("container_format", "unknown"),
        })

    return ProcessNoteResponse(
        success=True,
        encounter_id=enc_id,
        transcript=transcript,
        clinical_data=normalized_clinical,
        fhir_bundle=fhir_bundle,
        audit_block=audit_block,
        processing_time_ms=round(total_elapsed_ms, 1),
        edge_metrics=edge_metrics,
    )


# ============================================================================
# 1. HEALTH & SYSTEM TELEMETRY
# ============================================================================

@app.get("/api/health", tags=["System"])
async def get_health_status() -> Dict[str, Any]:
    """
    Returns edge system health, ASR/Text-to-JSON readiness, hardware threads,
    and cryptographic ledger block height.
    """
    latest_block = ledger_instance.get_latest_block()
    telemetry = edge_ai_instance.get_health_telemetry()
    return {
        "status": "online",
        "mode": "offline-edge",
        **telemetry,
        "ledger_block_height": latest_block.index if latest_block else 0,
        "latest_block_hash": latest_block.block_hash if latest_block else "GENESIS",
        "timestamp": datetime.now(timezone.utc).isoformat(),
    }


# ============================================================================
# 2. AUDIO INGESTION & SPEECH-TO-TEXT (stt_engine ASR)
# ============================================================================

@app.post("/api/transcribe", response_model=TranscribeResponse, tags=["Audio"])
async def transcribe_audio(
    file: UploadFile = File(..., description="Audio recording (WebM, Ogg, WAV PCM, M4A, MP4, 3GP)"),
    language: str = Form("en"),
) -> TranscribeResponse:
    """
    Zero-copy in-memory audio transcription via stt_engine (PyAV/wave -> Silero VAD ONNX ->
    faster-whisper INT8 -> ITN time/number normalization).
    """
    t0 = time.perf_counter()
    audio_bytes = await file.read()
    if not audio_bytes:
        raise HTTPException(status_code=400, detail="Empty audio file provided.")

    try:
        transcript, metadata = await asyncio.to_thread(
            edge_ai_instance.transcribe_audio_stream,
            audio_bytes=audio_bytes,
            language=language,
            filename=file.filename,
        )
    except ValueError as err:
        raise HTTPException(status_code=400, detail=f"Invalid audio stream: {err}") from err
    except Exception as err:
        raise HTTPException(status_code=500, detail=f"Speech transcription failed: {err}") from err

    elapsed_ms = (time.perf_counter() - t0) * 1000.0
    return TranscribeResponse(
        success=True,
        transcript=transcript,
        language=metadata.get("detected_language", language),
        duration_seconds=metadata.get("duration_seconds", 0.0),
        segments=metadata.get("segments", []),
        processing_time_ms=round(elapsed_ms, 1),
        metadata=metadata,
    )


@app.websocket("/ws/transcribe")
async def websocket_realtime_transcribe(websocket: WebSocket) -> None:
    """
    Real-time bidirectional PCM-16LE streaming speech-to-text endpoint.

    Client -> Server:
      - Control JSON: {"type": "start", "encounter_id": "...", "call_sign": "...", "auto_extract": bool, "sample_rate": 16000, "channels": 1, "encoding": "pcm_s16le"}
      - Binary frames: raw 16 kHz mono signed 16-bit LE PCM audio
      - JSON frames: {"type": "pcm16", "data": "<base64>"}, {"type": "stop"}, or {"type": "cancel"}

    Server -> Client:
      - {"type": "ready", "session_id": "...", "sample_rate": 16000, "frame_samples": 512, "encoding": "pcm_s16le"}
      - {"type": "partial", "segment_id": N, "text": "...", "is_speech": true, ...}
      - {"type": "final", "segment_id": N, "text": "...", ...}
      - {"type": "completed", "session_id": "...", "transcript": "...", "clinical_response": {...} | null}
      - {"type": "cancelled", "session_id": "..."}
      - {"type": "error", "message": "..."}
    """
    await websocket.accept()
    loop = asyncio.get_running_loop()
    session_id = uuid.uuid4().hex[:12]
    out_queue: asyncio.Queue[Optional[Dict[str, Any]]] = asyncio.Queue()
    committed_segments: Dict[int, str] = {}
    session = None
    ready_sent = False
    finished_cleanly = False

    encounter_id: Optional[str] = None
    call_sign: Optional[str] = "Medic 1"
    auto_extract = False

    def _on_stt_event(ev: TranscriptionEvent) -> None:
        loop.call_soon_threadsafe(
            out_queue.put_nowait,
            {
                "type": ev.type,
                "segment_id": ev.utterance_id,
                "utterance_id": ev.utterance_id,
                "text": ev.text,
                "is_speech": ev.type == "partial",
                "latency_ms": round(ev.latency_ms, 1),
                "audio_duration_s": round(ev.audio_duration_s, 3),
                "rtf": round(ev.rtf, 3),
            },
        )

    async def _ensure_session_started() -> bool:
        nonlocal session, ready_sent
        if session is None:
            try:
                session = await asyncio.to_thread(edge_ai_instance.create_stream_session, _on_stt_event)
                session.start()
            except Exception as exc:
                try:
                    await websocket.send_json({"type": "error", "message": str(exc)})
                    await websocket.close(code=1011)
                except Exception:
                    pass
                return False
        if not ready_sent:
            ready_sent = True
            await websocket.send_json(
                {
                    "type": "ready",
                    "session_id": session_id,
                    "sample_rate": session.pipeline.config.sample_rate,
                    "frame_samples": session.frame_samples,
                    "encoding": "pcm_s16le",
                }
            )
        return True

    async def _sender_loop() -> None:
        while True:
            item = await out_queue.get()
            if item is None:
                break
            if item.get("type") == "final" and item.get("text"):
                committed_segments[int(item["segment_id"])] = str(item["text"])
            try:
                await websocket.send_json(item)
            except (WebSocketDisconnect, RuntimeError):
                break

    sender_task = asyncio.create_task(_sender_loop())
    try:
        while True:
            msg = await websocket.receive()
            if msg["type"] == "websocket.disconnect":
                break

            raw_bytes = msg.get("bytes")
            if raw_bytes is not None:
                if not await _ensure_session_started():
                    break
                try:
                    await asyncio.to_thread(session.push_pcm16_bytes, raw_bytes)
                except ValueError as limit_err:
                    await websocket.send_json({"type": "error", "message": str(limit_err)})
                    break
                continue

            text_payload = msg.get("text")
            if text_payload is None:
                continue
            try:
                ctrl = json.loads(text_payload)
            except json.JSONDecodeError:
                await websocket.send_json({"type": "error", "message": "Malformed JSON frame"})
                continue

            ctrl_type = ctrl.get("type")
            if ctrl_type == "start":
                if session is None:
                    encounter_id = ctrl.get("encounter_id") or None
                    call_sign = ctrl.get("call_sign") or "Medic 1"
                    auto_extract = bool(ctrl.get("auto_extract", False))
                if not await _ensure_session_started():
                    break
            elif ctrl_type == "pcm16":
                b64_data = ctrl.get("data")
                if isinstance(b64_data, str) and b64_data:
                    if not await _ensure_session_started():
                        break
                    try:
                        raw_pcm = base64.b64decode(b64_data, validate=True)
                    except ValueError:
                        await websocket.send_json({"type": "error", "message": "Invalid base64 PCM chunk"})
                        continue
                    try:
                        await asyncio.to_thread(session.push_pcm16_bytes, raw_pcm)
                    except ValueError as limit_err:
                        await websocket.send_json({"type": "error", "message": str(limit_err)})
                        break
            elif ctrl_type == "cancel":
                finished_cleanly = True
                if session is not None:
                    await asyncio.to_thread(session.cancel)
                committed_segments.clear()
                await out_queue.put(None)
                await sender_task
                try:
                    await websocket.send_json({"type": "cancelled", "session_id": session_id})
                except (WebSocketDisconnect, RuntimeError):
                    pass
                break
            elif ctrl_type == "stop":
                finished_cleanly = True
                stop_t0 = time.perf_counter()
                if session is not None:
                    await asyncio.to_thread(session.stop)
                await out_queue.put(None)
                await sender_task

                final_transcript = " ".join(
                    committed_segments[idx]
                    for idx in sorted(committed_segments)
                    if committed_segments[idx]
                ).strip()

                clinical_payload: Optional[Dict[str, Any]] = None
                if auto_extract and final_transcript:
                    process_resp = await _run_text_to_record_pipeline(
                        transcript=final_transcript,
                        encounter_id=encounter_id,
                        call_sign=call_sign,
                        start_total=stop_t0,
                        asr_meta={
                            "engine": f"stt-engine-stream ({edge_ai_instance.whisper_model_size} int8)",
                            "model": edge_ai_instance.whisper_model_size,
                            "vad_filtered": True,
                            "vad_backend": (
                                edge_ai_instance.stt_config.resolved_vad_path().name
                                if edge_ai_instance.vad_available()
                                else "silero"
                            ),
                            "container_format": "pcm_s16le",
                        },
                    )
                    clinical_payload = process_resp.model_dump()

                try:
                    await websocket.send_json(
                        {
                            "type": "completed",
                            "session_id": session_id,
                            "transcript": final_transcript,
                            "clinical_response": clinical_payload,
                        }
                    )
                except (WebSocketDisconnect, RuntimeError):
                    pass
                break
    except WebSocketDisconnect:
        pass
    finally:
        if session is not None and not finished_cleanly:
            await asyncio.to_thread(session.cancel)
        committed_segments.clear()
        if not sender_task.done():
            await out_queue.put(None)
            try:
                await sender_task
            except Exception:
                pass


# ============================================================================
# 3. CLINICAL EXTRACTION & NORMALIZATION (Field-to-Record Text-to-JSON)
# ============================================================================

@app.post("/api/extract", response_model=ClinicalExtraction, tags=["Extraction"])
async def extract_clinical_info(
    request: ProcessNoteRequest,
) -> ClinicalExtraction:
    """
    Extracts structured EMS clinical entities, negation/status tags, observations,
    and vitals from text and applies clinical slang/timestamp normalization.
    """
    if not request.text.strip():
        raise HTTPException(status_code=400, detail="Text cannot be empty.")

    raw_extraction, _ = await asyncio.to_thread(
        edge_ai_instance.extract_clinical_data,
        transcript=request.text,
    )
    if request.encounter_id:
        raw_extraction.patient.incident_id = request.encounter_id
    if request.call_sign:
        raw_extraction.patient.call_sign_or_unit = request.call_sign

    return normalize_clinical_data(raw_extraction)


# ============================================================================
# 4. END-TO-END PIPELINE (VOICE / AUDIO)
# ============================================================================

@app.post("/api/process-audio", response_model=ProcessNoteResponse, tags=["Pipeline"])
async def process_audio_pipeline(
    file: UploadFile = File(...),
    encounter_id: Optional[str] = Form(None),
    call_sign: Optional[str] = Form("Medic 1"),
) -> ProcessNoteResponse:
    """
    Complete Edge Pipeline for Voice Dictation:
    1. In-memory decoding (WebM/Ogg/WAV/M4A/3GP/MP4) -> Silero VAD -> faster-whisper INT8 + ITN
    2. Field-to-Record Text-to-JSON extraction (+ optional GBNF SLM)
    3. EMS slang & relative time normalization
    4. HL7 FHIR-lite Bundle generation
    5. SHA-256 Cryptographic Audit Ledger chaining
    """
    start_total = time.perf_counter()
    audio_bytes = await file.read()
    if not audio_bytes:
        raise HTTPException(status_code=400, detail="Empty audio payload received.")

    t_asr = time.perf_counter()
    try:
        transcript, asr_meta = await asyncio.to_thread(
            edge_ai_instance.transcribe_audio_stream,
            audio_bytes=audio_bytes,
            filename=file.filename,
        )
    except ValueError as err:
        raise HTTPException(status_code=400, detail=f"Unsupported or corrupted audio payload: {err}") from err

    asr_time_ms = (time.perf_counter() - t_asr) * 1000.0
    if not transcript.strip():
        raise HTTPException(
            status_code=422,
            detail="No intelligible speech detected in audio recording. Please speak clearly or enter typed notes.",
        )

    return await _run_text_to_record_pipeline(
        transcript=transcript,
        encounter_id=encounter_id,
        call_sign=call_sign,
        start_total=start_total,
        asr_time_ms=asr_time_ms,
        asr_meta=asr_meta,
    )


# ============================================================================
# 5. END-TO-END PIPELINE (TYPED / TEXT NOTES)
# ============================================================================

@app.post("/api/process-text", response_model=ProcessNoteResponse, tags=["Pipeline"])
async def process_text_pipeline(
    request: ProcessNoteRequest,
) -> ProcessNoteResponse:
    """
    Processes typed EMS narrative notes through Field-to-Record Text-to-JSON,
    EMS normalizer, FHIR-lite bundler, and SHA-256 cryptographic ledger.
    """
    start_total = time.perf_counter()
    if not request.text.strip():
        raise HTTPException(status_code=400, detail="Clinical note text cannot be empty.")

    return await _run_text_to_record_pipeline(
        transcript=request.text,
        encounter_id=request.encounter_id,
        call_sign=request.call_sign,
        start_total=start_total,
    )


# ============================================================================
# 6. DOCUMENT GENERATION: TAMPER-EVIDENT PDF (fpdf2)
# ============================================================================

def _pdf_filename(encounter_id: str, block_index: Optional[int] = None) -> str:
    safe_id = re.sub(r"[^A-Za-z0-9_.-]", "_", encounter_id).strip("._") or "incident"
    suffix = f"_block_{block_index}" if block_index is not None else ""
    return f"handover_{safe_id}{suffix}.pdf"


def _pdf_headers(
    filename: str,
    block: Optional[AuditBlock],
    verified: bool,
    detail: str,
    verification_status: Optional[str] = None,
) -> Dict[str, str]:
    safe_detail = re.sub(r"[\r\n]", " ", detail)[:500]
    headers = {
        "Content-Disposition": f'attachment; filename="{filename}"',
        "Cache-Control": "no-store",
        "Pragma": "no-cache",
        "X-Ledger-Verified": str(verified).lower(),
        "X-Ledger-Verification-Status": verification_status or (
            "VERIFIED" if verified else "PROVISIONAL_UNVERIFIED"
        ),
        "X-Ledger-Verification-Detail": safe_detail,
        "Access-Control-Expose-Headers": (
            "Content-Disposition, X-Audit-Block-Index, X-Block-Hash, "
            "X-Ledger-Verified, X-Ledger-Verification-Status, "
            "X-Ledger-Verification-Detail, X-Block-Index"
        ),
    }
    headers["X-Block-Index"] = str(block.index) if block else ""
    if block:
        headers["X-Audit-Block-Index"] = str(block.index)
        if verified:
            headers["X-Block-Hash"] = block.block_hash
    return headers


async def _verify_pdf_block(
    block: Optional[AuditBlock],
    clinical_data: ClinicalExtraction,
    call_sign: Optional[str] = None,
    encounter_id: Optional[str] = None,
    fhir_bundle_id: Optional[str] = None,
    transcript: Optional[str] = None,
) -> tuple[bool, str]:
    if not block:
        return False, "No ledger block supplied; this is a standalone export."
    try:
        chain_result = await run_in_threadpool(ledger_instance.verify_integrity)
        stored = await run_in_threadpool(ledger_instance.get_block_by_encounter_id, block.encounter_id)
        if not chain_result.is_valid:
            return False, chain_result.message
        if stored is None or stored.index != block.index or stored.model_dump() != block.model_dump():
            return False, "Supplied audit block does not match the current ledger record."
        if encounter_id and encounter_id != stored.encounter_id:
            return False, "Encounter ID does not match the supplied ledger block."
        stored_clinical = stored.payload.get("clinical_data")
        if stored_clinical != clinical_data.model_dump():
            return False, "Clinical data does not match the verified ledger payload."
        stored_call_sign = stored.payload.get("call_sign") or (
            stored_clinical.get("patient", {}).get("call_sign_or_unit")
        )
        if call_sign and stored_call_sign and call_sign != stored_call_sign:
            return False, "Call sign does not match the verified ledger payload."
        if fhir_bundle_id and fhir_bundle_id != stored.payload.get("fhir_bundle_id"):
            return False, "FHIR Bundle ID does not match the verified ledger payload."
        if transcript and transcript != stored.payload.get("transcript"):
            return False, "Transcript does not match the verified ledger payload."
        return True, "Clinical data and audit block match a verified ledger chain."
    except (ValueError, TypeError, sqlite3.Error) as exc:
        return False, f"Ledger verification could not validate the supplied block: {exc}"


@app.post("/api/generate-pdf", tags=["PDF"])
async def generate_pdf_endpoint(req: GeneratePDFRequest) -> Response:
    """Renders a tamper-evident clinical handover PDF in-memory with SHA-256 verification."""
    try:
        audit_block = req.audit_block
        encounter_id = (
            req.encounter_id
            or (audit_block.encounter_id if audit_block else req.clinical_data.patient.incident_id)
            or "UNASSIGNED"
        )
        requested_call_sign = req.call_sign or req.clinical_data.patient.call_sign_or_unit
        verified, detail = await _verify_pdf_block(
            audit_block,
            req.clinical_data,
            requested_call_sign,
            encounter_id,
            req.fhir_bundle_id,
            req.transcript,
        )
        pdf_bytes = await run_in_threadpool(
            generate_handover_pdf,
            clinical_data=req.clinical_data,
            audit_block=audit_block,
            encounter_id=encounter_id,
            call_sign=requested_call_sign,
            fhir_bundle_id=req.fhir_bundle_id or (
                audit_block.payload.get("fhir_bundle_id") if audit_block else None
            ),
            transcript=req.transcript or (
                audit_block.payload.get("transcript") if audit_block else None
            ),
            verification_status="VERIFIED" if verified else "PROVISIONAL_UNVERIFIED",
            verification_detail=detail,
        )
        return Response(
            content=pdf_bytes,
            media_type="application/pdf",
            headers=_pdf_headers(
                _pdf_filename(encounter_id, audit_block.index if audit_block else None),
                audit_block,
                verified,
                detail,
            ),
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"PDF generation failed: {str(e)}")


@app.get("/api/download-pdf/{encounter_id}", tags=["PDF"])
async def download_pdf_by_encounter(
    encounter_id: str,
    inline: bool = False,
    include_transcript: bool = True,
) -> Response:
    """Direct GET download for handover PDF by encounter ID."""
    block = await run_in_threadpool(ledger_instance.get_block_by_encounter_id, encounter_id)
    if not block:
        raise HTTPException(status_code=404, detail=f"No record found for encounter: {encounter_id}")

    try:
        raw_clinical = block.payload.get("clinical_data", {})
        clinical_data = ClinicalExtraction.model_validate(raw_clinical)
        call_sign = (
            block.payload.get("call_sign")
            or clinical_data.patient.call_sign_or_unit
            or "Medic 1"
        )
        try:
            chain_result = await run_in_threadpool(ledger_instance.verify_integrity)
            verified = chain_result.is_valid
            detail = chain_result.message
            if verified:
                verified_block = await run_in_threadpool(
                    ledger_instance.get_block_by_encounter_id, encounter_id
                )
                if verified_block is None or verified_block.model_dump() != block.model_dump():
                    verified = False
                    detail = "Retrieved block changed during ledger verification."
        except (ValueError, TypeError, sqlite3.Error) as exc:
            verified = False
            detail = f"Ledger verification failed: {exc}"
        if verified and block.payload.get("clinical_data") != clinical_data.model_dump():
            verified = False
            detail = "Stored clinical data does not match the ledger block payload."

        pdf_bytes = await run_in_threadpool(
            generate_handover_pdf,
            clinical_data=clinical_data,
            audit_block=block,
            encounter_id=encounter_id,
            call_sign=call_sign,
            fhir_bundle_id=block.payload.get("fhir_bundle_id"),
            transcript=block.payload.get("transcript") if include_transcript else None,
            include_transcript=include_transcript,
            verification_status="VERIFIED" if verified else "TAMPER_DETECTED",
            verification_detail=detail,
        )

        headers = _pdf_headers(_pdf_filename(encounter_id, block.index), block, verified, detail)
        if not verified:
            headers["X-Ledger-Verification-Status"] = "TAMPER_DETECTED"
        headers["Content-Disposition"] = (
            f'{"inline" if inline else "attachment"}; '
            f'filename="{_pdf_filename(encounter_id, block.index)}"'
        )
        return Response(content=pdf_bytes, media_type="application/pdf", headers=headers)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"PDF compilation failed: {str(e)}")


# ============================================================================
# 7. PATIENT HISTORY & MULTI-PATIENT RETRIEVAL
# ============================================================================

class PatientHistorySummary(BaseModel):
    encounter_id: str
    block_index: int
    timestamp: str
    patient: Dict[str, Any]
    vitals_summary: Optional[str] = None
    medications_count: int = 0
    medications: List[str] = []
    procedures_count: int = 0
    procedures: List[str] = []
    observations_count: int = 0
    alerts_count: int = 0
    narrative_summary: Optional[str] = None
    transcript: Optional[str] = None
    fhir_bundle_id: Optional[str] = None
    download_url: str
    clinical_data: Dict[str, Any]
    audit_block: Dict[str, Any]


@app.get("/api/patient-history", response_model=List[PatientHistorySummary], tags=["History"])
async def get_patient_history(limit: int = 100) -> List[PatientHistorySummary]:
    """Returns structured patient history records tailored for triage nurses and paramedics."""
    blocks = await asyncio.to_thread(ledger_instance.get_history, limit=limit)
    summaries = []
    seen_encounters = set()

    for block in blocks:
        if block.index == 0 or block.encounter_id == "GENESIS":
            continue
        if block.encounter_id in seen_encounters:
            continue
        seen_encounters.add(block.encounter_id)

        payload = block.payload
        clinical_data = payload.get("clinical_data", {})
        patient = clinical_data.get("patient", {})
        vitals = clinical_data.get("vitals", [])
        medications = clinical_data.get("medications", [])
        procedures = clinical_data.get("procedures", [])
        observations = clinical_data.get("observations", [])
        alerts = clinical_data.get("flags_or_allergies", [])
        narrative = clinical_data.get("narrative_summary")

        vitals_snippet = None
        if vitals:
            v0 = vitals[0]
            parts = []
            if v0.get("bp_systolic") and v0.get("bp_diastolic"):
                parts.append(f"BP {v0['bp_systolic']}/{v0['bp_diastolic']}")
            if v0.get("heart_rate"):
                parts.append(f"HR {v0['heart_rate']}")
            if v0.get("spo2"):
                parts.append(f"SpO2 {v0['spo2']}%")
            if parts:
                vitals_snippet = " • ".join(parts)

        summaries.append(
            PatientHistorySummary(
                encounter_id=block.encounter_id,
                block_index=block.index,
                timestamp=block.timestamp,
                patient=patient,
                vitals_summary=vitals_snippet,
                medications_count=len(medications),
                medications=[m.get("name", "Unknown") for m in medications if m.get("name")],
                procedures_count=len(procedures),
                procedures=[p.get("name", "Unknown") for p in procedures if p.get("name")],
                observations_count=len(observations),
                alerts_count=len(alerts),
                narrative_summary=narrative,
                transcript=payload.get("transcript"),
                fhir_bundle_id=payload.get("fhir_bundle_id"),
                download_url=f"/api/download-pdf/{block.encounter_id}",
                clinical_data=clinical_data,
                audit_block=block.model_dump(),
            )
        )

    return summaries


# ============================================================================
# 8. CRYPTOGRAPHIC AUDIT LEDGER ENDPOINTS
# ============================================================================

@app.get("/api/ledger", response_model=List[AuditBlock], tags=["Ledger"])
async def get_ledger_history(limit: int = 50) -> List[AuditBlock]:
    """Retrieves sequential blocks from the local cryptographic audit ledger."""
    return await asyncio.to_thread(ledger_instance.get_history, limit=limit)


@app.get("/api/ledger/verify", response_model=LedgerVerificationResult, tags=["Ledger"])
async def verify_ledger_chain() -> LedgerVerificationResult:
    """Audits the cryptographic SHA-256 chain from Block #0 to the tip."""
    return await asyncio.to_thread(ledger_instance.verify_integrity)


if __name__ == "__main__":
    import uvicorn
    dev_reload = os.getenv("EMS_DEV_RELOAD", "0") == "1"
    uvicorn.run("main:app" if dev_reload else app, host="0.0.0.0", port=8000, reload=dev_reload)
