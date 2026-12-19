"""Automated integration tests for edge_server linking stt_engine, Field-to-Record NLP, ledger, and pdf_mapper."""

from __future__ import annotations

import io
import sqlite3
import wave
from pathlib import Path
from types import SimpleNamespace

import numpy as np
from fastapi.testclient import TestClient

from edge_server.app import create_app
from edge_server.ledger import AuditLedger
from edge_server.pdf_mapper import build_clinical_note_entries
from stt_engine.pipeline import TranscriptionEvent
from nlp.json_generator import process_transcript


class _FakeSTT:
    def __init__(self) -> None:
        self.calls: list[int] = []
        self.on_event = None

    def run_audio_samples(
        self,
        audio: np.ndarray,
        realtime: bool = False,
        fallback_full_if_non_silent: bool = False,
    ) -> list[TranscriptionEvent]:
        del realtime, fallback_full_if_non_silent
        self.calls.append(int(audio.size))
        return [
            TranscriptionEvent(
                type="final",
                text="Administered morphine 4 mg IV at 10:48 AM.",
                utterance_id=1,
                latency_ms=12.4,
                audio_duration_s=1.0,
                rtf=0.012,
            )
        ]


class _FakeStreamingSTT:
    def __init__(self) -> None:
        self.config = SimpleNamespace(frame_samples=512)
        self.on_event = None
        self.frames: list[np.ndarray] = []

    def start_stream_session(self) -> None:
        self.frames.clear()

    def push_audio_frame(self, frame: np.ndarray) -> None:
        self.frames.append(frame)
        self.on_event(
            TranscriptionEvent(
                type="partial",
                text="Patient reports chest pain",
                utterance_id=1,
                latency_ms=20.0,
                audio_duration_s=1.0,
                rtf=0.02,
            )
        )

    def stop_stream_session(self) -> None:
        self.on_event(
            TranscriptionEvent(
                type="final",
                text="Patient reports chest pain.",
                utterance_id=1,
                latency_ms=35.0,
                audio_duration_s=1.2,
                rtf=0.03,
            )
        )


def _make_wav_bytes(seconds: float = 0.5, sr: int = 16000) -> bytes:
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        samples = (np.sin(np.linspace(0, 20, int(seconds * sr))) * 8000).astype(np.int16)
        wf.writeframes(samples.tobytes())
    return buf.getvalue()


def test_health_transcribe_extract_history_and_ledger_verification(tmp_path: Path) -> None:
    db_path = tmp_path / "ledger.db"
    fake_stt = _FakeSTT()
    app = create_app(stt_pipeline=fake_stt, ledger_path=db_path, use_ner=False, load_stt=False)

    with TestClient(app) as client:
        # 1. Health endpoint
        health = client.get("/api/health")
        assert health.status_code == 200
        hdata = health.json()
        assert hdata["status"] == "ok"
        assert hdata["offline"] is True
        assert hdata["stt_ready"] is True
        assert hdata["nlp_ready"] is True

        # 2. WAV upload -> in-memory decode -> STT
        wav = _make_wav_bytes()
        tx_resp = client.post(
            "/api/transcribe",
            files={"file": ("recording.wav", wav, "audio/wav")},
        )
        assert tx_resp.status_code == 200
        assert "morphine 4 mg" in tx_resp.json()["text"].lower()
        assert fake_stt.calls == [8000]

        # 3. Extract clinical JSON + seal ledger + map to json_to_pdf schema
        ext_resp = client.post(
            "/api/extract",
            json={
                "transcript": (
                    "At 10:48 AM, administered morphine 4 mg IV for severe chest pain. "
                    "Established IV access and started monitoring. "
                    "Administered oxygen supply at 4L per minute. "
                    "Given paracetomal 650. Patient denies shortness of breath."
                ),
                "encounter_id": "ENC-TEST-001",
                "unit": "Medic 7",
                "clinician": "A. Rivera",
            },
        )
        assert ext_resp.status_code == 200
        note = ext_resp.json()
        assert note["encounterId"] == "ENC-TEST-001"
        assert note["resourceType"] == "Bundle"
        assert len(note["auditHash"]) == 64
        assert any(e["resource"] == "MedicationAdministration" for e in note["entry"])
        assert any(
            e["resource"] == "MedicationAdministration"
            and e["drug"] == "paracetamol"
            and e["dosage"]["value"] == 650
            and e["dosage"]["unit"] == "mg"
            for e in note["entry"]
        )
        oxygen = next(
            e for e in note["entry"]
            if e["resource"] == "Procedure" and "oxygen" in e["name"].lower()
        )
        assert oxygen["details"] == "Flow rate: 4 L/min"
        assert len(note["observations"]) >= 1

        pdf_doc = note["pdfDocument"]
        assert pdf_doc["documentId"] == "ENC-TEST-001"
        assert pdf_doc["documentTitle"] == "Emergency Clinical Handover"
        assert pdf_doc["sealSection"]["entries"][0]["value"] == note["auditHash"]
        assert any(t["title"] == "Medications" for t in pdf_doc["tables"])

        # 4. History (lightweight default + full include_pdf mode) & verification
        hist = client.get("/api/history")
        assert hist.status_code == 200
        assert len(hist.json()["items"]) == 1
        assert "pdfDocument" not in hist.json()["items"][0]["note"]
        assert hist.json()["verification"]["valid"] is True

        hist_full = client.get("/api/history?include_pdf=true")
        assert hist_full.status_code == 200
        assert "pdfDocument" in hist_full.json()["items"][0]["note"]

        ver = client.get("/api/ledger/verify")
        assert ver.status_code == 200
        assert ver.json()["valid"] is True
        assert ver.json()["block_count"] == 1


def test_extract_maps_oxygen_flow_and_asr_medication_aliases() -> None:
    raw = process_transcript(
        "Administered oxygen supply at 4L per minute. Given paracetomal 650.",
        use_ner=False,
    )
    entries, _, _ = build_clinical_note_entries(raw)

    oxygen = next(entry for entry in entries if entry["resource"] == "Procedure")
    medication = next(
        entry for entry in entries
        if entry["resource"] == "MedicationAdministration"
    )
    assert oxygen["name"].lower() == "oxygen supply"
    assert oxygen["details"] == "Flow rate: 4 L/min"
    assert medication["drug"] == "paracetamol"
    assert medication["dosage"]["value"] == 650
    assert medication["dosage"]["unit"] == "mg"


def test_ledger_detects_tampering(tmp_path: Path) -> None:
    db_path = tmp_path / "tamper.db"
    ledger = AuditLedger(db_path)
    ledger.append_record(
        encounter_id="ENC-1",
        unit="Medic 1",
        clinician="Paramedic",
        title="Morphine 4 mg IV",
        transcript="Administered morphine 4 mg IV.",
        payload={"a": 1},
    )
    assert ledger.verify_chain()["valid"] is True

    with sqlite3.connect(str(db_path)) as conn:
        conn.execute("UPDATE ledger_blocks SET payload_json = '{\"a\":999}' WHERE encounter_id = 'ENC-1'")
        conn.commit()

    check = ledger.verify_chain()
    assert check["valid"] is False
    assert check["invalid_block_id"] == 1


def test_websocket_transcribes_pcm_while_recording(tmp_path: Path) -> None:
    fake_stt = _FakeStreamingSTT()
    app = create_app(
        stt_pipeline=fake_stt,
        ledger_path=tmp_path / "stream_ledger.db",
        use_ner=False,
        load_stt=False,
    )

    with TestClient(app) as client:
        with client.websocket_connect("/ws/transcribe") as websocket:
            assert websocket.receive_json() == {"type": "ready"}
            websocket.send_json({"type": "start"})
            websocket.send_bytes(np.arange(512, dtype=np.int16).tobytes())
            partial = websocket.receive_json()
            assert partial["type"] == "partial"
            assert partial["text"] == "Patient reports chest pain"

            websocket.send_json({"type": "stop"})
            while True:
                message = websocket.receive_json()
                if message["type"] == "completed":
                    break

    assert "Patient reports chest pain." in message["transcript"]
    assert len(fake_stt.frames) == 1
    assert fake_stt.frames[0].shape == (512,)


def _make_mp4_aac_bytes(seconds: float = 0.5, sr: int = 16000) -> bytes:
    import av

    buf = io.BytesIO()
    with av.open(buf, mode="w", format="mp4") as container:
        stream = container.add_stream("aac", rate=sr, layout="mono")
        total = int(seconds * sr)
        t = np.linspace(0.0, seconds, total, endpoint=False)
        pcm = (np.sin(2.0 * np.pi * 440.0 * t) * 0.25).astype(np.float32)
        chunk = 1024
        for idx in range(0, total, chunk):
            part = pcm[idx : idx + chunk]
            if part.size < chunk:
                part = np.pad(part, (0, chunk - part.size))
            frame = av.AudioFrame.from_ndarray(part.reshape(1, -1), format="fltp", layout="mono")
            frame.sample_rate = sr
            for packet in stream.encode(frame):
                container.mux(packet)
        for packet in stream.encode(None):
            container.mux(packet)
    return buf.getvalue()


def test_mp4_aac_in_memory_decoding(tmp_path: Path) -> None:
    db_path = tmp_path / "mp4_ledger.db"
    fake_stt = _FakeSTT()
    app = create_app(stt_pipeline=fake_stt, ledger_path=db_path, use_ner=False, load_stt=False)

    mp4_bytes = _make_mp4_aac_bytes()
    with TestClient(app) as client:
        resp = client.post(
            "/api/transcribe",
            files={"file": ("recording.mp4", mp4_bytes, "audio/mp4")},
        )
    assert resp.status_code == 200
    assert "morphine 4 mg" in resp.json()["text"].lower()
    assert len(fake_stt.calls) == 1
    assert fake_stt.calls[0] >= 7000


def test_real_stt_rejects_near_silent_noise_without_hallucination(tmp_path: Path) -> None:
    from stt_engine.config import EngineConfig
    from stt_engine.pipeline import STTPipeline

    cfg = EngineConfig()
    if not (cfg.resolved_vad_path().exists() and (cfg.resolved_asr_dir() / "model.bin").exists()):
        import pytest
        pytest.skip("Offline STT model weights not present")

    rng = np.random.default_rng(7)
    noise = (rng.normal(0.0, 0.0005, 16000 * 2)).astype(np.float32)
    pipeline = STTPipeline(config=cfg)
    events = pipeline.run_audio_samples(noise, fallback_full_if_non_silent=True)
    assert events == []


def test_camelcase_encounter_id_idempotent_sync_and_tampered_pdf_status(tmp_path: Path) -> None:
    db_path = tmp_path / "idempotent_ledger.db"
    app = create_app(stt_pipeline=_FakeSTT(), ledger_path=db_path, use_ner=False, load_stt=False)

    payload = {
        "transcript": "At 10:48 AM, given Calpol 650 PO. BP 148/92, SpO2 92%. Penicillin allergy.",
        "encounterId": "ENC-CAMEL-1",
        "unit": "Medic 9",
        "clinician": "S. Lee",
    }
    with TestClient(app) as client:
        first = client.post("/api/extract", json=payload)
        assert first.status_code == 200
        d1 = first.json()
        assert d1["encounterId"] == "ENC-CAMEL-1"
        assert d1["alerts"] == ["Allergy: Penicillin"]

        # Duplicate retry with identical encounterId & content is idempotent (no 500/duplicate).
        retry = client.post("/api/extract", json=payload)
        assert retry.status_code == 200
        assert retry.json()["auditHash"] == d1["auditHash"]
        assert client.get("/api/ledger/verify").json()["block_count"] == 1

        # Reusing same encounterId for different clinical content raises 409 Conflict cleanly.
        conflict = client.post("/api/extract", json={**payload, "transcript": "Different note"})
        assert conflict.status_code == 409

        # Simulate database tampering and confirm /api/history?include_pdf=true reflects it.
        with sqlite3.connect(str(db_path)) as conn:
            conn.execute("UPDATE ledger_blocks SET transcript = 'ALTERED' WHERE encounter_id = 'ENC-CAMEL-1'")
            conn.execute("UPDATE ledger_blocks SET block_hash = 'deadbeef' WHERE encounter_id = 'ENC-CAMEL-1'")
            conn.commit()

        hist = client.get("/api/history?include_pdf=true")
        assert hist.status_code == 200
        assert hist.json()["verification"]["valid"] is False
        pdf_doc = hist.json()["items"][0]["note"]["pdfDocument"]
        assert pdf_doc["statusTag"] == "TAMPER DETECTED"
        assert pdf_doc["statusSeverity"] == "CRITICAL"


def test_ledger_detects_title_and_transcript_column_tampering_and_reports_all(tmp_path: Path) -> None:
    db_path = tmp_path / "col_tamper.db"
    ledger = AuditLedger(db_path)
    ledger.append_record("ENC-A", "M1", "P1", "Original A", "Note A", {"transcript": "Note A"})
    ledger.append_record("ENC-B", "M1", "P1", "Original B", "Note B", {"transcript": "Note B"})
    assert ledger.verify_chain()["valid"] is True

    with sqlite3.connect(str(db_path)) as conn:
        conn.execute("UPDATE ledger_blocks SET title = 'FORGED' WHERE encounter_id = 'ENC-A'")
        conn.execute("UPDATE ledger_blocks SET transcript = 'FORGED B' WHERE encounter_id = 'ENC-B'")
        conn.commit()

    check = ledger.verify_chain()
    assert check["valid"] is False
    assert check["invalid_blocks"] == [1, 2]


def test_record_fetch_amendment_pagination_and_api_key_auth(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("EDGE_API_KEY", "secret-token")
    db_path = tmp_path / "lifecycle.db"
    app = create_app(stt_pipeline=_FakeSTT(), ledger_path=db_path, use_ner=False, load_stt=False)

    headers = {"X-API-Key": "secret-token"}
    with TestClient(app) as client:
        assert client.get("/api/history").status_code == 401
        assert client.post("/api/extract", json={"transcript": "Given morphine 4 mg IV."}).status_code == 401

        r = client.post(
            "/api/extract",
            headers=headers,
            json={
                "transcript": (
                    "45-year-old male with chest pain. Administered morphine 4 mg IV for chest pain. "
                    "Oxygen therapy at 4 L/min. At 5:35 PM confirmed oxygen therapy entry. "
                    "Withheld aspirin 325 mg PO. SpO2 88%."
                ),
                "encounter_id": "ENC-LIFE-1",
            },
        )
        assert r.status_code == 200
        pdf = r.json()["pdfDocument"]
        meta = {p["key"]: p["value"] for p in pdf["metadataPairs"]}
        assert meta["Age / Sex"] == "45 years / Male"
        assert meta["Chief Complaint"] == "chest pain"
        med_table = next(t for t in pdf["tables"] if t["title"] == "Medications")
        assert any("For: chest pain" in row[0] for row in med_table["rows"])
        proc_table = next(t for t in pdf["tables"] if t["title"] == "Procedures")
        assert "Flow rate: 4 L/min" in proc_table["rows"][0][3]
        assert "Confirmed: 5:35 PM" in proc_table["rows"][0][3]
        assert any("Withheld: aspirin" in a for a in pdf["alerts"])
        assert any("Abnormal vitals" in a for a in pdf["alerts"])

        # Amend / approve append-only version #v2
        amend = client.post(
            "/api/records/ENC-LIFE-1/amend",
            headers=headers,
            json={"review_status": "APPROVED", "amendment_note": "Verified by MD"},
        )
        assert amend.status_code == 200
        assert amend.json()["encounterId"] == "ENC-LIFE-1#v2"
        assert amend.json()["supersedes"] == "ENC-LIFE-1"
        assert amend.json()["reviewStatus"] == "APPROVED"

        hist = client.get("/api/history?limit=1&offset=0&search=ENC-LIFE-1", headers=headers)
        assert hist.status_code == 200
        assert hist.json()["total_count"] == 2
        assert len(hist.json()["items"]) == 1
        assert client.get("/api/ledger/verify", headers=headers).json()["valid"] is True
        assert client.get("/api/records/ENC-LIFE-1", headers=headers).status_code == 200
        fhir = client.get("/api/records/ENC-LIFE-1/fhir", headers=headers)
        assert fhir.status_code == 200
        bundle = fhir.json()
        assert bundle["resourceType"] == "Bundle"
        assert bundle["type"] == "collection"
        rtypes = {e["resource"]["resourceType"] for e in bundle["entry"]}
        assert {"Patient", "Encounter", "MedicationAdministration", "Procedure", "Observation"}.issubset(rtypes)
        assert client.get("/api/records/NOPE", headers=headers).status_code == 404
        assert client.get("/api/history?limit=-1", headers=headers).status_code == 422


def test_brand_to_generic_pdf_fhir_and_transcribe_diarization(tmp_path: Path) -> None:
    db_path = tmp_path / "brand_demo.db"
    app = create_app(stt_pipeline=_FakeSTT(), ledger_path=db_path, use_ner=False, load_stt=False)
    with TestClient(app) as client:
        r = client.post(
            "/api/extract",
            json={
                "transcript": "Administered Calpol 650 PO and Augmentin 625 PO. Established IV access 18G left AC on second attempt.",
                "encounter_id": "ENC-BRAND-1",
            },
        )
        assert r.status_code == 200
        pdf = r.json()["pdfDocument"]
        med_table = next(t for t in pdf["tables"] if t["title"] == "Medications")
        assert any("Paracetamol" in row[0] and 'Spoken brand: "Calpol 650"' in row[0] and "650 mg" in row[1] for row in med_table["rows"])
        assert any("Amoxicillin" in row[0] and 'Spoken brand: "Augmentin 625"' in row[0] and "500 mg" in row[1] for row in med_table["rows"])
        assert any("Clavulanic acid" in row[0] and "125 mg" in row[1] for row in med_table["rows"])
        proc_table = next(t for t in pdf["tables"] if t["title"] == "Procedures")
        assert "18G" in proc_table["rows"][0][3] and "left AC" in proc_table["rows"][0][3] and "2 attempts" in proc_table["rows"][0][3]

        fhir = client.get("/api/records/ENC-BRAND-1/fhir").json()
        med_texts = [
            e["resource"]["medicationCodeableConcept"]["text"]
            for e in fhir["entry"]
            if e["resource"]["resourceType"] == "MedicationAdministration"
        ]
        assert any("paracetamol" in t.lower() and "Calpol 650" in t for t in med_texts)

        import io
        import wave
        import numpy as np

        buf = io.BytesIO()
        t = np.arange(16000 * 2, dtype=np.float32) / 16000.0
        wav_data = (0.3 * np.sin(2.0 * np.pi * 220.0 * t) * 32767.0).astype("<i2")
        with wave.open(buf, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(16000)
            wf.writeframes(wav_data.tobytes())
        tr = client.post(
            "/api/transcribe",
            files={"file": ("demo.wav", buf.getvalue(), "audio/wav")},
            data={"isolate_voice": "true"},
        )
        assert tr.status_code == 200
        assert "diarization" in tr.json()
        assert "snr_before_db" in tr.json()["diarization"]


