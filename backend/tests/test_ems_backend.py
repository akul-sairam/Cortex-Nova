"""Comprehensive pytest suite for integrated stt_engine ASR, Field-to-Record NLP,
in-memory browser/Android audio decoding, FHIR bundle, SHA-256 ledger, and PDF endpoints.
"""

from __future__ import annotations

import base64
import io
import time
import wave
from pathlib import Path

import av
import numpy as np
import pytest
from fastapi.testclient import TestClient

import main as backend_main
from ai_engine import RealtimeAudioSession, edge_ai_instance
from ledger import CryptographicLedger
from normalizer import convert_to_fhir_bundle, normalize_clinical_data
from schemas import ClinicalExtraction
from stt_engine.asr import ASRResult
from stt_engine.audio import decode_audio_bytes_to_mono_float32
from stt_engine.config import EngineConfig
from stt_engine.pipeline import STTPipeline
from stt_engine.postprocess import normalize_transcript
from stt_engine.vad import SileroVAD, SpeechSegmenter


def _make_wav_bytes(duration_s: float = 0.8, sr: int = 44100, channels: int = 2, freq: float = 440.0) -> bytes:
    n_samples = int(duration_s * sr)
    t = np.arange(n_samples, dtype=np.float32) / float(sr)
    wave_f32 = 0.25 * np.sin(2.0 * np.pi * freq * t)
    pcm_i16 = np.clip(wave_f32 * 32767.0, -32768, 32767).astype(np.int16)
    if channels > 1:
        pcm_i16 = np.repeat(pcm_i16[:, None], channels, axis=1)

    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(channels)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(pcm_i16.tobytes())
    return buf.getvalue()


def _make_encoded_audio_bytes(container_fmt: str, codec_name: str, sr: int = 48000, duration_s: float = 0.6) -> bytes:
    """Encode an in-memory tone using PyAV (simulating browser WebM/Ogg or Android M4A/MP4)."""
    n_samples = int(duration_s * sr)
    t = np.arange(n_samples, dtype=np.float32) / float(sr)
    pcm = (0.2 * np.sin(2.0 * np.pi * 440.0 * t)).astype(np.float32)

    buf = io.BytesIO()
    with av.open(buf, mode="w", format=container_fmt) as container:
        stream = container.add_stream(codec_name, rate=sr)
        stream.layout = "mono"
        frame_size = stream.codec_context.frame_size or 960
        for offset in range(0, len(pcm), frame_size):
            chunk = pcm[offset : offset + frame_size]
            if len(chunk) < frame_size:
                chunk = np.pad(chunk, (0, frame_size - len(chunk)))
            frame = av.AudioFrame.from_ndarray(chunk[None, :], format="flt", layout="mono")
            frame.sample_rate = sr
            for pkt in stream.encode(frame):
                container.mux(pkt)
        for pkt in stream.encode(None):
            container.mux(pkt)
    return buf.getvalue()


def test_in_memory_audio_decoding_web_and_android_formats():
    # 1. Android stereo 44.1kHz WAV -> 16kHz mono float32
    wav_bytes = _make_wav_bytes(duration_s=0.5, sr=44100, channels=2)
    samples, fmt = decode_audio_bytes_to_mono_float32(wav_bytes, target_sr=16000, filename="android.wav")
    assert fmt == "wav"
    assert samples.dtype == np.float32
    assert 7500 <= samples.size <= 8500

    # 2. Android AAC/M4A (MOV/MP4 container) -> 16kHz mono float32
    m4a_bytes = _make_encoded_audio_bytes("ipod", "aac", sr=44100, duration_s=0.5)
    m4a_samples, m4a_fmt = decode_audio_bytes_to_mono_float32(m4a_bytes, target_sr=16000, filename="dictation.m4a")
    assert m4a_samples.dtype == np.float32
    assert m4a_samples.size > 4000
    assert "mp4" in m4a_fmt or "m4a" in m4a_fmt or "mov" in m4a_fmt

    # 3. Android MP4 -> 16kHz mono float32
    mp4_bytes = _make_encoded_audio_bytes("mp4", "aac", sr=48000, duration_s=0.5)
    mp4_samples, _ = decode_audio_bytes_to_mono_float32(mp4_bytes, target_sr=16000, filename="recording.mp4")
    assert mp4_samples.dtype == np.float32
    assert mp4_samples.size > 4000

    # 4. Browser WebM/Opus -> 16kHz mono float32
    webm_bytes = _make_encoded_audio_bytes("webm", "libopus", sr=48000, duration_s=0.5)
    webm_samples, webm_fmt = decode_audio_bytes_to_mono_float32(webm_bytes, target_sr=16000, filename="ems_audio.webm")
    assert webm_samples.dtype == np.float32
    assert webm_samples.size > 4000
    assert "webm" in webm_fmt or "matroska" in webm_fmt

    # 5. Browser Ogg/Opus -> 16kHz mono float32
    ogg_bytes = _make_encoded_audio_bytes("ogg", "libopus", sr=48000, duration_s=0.5)
    ogg_samples, ogg_fmt = decode_audio_bytes_to_mono_float32(ogg_bytes, target_sr=16000, filename="ems_audio.ogg")
    assert ogg_samples.dtype == np.float32
    assert ogg_samples.size > 4000
    assert "ogg" in ogg_fmt


def test_silero_vad_v6_and_itn_postprocess():
    assert normalize_transcript("at ten oh four a. m. gave thirty-five mg") == "at 10:04 AM gave 35 mg"
    vad_path = edge_ai_instance.stt_config.resolved_vad_path()
    assert vad_path.exists()
    vad = SileroVAD(vad_path, sample_rate=16000)
    prob = vad.speech_probability(np.zeros(512, dtype=np.float32))
    assert 0.0 <= prob <= 1.0

    seg = SpeechSegmenter(vad=vad, sample_rate=16000, frame_samples=512)
    assert seg.process_frame(np.zeros(512, dtype=np.float32)) is None


def test_field_to_record_ems_extraction_negation_and_fhir():
    text = (
        "Medic 4 on scene. 65-year-old male with severe chest pain and penicillin allergy. "
        "At 5:12 PM administered 324 mg aspirin orally and 0.4 sublingual nitro for chest pain. "
        "Considered morphine 4 mg IV, but it was not administered. "
        "Planned to administer 4 mg ondansetron. "
        "Started 18g IV in left AC and completed 12-lead ECG at 5:18 PM. "
        "At 5:25 PM confirmed 12-lead ECG entry. "
        "Patient denied dizziness but reported ongoing nausea. "
        "Vitals: BP 140/90, HR 88, SpO2 96%, RR 18, GCS 15, glucose 112."
    )
    raw, meta = edge_ai_instance.extract_clinical_data(text)
    assert meta["engine"] == "field-to-record-nlp"
    norm = normalize_clinical_data(raw)

    assert norm.patient.age == 65
    assert norm.patient.gender == "Male"
    assert norm.patient.call_sign_or_unit == "Medic 4"
    assert any("penicillin" in a.lower() for a in norm.flags_or_allergies)

    assert len(norm.vitals) == 1
    v = norm.vitals[0]
    assert (v.bp_systolic, v.bp_diastolic, v.heart_rate, v.spo2, v.respiratory_rate, v.gcs, v.blood_glucose) == (
        140, 90, 88, 96, 18, 15, 112
    )

    med_by_name = {m.name: m for m in norm.medications}
    assert med_by_name["Aspirin"].status == "ADMINISTERED"
    assert med_by_name["Aspirin"].dose == "324"
    assert med_by_name["Aspirin"].route == "Oral (PO)"
    assert med_by_name["Nitroglycerin"].status == "ADMINISTERED"
    assert med_by_name["Morphine Sulfate"].status == "NOT_ADMINISTERED"
    assert med_by_name["Ondansetron"].status == "PLANNED"
    assert "MISSING_ROUTE" in med_by_name["Ondansetron"].warnings

    ecg_procs = [p for p in norm.procedures if "Electrocardiogram" in p.name]
    assert len(ecg_procs) == 1
    assert ecg_procs[0].confirmation_time == "5:25 PM"

    obs_map = {o.observation.lower(): o.status for o in norm.observations}
    assert obs_map.get("dizziness") == "NEGATED"
    assert obs_map.get("ongoing nausea") == "PRESENT"
    assert obs_map.get("severe chest pain") == "PRESENT"

    fhir = convert_to_fhir_bundle(norm, encounter_id="ENC-TEST-EMS")
    med_resources = [e["resource"] for e in fhir.entry if e["resource"]["resourceType"] == "MedicationAdministration"]
    statuses = {r["medicationCodeableConcept"]["text"]: r["status"] for r in med_resources}
    assert statuses["Aspirin"] == "completed"
    assert statuses["Morphine Sulfate"] == "not-done"
    assert statuses["Ondansetron"] == "intended"
    assert any(e["resource"]["resourceType"] == "AllergyIntolerance" for e in fhir.entry)


def test_fastapi_endpoints_ledger_and_pdf(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    test_db = tmp_path / "test_ledger.db"
    isolated_ledger = CryptographicLedger(db_path=str(test_db))
    monkeypatch.setattr(backend_main, "ledger_instance", isolated_ledger)

    client = TestClient(backend_main.app)

    # 1. Health
    health_resp = client.get("/api/health")
    assert health_resp.status_code == 200
    health = health_resp.json()
    assert health["status"] == "online"
    assert health["offline_ready"] is True
    assert "stt-engine" in health["asr_engine"]
    assert health["text_to_json_engine"] == "field-to-record-nlp"
    assert health["vad_available"] is True

    # 2. Process typed clinical text
    txt_resp = client.post(
        "/api/process-text",
        json={
            "text": "Medic 7 on scene. 52-year-old female with respiratory distress. Administered albuterol 2.5 mg nebulized at 10:15 AM. Morphine was withheld. SpO2 89%, RR 28, HR 118, BP 132/84.",
            "encounter_id": "EMS-TEST-101",
            "call_sign": "Medic 7",
        },
    )
    assert txt_resp.status_code == 200
    data = txt_resp.json()
    assert data["encounter_id"] == "EMS-TEST-101"
    assert data["edge_metrics"]["text_to_json_engine"] == "field-to-record-nlp"
    assert any(m["status"] == "WITHHELD" for m in data["clinical_data"]["medications"])

    # 3. Extract endpoint
    ext_resp = client.post("/api/extract", json={"text": "Gave 2 mg narcan intranasal."})
    assert ext_resp.status_code == 200
    ClinicalExtraction.model_validate(ext_resp.json())

    # 4. Transcribe endpoint with Android M4A & WebM
    m4a_bytes = _make_encoded_audio_bytes("ipod", "aac", sr=16000, duration_s=0.4)
    tr_resp = client.post(
        "/api/transcribe",
        files={"file": ("android_note.m4a", m4a_bytes, "audio/mp4")},
    )
    assert tr_resp.status_code == 200
    assert tr_resp.json()["success"] is True

    # 4b. Process-audio endpoint (non-speech tone rejected cleanly by VAD/ASR -> 422, plus end-to-end audio pipeline)
    silent_tone_wav = _make_wav_bytes(duration_s=0.4, sr=16000, channels=1)
    pa_tone_resp = client.post(
        "/api/process-audio",
        files={"file": ("tone.wav", silent_tone_wav, "audio/wav")},
        data={"encounter_id": "EMS-AUDIO-SILENT", "call_sign": "Medic 9"},
    )
    assert pa_tone_resp.status_code in (200, 422)

    monkeypatch.setattr(
        edge_ai_instance,
        "transcribe_audio_stream",
        lambda audio_bytes, language="en", filename=None: (
            "Medic 9 on scene. 45-year-old male with chest pain. Administered 324 mg aspirin orally. BP 138/86, HR 92, SpO2 97%.",
            {
                "duration_seconds": 1.2,
                "detected_language": "en",
                "processing_time_ms": 45.0,
                "container_format": "m4a",
                "segments": [],
                "segments_count": 1,
                "vad_filtered": True,
                "vad_backend": "silero_vad_v6.onnx",
                "model": "tiny.en",
                "engine": "stt-engine (tiny.en int8)",
            },
        ),
    )
    pa_resp = client.post(
        "/api/process-audio",
        files={"file": ("field_note.m4a", m4a_bytes, "audio/mp4")},
        data={"encounter_id": "EMS-AUDIO-102", "call_sign": "Medic 9"},
    )
    assert pa_resp.status_code == 200
    pa_json = pa_resp.json()
    assert pa_json["encounter_id"] == "EMS-AUDIO-102"
    assert pa_json["edge_metrics"]["asr_engine"] == "stt-engine (tiny.en int8)"
    assert pa_json["edge_metrics"]["container_format"] == "m4a"
    assert any(m["name"] == "Aspirin" for m in pa_json["clinical_data"]["medications"])

    # 5. Patient History
    hist_resp = client.get("/api/patient-history")
    assert hist_resp.status_code == 200
    hist = hist_resp.json()
    assert len(hist) >= 2
    assert any(item["encounter_id"] == "EMS-TEST-101" for item in hist)
    assert any(item["encounter_id"] == "EMS-AUDIO-102" for item in hist)

    # 6. Ledger + Integrity Verify
    ledger_resp = client.get("/api/ledger")
    assert ledger_resp.status_code == 200
    assert len(ledger_resp.json()) >= 3  # GENESIS + EMS-TEST-101 + EMS-AUDIO-102

    verify_resp = client.get("/api/ledger/verify")
    assert verify_resp.status_code == 200
    assert verify_resp.json()["is_valid"] is True

    # 7. Download PDF (GET) and Generate PDF (POST)
    pdf_get = client.get("/api/download-pdf/EMS-TEST-101")
    assert pdf_get.status_code == 200
    assert pdf_get.headers["content-type"] == "application/pdf"
    assert pdf_get.content.startswith(b"%PDF-")

    pdf_post = client.post(
        "/api/generate-pdf",
        json={
            "clinical_data": data["clinical_data"],
            "audit_block": data["audit_block"],
            "encounter_id": "EMS-TEST-101",
            "call_sign": "Medic 7",
        },
    )
    assert pdf_post.status_code == 200
    assert pdf_post.content.startswith(b"%PDF-")


class _StubVAD:
    def reset(self) -> None:
        pass

    def speech_probability(self, frame: np.ndarray) -> float:
        return 0.9 if float(np.max(np.abs(frame))) > 0.05 else 0.01


class _StubASR:
    def transcribe(self, audio: np.ndarray, sample_rate: int = 16000, beam_size=None) -> ASRResult:
        dur = audio.size / float(sample_rate)
        text = "Medic 4 chest pain" if beam_size == 1 else "Medic 4 on scene with severe chest pain."
        return ASRResult(text=text, latency_ms=5.0, audio_duration_s=dur, rtf=0.02)


def test_websocket_realtime_transcribe_streams_partials_and_final(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    isolated_ledger = CryptographicLedger(db_path=str(tmp_path / "ws_stream.db"))
    monkeypatch.setattr(backend_main, "ledger_instance", isolated_ledger)

    def _build_stub_session(on_event):
        cfg = EngineConfig(
            sample_rate=16000,
            frame_samples=512,
            enable_partials=True,
            partial_interval_ms=0,
            min_partial_audio_ms=100,
            silence_hangover_ms=160,
            min_speech_ms=96,
        )
        pipeline = STTPipeline(config=cfg, on_event=on_event, vad=_StubVAD(), asr=_StubASR())
        return RealtimeAudioSession(pipeline=pipeline)

    monkeypatch.setattr(edge_ai_instance, "create_stream_session", _build_stub_session)

    client = TestClient(backend_main.app)
    health = client.get("/api/health").json()
    assert health["ws_endpoint"] == "/ws/transcribe"
    initial_height = isolated_ledger.get_latest_block().index

    voiced = (np.ones(512 * 15, dtype=np.float32) * 0.4 * 32767.0).astype("<i2").tobytes()
    silence = np.zeros(512 * 8, dtype="<i2").tobytes()

    with client.websocket_connect("/ws/transcribe") as ws:
        ws.send_json(
            {
                "type": "start",
                "encounter_id": "WS-LIVE-1",
                "call_sign": "Medic 4",
                "auto_extract": True,
                "sample_rate": 16000,
                "channels": 1,
                "encoding": "pcm_s16le",
            }
        )
        ready_msg = ws.receive_json()
        assert ready_msg["type"] == "ready"
        assert ready_msg["session_id"]
        assert ready_msg["sample_rate"] == 16000

        # Stream raw binary PCM chunks and confirm partial never writes to ledger
        half = len(voiced) // 2
        ws.send_bytes(voiced[:half])
        ws.send_bytes(voiced[half:])
        assert isolated_ledger.get_latest_block().index == initial_height

        ws.send_bytes(silence)
        ws.send_json({"type": "stop"})

        events = []
        while True:
            msg = ws.receive_json()
            events.append(msg)
            if msg["type"] == "completed":
                break

    kinds = [e["type"] for e in events]
    assert "partial" in kinds
    assert "final" in kinds
    completed = events[-1]
    assert completed["type"] == "completed"
    assert "Medic 4 on scene" in completed["transcript"]
    assert completed["clinical_response"] is not None
    assert completed["clinical_response"]["encounter_id"] == "WS-LIVE-1"
    assert isolated_ledger.get_latest_block().index == initial_height + 1
    assert isolated_ledger.verify_integrity().is_valid is True


def test_websocket_cancel_and_disconnect_cleanup_without_ledger_write(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    isolated_ledger = CryptographicLedger(db_path=str(tmp_path / "ws_cancel.db"))
    monkeypatch.setattr(backend_main, "ledger_instance", isolated_ledger)
    created_sessions: list[RealtimeAudioSession] = []

    def _build_stub_session(on_event):
        cfg = EngineConfig(
            sample_rate=16000,
            frame_samples=512,
            enable_partials=True,
            partial_interval_ms=0,
            min_partial_audio_ms=96,
            silence_hangover_ms=500,
            min_speech_ms=96,
        )
        pipeline = STTPipeline(config=cfg, on_event=on_event, vad=_StubVAD(), asr=_StubASR())
        sess = RealtimeAudioSession(pipeline=pipeline)
        created_sessions.append(sess)
        return sess

    monkeypatch.setattr(edge_ai_instance, "create_stream_session", _build_stub_session)
    client = TestClient(backend_main.app)
    initial_height = isolated_ledger.get_latest_block().index
    voiced = (np.ones(512 * 10, dtype=np.float32) * 0.4 * 32767.0).astype("<i2").tobytes()

    # 1. Explicit cancel empties buffers and skips ledger
    with client.websocket_connect("/ws/transcribe") as ws:
        ws.send_json({"type": "start", "auto_extract": True})
        assert ws.receive_json()["type"] == "ready"
        ws.send_bytes(voiced)
        ws.send_json({"type": "cancel"})
        while True:
            ev = ws.receive_json()
            if ev["type"] == "cancelled":
                break

    assert len(created_sessions[0]._pcm_buf) == 0
    assert created_sessions[0].pipeline._pending_partial is None
    assert len(created_sessions[0].pipeline._final_queue) == 0
    assert isolated_ledger.get_latest_block().index == initial_height

    # 2. Abrupt disconnect mid-speech cleans up buffers and never seals ledger
    with client.websocket_connect("/ws/transcribe") as ws:
        ws.send_json({"type": "start", "auto_extract": True})
        assert ws.receive_json()["type"] == "ready"
        ws.send_bytes(voiced[:300])  # Unaligned partial leftover PCM

    assert len(created_sessions[1]._pcm_buf) == 0
    assert created_sessions[1]._closed is True
    assert isolated_ledger.get_latest_block().index == initial_height


def test_backpressure_coalescing_under_slow_asr():
    class _SlowStubASR:
        def __init__(self) -> None:
            self.calls = 0

        def transcribe(self, audio: np.ndarray, sample_rate: int = 16000, beam_size=None) -> ASRResult:
            self.calls += 1
            time.sleep(0.05)
            dur = audio.size / float(sample_rate)
            text = "Medic four chest pain" if beam_size == 1 else "Medic 4 severe chest pain."
            return ASRResult(text=text, latency_ms=50.0, audio_duration_s=dur, rtf=0.2)

    events = []
    cfg = EngineConfig(
        sample_rate=16000,
        frame_samples=512,
        enable_partials=True,
        partial_interval_ms=0,
        min_partial_audio_ms=32,
        silence_hangover_ms=128,
        min_speech_ms=64,
    )
    slow_asr = _SlowStubASR()
    pipeline = STTPipeline(config=cfg, on_event=events.append, vad=_StubVAD(), asr=slow_asr)
    sess = RealtimeAudioSession(pipeline=pipeline)
    sess.start()

    # Rapidly feed 20 active frames while slow ASR blocks -> must coalesce partials
    voiced_frame = (np.ones(512, dtype=np.float32) * 0.4 * 32767.0).astype("<i2").tobytes()
    for _ in range(20):
        sess.push_pcm16_bytes(voiced_frame)
        time.sleep(0.004)
    sess.stop()

    assert pipeline.coalesced_partials >= 1
    assert pipeline._pending_partial is None
    assert len(pipeline._final_queue) == 0
    assert any(ev.type == "final" for ev in events)
