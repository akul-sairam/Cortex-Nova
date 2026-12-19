"""Unified FastAPI edge gateway connecting stt_engine, Field-to-Record NLP, and SQLite SHA-256 ledger."""

from __future__ import annotations

import asyncio
import hashlib
import hmac
import json
import logging
import os
import sys
import time
import uuid
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Literal

import numpy as np
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Query, Request, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import AliasChoices, BaseModel, Field

ROOT_DIR = Path(__file__).resolve().parent.parent
STT_SRC_DIR = ROOT_DIR / "speech-to-text-engine-main" / "src"
NLP_ROOT_DIR = ROOT_DIR / "Field-to-Record-main"

for _path in (str(STT_SRC_DIR), str(NLP_ROOT_DIR)):
    if _path not in sys.path:
        sys.path.insert(0, _path)

# Guarantee zero accidental network calls during offline field operation unless explicitly overridden.
os.environ.setdefault("HF_HUB_OFFLINE", "1")
os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")

from nlp.json_generator import process_transcript  # noqa: E402
from stt_engine.audio import decode_audio_bytes_to_mono_float32  # noqa: E402
from stt_engine.config import EngineConfig  # noqa: E402
from stt_engine.isolation import diarize_and_isolate  # noqa: E402
from stt_engine.pipeline import STTPipeline, TranscriptionEvent  # noqa: E402

from edge_server.fhir_mapper import build_fhir_r4_bundle  # noqa: E402
from edge_server.ledger import AuditLedger  # noqa: E402
from edge_server.pdf_mapper import (  # noqa: E402
    build_clinical_note_entries,
    build_pdf_document,
    summarize_entries,
)

logger = logging.getLogger("edge_server")
if not logger.handlers:
    logging.basicConfig(
        level=os.getenv("EDGE_LOG_LEVEL", "INFO").upper(),
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )

MAX_AUDIO_UPLOAD_BYTES = 50 * 1024 * 1024
MAX_TRANSCRIPT_CHARS = 100_000
MAX_WS_BINARY_BYTES = 4 * 1024 * 1024


class ExtractRequest(BaseModel):
    transcript: str = Field(..., max_length=MAX_TRANSCRIPT_CHARS, description="Clinical speech transcript or typed note")
    encounter_id: str | None = Field(
        default=None,
        validation_alias=AliasChoices("encounter_id", "encounterId"),
        description="Optional encounter identifier for idempotent sync",
    )
    unit: str = Field(default="Medic 1", description="Responding ambulance/unit call sign")
    clinician: str = Field(default="Field Paramedic", description="Authoring clinician")
    source_audio_sha256: str | None = Field(
        default=None,
        max_length=64,
        validation_alias=AliasChoices("source_audio_sha256", "audioSha256"),
        description="Optional SHA-256 hex digest of the source audio recording",
    )


class AmendRequest(BaseModel):
    unit: str = Field(default="Medic 1")
    clinician: str = Field(default="Field Paramedic")
    review_status: Literal["PENDING", "APPROVED", "EDITED", "REJECTED"] = Field(
        default="EDITED",
        validation_alias=AliasChoices("review_status", "reviewStatus"),
    )
    amendment_note: str | None = Field(
        default=None,
        validation_alias=AliasChoices("amendment_note", "amendmentNote"),
    )
    transcript: str | None = Field(default=None, max_length=MAX_TRANSCRIPT_CHARS)
    title: str | None = None
    entry: list[dict[str, Any]] | None = None
    observations: list[dict[str, Any]] | None = None
    vitals: list[dict[str, Any]] | None = None
    alerts: list[str] | None = None
    historical_context: list[str] | None = Field(
        default=None,
        validation_alias=AliasChoices("historical_context", "historicalContext"),
    )
    patient: dict[str, Any] | None = None
    chief_complaint: str | None = Field(
        default=None,
        validation_alias=AliasChoices("chief_complaint", "chiefComplaint"),
    )
    disposition: str | None = None


def _new_encounter_id() -> str:
    stamp = datetime.now(timezone.utc).strftime("%Y%m%d-%H%M%S")
    return f"ENC-{stamp}-{uuid.uuid4().hex[:4].upper()}"


def _is_ner_model_cached(model_name: str = "d4data/biomedical-ner-all") -> bool:
    hf_cache = Path.home() / ".cache" / "huggingface" / "hub"
    folder = f"models--{model_name.replace('/', '--')}"
    return (hf_cache / folder).exists()


def create_app(
    *,
    stt_pipeline: Any | None = None,
    ledger_path: Path | str | None = None,
    use_ner: bool | None = None,
    load_stt: bool = True,
) -> FastAPI:
    db_path = Path(ledger_path) if ledger_path is not None else ROOT_DIR / "edge_server" / "data" / "ledger.db"
    ledger = AuditLedger(db_path)

    asr_model_name = os.getenv("STT_MODEL", "base.en")
    try:
        beam_size = max(1, int(os.getenv("STT_BEAM_SIZE", "3")))
    except ValueError:
        beam_size = 3
    env_ner = os.getenv("MEDICSCRIBE_USE_NER")
    resolved_use_ner = (
        use_ner
        if use_ner is not None
        else (env_ner == "1" if env_ner is not None else _is_ner_model_cached())
    )
    api_key = os.getenv("EDGE_API_KEY", "").strip()
    hmac_key = os.getenv("EDGE_LEDGER_HMAC_KEY", "").strip()
    cors_env = os.getenv("EDGE_CORS_ORIGINS", "http://localhost,http://127.0.0.1")
    allowed_origins = [o.strip() for o in cors_env.split(",") if o.strip()]

    def _sign_block_hash(block_hash: str) -> str | None:
        if not hmac_key:
            return None
        return hmac.new(hmac_key.encode("utf-8"), block_hash.encode("utf-8"), hashlib.sha256).hexdigest()

    # Single shared lock prevents concurrent REST /api/transcribe and WS /ws/transcribe
    # from resetting shared VAD state or leaking transcripts across sessions.
    state: dict[str, Any] = {
        "stt": stt_pipeline,
        "stt_error": None,
        "stt_lock": asyncio.Lock(),
    }

    def _ensure_stt() -> Any | None:
        if state["stt"] is not None or not load_stt:
            return state["stt"]
        try:
            cfg = EngineConfig(asr_model_name=asr_model_name, beam_size=beam_size)
            pipeline = STTPipeline(config=cfg)
            pipeline.asr.transcribe(np.zeros(4000, dtype=np.float32), sample_rate=cfg.sample_rate)
            state["stt"] = pipeline
            state["stt_error"] = None
        except Exception as exc:  # pragma: no cover - surfaced in /api/health
            state["stt_error"] = str(exc)
            state["stt"] = None
        return state["stt"]

    def _verify_auth(
        authorization: str | None = Header(default=None),
        x_api_key: str | None = Header(default=None),
    ) -> None:
        if not api_key:
            return
        bearer = authorization[7:].strip() if authorization and authorization.lower().startswith("bearer ") else ""
        if x_api_key == api_key or bearer == api_key:
            return
        raise HTTPException(status_code=401, detail="Invalid or missing edge API key")

    @asynccontextmanager
    async def lifespan(_app: FastAPI):
        if load_stt and state["stt"] is None:
            await asyncio.to_thread(_ensure_stt)
        yield

    app = FastAPI(
        title="Field to Record EMS Edge Gateway",
        version="1.1.0",
        lifespan=lifespan,
    )

    app.add_middleware(
        CORSMiddleware,
        allow_origins=allowed_origins,
        allow_credentials=False,
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["Content-Type", "Authorization", "X-API-Key"],
    )

    @app.middleware("http")
    async def _security_headers(request: Request, call_next):
        incoming_id = (request.headers.get("X-Request-ID") or "").strip()
        request_id = incoming_id[:64] if incoming_id else uuid.uuid4().hex[:12]
        started = time.perf_counter()
        response = await call_next(request)
        elapsed_ms = (time.perf_counter() - started) * 1000.0
        response.headers.setdefault("Cache-Control", "no-store")
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers["X-Request-ID"] = request_id
        # Log metadata only — never log transcript/body/PHI.
        logger.info("req=%s method=%s path=%s status=%d ms=%.1f", request_id, request.method, request.url.path, response.status_code, elapsed_ms)
        return response

    @app.get("/api/health")
    async def health() -> dict[str, Any]:
        stt = state["stt"]
        nlp_ready = callable(process_transcript)
        block_count = await asyncio.to_thread(ledger.count_blocks)
        degraded = (load_stt and stt is None) or not nlp_ready
        return {
            "status": "degraded" if degraded else "ok",
            "version": app.version,
            "offline": os.environ.get("HF_HUB_OFFLINE") == "1",
            "asr_model": asr_model_name,
            "beam_size": beam_size,
            "stt_ready": stt is not None,
            "stt_error": state["stt_error"],
            "nlp_ready": nlp_ready,
            "ner_enabled": resolved_use_ner,
            "auth_required": bool(api_key),
            "hmac_enabled": bool(hmac_key),
            "ledger_blocks": block_count,
        }

    @app.post("/api/transcribe", dependencies=[Depends(_verify_auth)])
    async def transcribe_audio(
        file: UploadFile = File(...),
        isolate_voice: bool = Form(default=False),
        enroll_file: UploadFile | None = File(default=None),
    ) -> dict[str, Any]:
        stt = await asyncio.to_thread(_ensure_stt)
        if stt is None:
            detail = state["stt_error"] or "Speech-to-text models are not loaded offline."
            raise HTTPException(status_code=503, detail=detail)

        raw_bytes = await file.read(MAX_AUDIO_UPLOAD_BYTES + 1)
        if len(raw_bytes) > MAX_AUDIO_UPLOAD_BYTES:
            raise HTTPException(status_code=413, detail="Uploaded audio exceeds maximum allowed size (50 MB)")
        if not raw_bytes:
            raise HTTPException(status_code=400, detail="Uploaded audio file is empty")

        try:
            samples = await asyncio.to_thread(
                decode_audio_bytes_to_mono_float32,
                raw_bytes,
                file.filename or "recording.mp4",
                16000,
            )
        except Exception as exc:
            raise HTTPException(status_code=400, detail=f"Could not decode audio: {exc}") from exc

        if samples.size == 0:
            return {
                "text": "",
                "segments": [],
                "audio_duration_s": 0.0,
                "latency_ms": 0.0,
                "rms": 0.0,
                "peak": 0.0,
                "silent": True,
            }

        enroll_samples: np.ndarray | None = None
        if isolate_voice and enroll_file is not None:
            enroll_bytes = await enroll_file.read(MAX_AUDIO_UPLOAD_BYTES + 1)
            if 0 < len(enroll_bytes) <= MAX_AUDIO_UPLOAD_BYTES:
                enroll_samples = await asyncio.to_thread(
                    decode_audio_bytes_to_mono_float32,
                    enroll_bytes,
                    enroll_file.filename or "enroll.wav",
                    16000,
                )

        rms = float(np.sqrt(np.mean(np.square(samples))))
        peak = float(np.max(np.abs(samples)))
        is_silent = rms < 0.002 or peak < 0.015

        diarization_meta: dict[str, Any] | None = None
        asr_samples = samples
        async with state["stt_lock"]:
            if isolate_voice and not is_silent:
                iso = await asyncio.to_thread(
                    diarize_and_isolate,
                    samples,
                    getattr(stt, "vad", None),
                    enroll_samples,
                )
                diarization_meta = iso.to_metadata()
                # Preserve non-silent fallback if strict isolation dropped everything.
                asr_samples = iso.cleaned_audio if iso.cleaned_audio.size >= 400 else iso.denoised_full_audio
            events: list[TranscriptionEvent] = await asyncio.to_thread(
                stt.run_audio_samples,
                asr_samples,
                False,
                True,
            )

        finals = [ev for ev in events if ev.type == "final" and ev.text.strip()]
        text = " ".join(ev.text.strip() for ev in finals).strip()
        duration_s = round(samples.size / 16000.0, 3)
        total_latency = round(sum(ev.latency_ms for ev in finals), 1)
        response: dict[str, Any] = {
            "text": text,
            "segments": [
                {
                    "utterance_id": ev.utterance_id,
                    "text": ev.text,
                    "latency_ms": round(ev.latency_ms, 1),
                    "audio_duration_s": round(ev.audio_duration_s, 3),
                    "rtf": round(ev.rtf, 3),
                }
                for ev in finals
            ],
            "audio_duration_s": duration_s,
            "latency_ms": total_latency,
            "rms": round(rms, 5),
            "peak": round(peak, 5),
            "silent": is_silent,
        }
        if diarization_meta is not None:
            response["diarization"] = diarization_meta
        return response

    @app.post("/api/extract", dependencies=[Depends(_verify_auth)])
    async def extract_clinical_note(req: ExtractRequest) -> dict[str, Any]:
        transcript = req.transcript.strip()
        if not transcript:
            raise HTTPException(status_code=400, detail="Transcript cannot be empty")

        encounter_id = (req.encounter_id or "").strip() or _new_encounter_id()
        unit = req.unit.strip() or "Medic 1"
        clinician = req.clinician.strip() or "Field Paramedic"
        timestamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

        raw = await asyncio.to_thread(
            process_transcript,
            transcript,
            use_ner=resolved_use_ner,
        )
        entries, observations, warnings = build_clinical_note_entries(raw)
        title = summarize_entries(entries, observations)

        core_payload: dict[str, Any] = {
            "resourceType": "Bundle",
            "encounterId": encounter_id,
            "timestamp": timestamp,
            "unit": unit,
            "clinician": clinician,
            "title": title,
            "transcript": transcript,
            "reviewStatus": "PENDING",
            "patient": raw.get("patient"),
            "chiefComplaint": raw.get("chief_complaint"),
            "disposition": raw.get("disposition"),
            "recordMetadata": raw.get("record_metadata"),
            "processingMetadata": raw.get("processing_metadata"),
            "auditMetadata": {
                "asr_model": asr_model_name,
                "beam_size": beam_size,
                "ner_enabled": resolved_use_ner,
                "source_audio_sha256": (req.source_audio_sha256 or "").strip().lower() or None,
            },
            "entry": entries,
            "observations": observations,
            "vitals": raw.get("vitals") or [],
            "alerts": raw.get("alerts") or [],
            "historicalContext": raw.get("historical_context") or [],
            "warnings": warnings,
            "raw_extraction": raw,
        }

        try:
            block = await asyncio.to_thread(
                ledger.append_record,
                encounter_id,
                unit,
                clinician,
                title,
                transcript,
                core_payload,
                timestamp,
            )
        except ValueError as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

        # On idempotent replay, return the exact sealed payload so hashes always match.
        sealed_payload = block.get("payload") or core_payload
        sealed_raw = sealed_payload.get("raw_extraction") or raw
        pdf_document = build_pdf_document(
            raw=sealed_raw,
            encounter_id=encounter_id,
            timestamp=block["timestamp"],
            unit=block["unit"],
            clinician=block["clinician"],
            audit_hash=block["block_hash"],
            payload_hash=block["payload_hash"],
            previous_hash=block["previous_hash"],
            verification_valid=True,
            review_status=str(sealed_payload.get("reviewStatus") or "PENDING"),
        )

        return {
            **sealed_payload,
            "timestamp": block["timestamp"],
            "auditHash": block["block_hash"],
            "auditHmac": _sign_block_hash(block["block_hash"]),
            "payloadHash": block["payload_hash"],
            "previousHash": block["previous_hash"],
            "pdfDocument": pdf_document,
        }

    @app.get("/api/records/{encounter_id}", dependencies=[Depends(_verify_auth)])
    async def get_record(encounter_id: str, include_pdf: bool = False) -> dict[str, Any]:
        rec = await asyncio.to_thread(ledger.get_record, encounter_id)
        if rec is None:
            raise HTTPException(status_code=404, detail=f"Encounter '{encounter_id}' not found")
        payload = rec["payload"]
        note_obj: dict[str, Any] = {
            **payload,
            "auditHash": rec["block_hash"],
            "payloadHash": rec["payload_hash"],
            "previousHash": rec["previous_hash"],
        }
        if include_pdf:
            note_obj["pdfDocument"] = build_pdf_document(
                raw=payload.get("raw_extraction") or {"source_text": rec["transcript"]},
                encounter_id=rec["encounter_id"],
                timestamp=rec["timestamp"],
                unit=rec["unit"],
                clinician=rec["clinician"],
                audit_hash=rec["block_hash"],
                payload_hash=rec["payload_hash"],
                previous_hash=rec["previous_hash"],
                verification_valid=bool(rec["verification"]["valid"]),
                review_status=str(payload.get("reviewStatus") or "PENDING"),
            )
        return {
            "id": rec["encounter_id"],
            "title": rec["title"],
            "time": rec["timestamp"],
            "status": rec["status"],
            "transcript": rec["transcript"],
            "note": note_obj,
            "verification": rec["verification"],
        }

    @app.get("/api/records/{encounter_id}/fhir", dependencies=[Depends(_verify_auth)])
    async def get_record_fhir(encounter_id: str) -> dict[str, Any]:
        rec = await asyncio.to_thread(ledger.get_record, encounter_id)
        if rec is None:
            raise HTTPException(status_code=404, detail=f"Encounter '{encounter_id}' not found")
        return build_fhir_r4_bundle(rec)

    @app.post("/api/records/{encounter_id}/amend", dependencies=[Depends(_verify_auth)])
    async def amend_record(encounter_id: str, req: AmendRequest) -> dict[str, Any]:
        """Append an immutable amended/reviewed version of a sealed encounter."""
        existing = await asyncio.to_thread(ledger.get_record, encounter_id)
        if existing is None:
            raise HTTPException(status_code=404, detail=f"Encounter '{encounter_id}' not found")

        base_payload = dict(existing["payload"])
        new_id = await asyncio.to_thread(ledger.next_amendment_id, encounter_id)
        unit = req.unit.strip() or existing["unit"]
        clinician = req.clinician.strip() or existing["clinician"]
        transcript = req.transcript.strip() if req.transcript is not None else existing["transcript"]
        if not transcript:
            raise HTTPException(status_code=400, detail="Amended transcript cannot be empty")
        timestamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")

        entries = req.entry if req.entry is not None else base_payload.get("entry") or []
        observations = req.observations if req.observations is not None else base_payload.get("observations") or []
        vitals = req.vitals if req.vitals is not None else base_payload.get("vitals") or []
        alerts = req.alerts if req.alerts is not None else base_payload.get("alerts") or []
        hist = req.historical_context if req.historical_context is not None else base_payload.get("historicalContext") or []
        patient = req.patient if req.patient is not None else base_payload.get("patient")
        chief_complaint = req.chief_complaint if req.chief_complaint is not None else base_payload.get("chiefComplaint")
        disposition = req.disposition if req.disposition is not None else base_payload.get("disposition")
        title = (req.title or "").strip() or summarize_entries(entries, observations)

        raw_extraction = dict(base_payload.get("raw_extraction") or {})
        raw_extraction.update(
            {
                "source_text": transcript,
                "patient": patient,
                "chief_complaint": chief_complaint,
                "disposition": disposition,
                "vitals": vitals,
                "alerts": alerts,
                "historical_context": hist,
            }
        )

        amended_payload: dict[str, Any] = {
            **base_payload,
            "encounterId": new_id,
            "supersedes": encounter_id,
            "timestamp": timestamp,
            "unit": unit,
            "clinician": clinician,
            "title": title,
            "transcript": transcript,
            "reviewStatus": req.review_status,
            "amendmentNote": (req.amendment_note or "").strip() or None,
            "patient": patient,
            "chiefComplaint": chief_complaint,
            "disposition": disposition,
            "entry": entries,
            "observations": observations,
            "vitals": vitals,
            "alerts": alerts,
            "historicalContext": hist,
            "raw_extraction": raw_extraction,
        }

        block = await asyncio.to_thread(
            ledger.append_record,
            new_id,
            unit,
            clinician,
            title,
            transcript,
            amended_payload,
            timestamp,
        )
        pdf_document = build_pdf_document(
            raw=raw_extraction,
            encounter_id=new_id,
            timestamp=block["timestamp"],
            unit=unit,
            clinician=clinician,
            audit_hash=block["block_hash"],
            payload_hash=block["payload_hash"],
            previous_hash=block["previous_hash"],
            verification_valid=True,
            review_status=req.review_status,
        )
        return {
            **amended_payload,
            "auditHash": block["block_hash"],
            "payloadHash": block["payload_hash"],
            "previousHash": block["previous_hash"],
            "pdfDocument": pdf_document,
        }

    @app.get("/api/history", dependencies=[Depends(_verify_auth)])
    async def history(
        limit: int = Query(default=100, ge=1, le=500),
        offset: int = Query(default=0, ge=0),
        search: str | None = Query(default=None),
        include_pdf: bool = False,
    ) -> dict[str, Any]:
        records, verification, total_count = await asyncio.to_thread(
            ledger.list_records_with_verification,
            limit,
            offset,
            search,
        )
        items = []
        for rec in records:
            payload = rec["payload"]
            note_obj: dict[str, Any] = {
                **payload,
                "auditHash": rec["block_hash"],
                "payloadHash": rec["payload_hash"],
                "previousHash": rec["previous_hash"],
            }
            if include_pdf:
                note_obj["pdfDocument"] = build_pdf_document(
                    raw=payload.get("raw_extraction") or {"source_text": rec["transcript"]},
                    encounter_id=rec["encounter_id"],
                    timestamp=rec["timestamp"],
                    unit=rec["unit"],
                    clinician=rec["clinician"],
                    audit_hash=rec["block_hash"],
                    payload_hash=rec["payload_hash"],
                    previous_hash=rec["previous_hash"],
                    verification_valid=bool(verification["valid"]),
                    review_status=str(payload.get("reviewStatus") or "PENDING"),
                )
            items.append(
                {
                    "id": rec["encounter_id"],
                    "title": rec["title"],
                    "time": rec["timestamp"],
                    "status": rec["status"],
                    "transcript": rec["transcript"],
                    "note": note_obj,
                }
            )
        return {
            "items": items,
            "total_count": total_count,
            "limit": limit,
            "offset": offset,
            "verification": verification,
        }

    @app.get("/api/ledger/verify", dependencies=[Depends(_verify_auth)])
    async def verify_ledger() -> dict[str, Any]:
        return await asyncio.to_thread(ledger.verify_chain)

    @app.websocket("/ws/transcribe")
    async def ws_transcribe(websocket: WebSocket) -> None:
        if api_key:
            token = websocket.query_params.get("api_key") or websocket.headers.get("x-api-key") or ""
            auth = websocket.headers.get("authorization") or ""
            bearer = auth[7:].strip() if auth.lower().startswith("bearer ") else ""
            if token != api_key and bearer != api_key:
                await websocket.close(code=1008)
                return

        await websocket.accept()
        stt = await asyncio.to_thread(_ensure_stt)
        if stt is None:
            await websocket.send_json({"type": "error", "message": "Offline STT model not loaded"})
            await websocket.close(code=1011)
            return

        if state["stt_lock"].locked():
            await websocket.send_json({"type": "error", "message": "STT engine is busy with another request"})
            await websocket.close(code=1013)
            return

        loop = asyncio.get_running_loop()
        event_queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue(maxsize=128)
        pcm_buf = bytearray()
        final_parts: list[str] = []
        active = False

        async with state["stt_lock"]:
            prev_cb = stt.on_event

            def _on_event(ev: TranscriptionEvent) -> None:
                if ev.type == "final" and ev.text.strip():
                    final_parts.append(ev.text.strip())
                payload = {
                    "type": ev.type,
                    "utterance_id": ev.utterance_id,
                    "text": ev.text,
                    "latency_ms": round(ev.latency_ms, 1),
                    "audio_duration_s": round(ev.audio_duration_s, 3),
                }
                loop.call_soon_threadsafe(_safe_put, event_queue, payload)

            async def _drain_events() -> None:
                while True:
                    msg = await event_queue.get()
                    if msg.get("type") == "__done__":
                        break
                    try:
                        await websocket.send_json(msg)
                    except Exception:
                        break

            stt.on_event = _on_event
            sender_task = asyncio.create_task(_drain_events())
            try:
                await websocket.send_json({"type": "ready"})
                frame_bytes = stt.config.frame_samples * 2

                while True:
                    packet = await websocket.receive()
                    if packet.get("type") == "websocket.disconnect":
                        break
                    if packet.get("text") is not None:
                        try:
                            cmd = json.loads(packet["text"])
                        except json.JSONDecodeError:
                            continue
                        kind = cmd.get("type") or cmd.get("action")
                        if kind in ("start", "start_browser_mic") and not active:
                            pcm_buf.clear()
                            final_parts.clear()
                            await asyncio.to_thread(stt.start_stream_session)
                            active = True
                        elif kind in ("stop", "stop_browser_mic"):
                            if active:
                                # Zero-pad and flush any trailing partial PCM frame instead of dropping it.
                                if pcm_buf:
                                    padded = bytes(pcm_buf) + bytes(frame_bytes - (len(pcm_buf) % frame_bytes or frame_bytes))
                                    samples = np.frombuffer(padded[:frame_bytes], dtype=np.int16).astype(np.float32) / 32768.0
                                    pcm_buf.clear()
                                    await asyncio.to_thread(stt.push_audio_frame, samples)
                                await asyncio.to_thread(stt.stop_stream_session)
                                active = False
                            await websocket.send_json(
                                {
                                    "type": "completed",
                                    "transcript": " ".join(final_parts).strip(),
                                }
                            )
                            break
                        elif kind == "cancel":
                            pcm_buf.clear()
                            if active:
                                await asyncio.to_thread(stt.stop_stream_session)
                                active = False
                            break
                    elif packet.get("bytes") is not None and active:
                        chunk = packet["bytes"]
                        if len(chunk) > MAX_WS_BINARY_BYTES:
                            await websocket.send_json({"type": "error", "message": "Audio chunk too large"})
                            await websocket.close(code=1009)
                            break
                        pcm_buf.extend(chunk)
                        while len(pcm_buf) >= frame_bytes:
                            raw_chunk = bytes(pcm_buf[:frame_bytes])
                            del pcm_buf[:frame_bytes]
                            samples = np.frombuffer(raw_chunk, dtype=np.int16).astype(np.float32) / 32768.0
                            await asyncio.to_thread(stt.push_audio_frame, samples)
            except WebSocketDisconnect:
                pass
            finally:
                pcm_buf.clear()
                if active:
                    await asyncio.to_thread(stt.stop_stream_session)
                stt.on_event = prev_cb
                await event_queue.put({"type": "__done__"})
                await sender_task

    return app


def _safe_put(q: asyncio.Queue[dict[str, Any]], item: dict[str, Any]) -> None:
    try:
        q.put_nowait(item)
    except asyncio.QueueFull:
        pass


app = create_app()
