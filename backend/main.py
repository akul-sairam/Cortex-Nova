"""
main.py - FastAPI Offline Edge Entrypoint for MedicScribe EMS

EDGE COMPUTING ARCHITECTURE & ASYNC DESIGN:
1. Pure Offline Operation:
   - Zero outbound requests to cloud LLM or ASR providers.
   - Runs `stt_engine` (Silero VAD ONNX + faster-whisper INT8 + ITN) and
     Field-to-Record Text-to-JSON (`nlp`) locally on CPU.

2. Async I/O with asyncio.to_thread():
   - CPU-intensive ASR inference, clinical extraction, and ReportLab PDF generation
     execute in worker threads so the FastAPI event loop remains responsive.

3. Zero-Copy In-Memory Audio Routing:
   - Reads raw browser (WebM/Ogg) and Android (WAV/M4A/MP4/3GP) audio bytes into RAM
     and decodes directly via io.BytesIO without temp files.

4. Cryptographic Non-Repudiation:
   - Every encounter is SHA-256 hashed and chained into the local SQLite audit ledger.
"""

import time
import uuid
import asyncio
from datetime import datetime, timezone
from typing import Optional, Dict, Any, List

from pydantic import BaseModel
from fastapi import FastAPI, UploadFile, File, Form, HTTPException, Response
from fastapi.middleware.cors import CORSMiddleware

from schemas import (
    ClinicalExtraction,
    AuditBlock,
    LedgerVerificationResult,
    ProcessNoteRequest,
    ProcessNoteResponse,
    TranscribeResponse
)
from ai_engine import edge_ai_instance
from normalizer import normalize_clinical_data, convert_to_fhir_bundle
from ledger import ledger_instance
from pdf_generator import generate_handover_pdf


app = FastAPI(
    title="MedicScribe EMS • Offline Edge Clinical Scribe",
    description="Offline Edge AI for stt-engine Voice Transcriptions, Field-to-Record Clinical JSON, FHIR-lite Bundles, and SHA-256 Handover Sheets",
    version="2.0.0"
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


# ============================================================================
# 3. CLINICAL EXTRACTION & NORMALIZATION (Field-to-Record Text-to-JSON)
# ============================================================================

@app.post("/api/extract", response_model=ClinicalExtraction, tags=["Extraction"])
async def extract_clinical_info(
    request: ProcessNoteRequest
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
            detail="No intelligible speech detected in audio recording. Please speak clearly or enter typed notes."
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
    request: ProcessNoteRequest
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
# 6. DOCUMENT GENERATION: TAMPER-EVIDENT PDF
# ============================================================================

class GeneratePDFRequest(BaseModel):
    clinical_data: ClinicalExtraction
    audit_block: AuditBlock
    encounter_id: str
    call_sign: Optional[str] = "Medic 1"


@app.post("/api/generate-pdf", tags=["PDF"])
async def generate_pdf_endpoint(req: GeneratePDFRequest) -> Response:
    """Renders a tamper-evident clinical handover PDF in-memory with SHA-256 seal."""
    try:
        pdf_bytes = await asyncio.to_thread(
            generate_handover_pdf,
            clinical_data=req.clinical_data,
            audit_block=req.audit_block,
            encounter_id=req.encounter_id,
            call_sign=req.call_sign,
        )
        filename = f"handover_{req.encounter_id}_{req.audit_block.index}.pdf"
        return Response(
            content=pdf_bytes,
            media_type="application/pdf",
            headers={
                "Content-Disposition": f'attachment; filename="{filename}"',
                "Content-Length": str(len(pdf_bytes)),
                "Access-Control-Expose-Headers": "Content-Disposition, X-Audit-Block-Index, X-Block-Hash",
                "X-Audit-Block-Index": str(req.audit_block.index),
                "X-Block-Hash": req.audit_block.block_hash,
            },
        )
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"PDF generation failed: {str(e)}")


@app.get("/api/download-pdf/{encounter_id}", tags=["PDF"])
async def download_pdf_by_encounter(encounter_id: str) -> Response:
    """Direct GET download for handover PDF by encounter ID."""
    block = ledger_instance.get_block_by_encounter_id(encounter_id)
    if not block:
        raise HTTPException(status_code=404, detail=f"No record found for encounter: {encounter_id}")

    try:
        raw_clinical = block.payload.get("clinical_data", {})
        clinical_data = ClinicalExtraction.model_validate(raw_clinical)
        call_sign = clinical_data.patient.call_sign_or_unit or "Medic 1"

        pdf_bytes = await asyncio.to_thread(
            generate_handover_pdf,
            clinical_data=clinical_data,
            audit_block=block,
            encounter_id=encounter_id,
            call_sign=call_sign,
        )
        filename = f"handover_{encounter_id}_{block.index}.pdf"
        return Response(
            content=pdf_bytes,
            media_type="application/pdf",
            headers={
                "Content-Disposition": f'attachment; filename="{filename}"',
                "Content-Length": str(len(pdf_bytes)),
                "Access-Control-Expose-Headers": "Content-Disposition, X-Audit-Block-Index, X-Block-Hash",
                "X-Audit-Block-Index": str(block.index),
                "X-Block-Hash": block.block_hash,
            },
        )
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

    for block in blocks:
        if block.index == 0 or block.encounter_id == "GENESIS":
            continue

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
    uvicorn.run("main:app", host="0.0.0.0", port=8000, reload=True)
