import os
import re
import sys
from urllib.parse import quote

import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, os.path.dirname(os.path.dirname(__file__)))
os.environ.setdefault("MEDICSCRIBE_LEDGER_PATH", ":memory:")

from ledger import CryptographicLedger
from pdf_generator import _format_local_time, generate_handover_pdf
from schemas import ClinicalExtraction

import main


@pytest.fixture
def api_and_ledger(tmp_path, monkeypatch):
    ledger = CryptographicLedger(str(tmp_path / "ledger.sqlite3"))
    monkeypatch.setattr(main, "ledger_instance", ledger)
    with TestClient(main.app) as client:
        yield client, ledger


def clinical_record(**updates):
    data = {
        "patient": {
            "age": 46,
            "gender": "Unknown",
            "chief_complaint": "SpO2 < 90% & GCS < 8; N&V",
            "call_sign_or_unit": "Medic & 4",
        },
        "vitals": [{
            "bp_systolic": 88,
            "bp_diastolic": 60,
            "heart_rate": 132,
            "respiratory_rate": 28,
            "spo2": 88,
            "gcs": 8,
            "blood_glucose": 62,
            "timestamp": "2026-12-07T07:26:31Z",
        }],
        "medications": [{
            "name": "Saline < 0.9% & medication",
            "raw_term": "N&V \"relief\"",
            "dose": "5",
            "unit": "µg",
            "route": "IV",
        }],
        "procedures": [{
            "name": "Oxygen → mask",
            "site": "Left arm",
            "success": True,
            "details": "Temperature 37°C; score ≤ 8",
        }],
        "narrative_summary": "Pain > 7; ± symptoms. " * 1200,
        "flags_or_allergies": ["N&V", "GCS < 8"],
    }
    data.update(updates)
    return ClinicalExtraction.model_validate(data)


def ledger_payload(encounter_id, clinical_data):
    return {
        "encounter_id": encounter_id,
        "call_sign": clinical_data.patient.call_sign_or_unit,
        "transcript": "Original note: SpO2 < 90% & pain > 7",
        "clinical_data": clinical_data.model_dump(),
        "fhir_bundle_id": "bundle-test-123",
    }


def test_pdf_handles_special_text_unicode_and_multiple_pages():
    clinical_data = clinical_record()
    pdf = generate_handover_pdf(
        clinical_data,
        encounter_id="EMS <&> 1",
        transcript=("Dictation & field notes → " * 1200),
        verification_status="PROVISIONAL_UNVERIFIED",
    )

    assert pdf.startswith(b"%PDF-")
    assert len(pdf) > 1000
    assert len(re.findall(rb"/Type\s*/Page\b", pdf)) > 1


def test_pdf_and_timestamp_support_minimal_and_unusual_timestamps():
    pdf = generate_handover_pdf(ClinicalExtraction(), encounter_id="minimal")

    assert pdf.startswith(b"%PDF-")
    assert _format_local_time(None) == "Scene"
    assert "IST +05:30" in _format_local_time("2026-12-07T07:26:31Z")
    assert _format_local_time("on scene") == "on scene"


def test_get_download_headers_inline_filename_and_not_found(api_and_ledger):
    client, ledger = api_and_ledger
    clinical_data = ClinicalExtraction()
    encounter_id = 'EMS "unsafe"'
    ledger.append_record(encounter_id, ledger_payload(encounter_id, clinical_data))
    encoded_id = quote(encounter_id, safe="")

    attachment = client.get(f"/api/download-pdf/{encoded_id}")
    inline = client.get(f"/api/download-pdf/{encoded_id}?inline=true")

    assert attachment.status_code == inline.status_code == 200
    assert attachment.headers["content-disposition"].startswith("attachment;")
    assert inline.headers["content-disposition"].startswith("inline;")
    assert "unsafe" in attachment.headers["content-disposition"]
    assert '"unsafe"' not in attachment.headers["content-disposition"]
    assert attachment.headers["x-ledger-verified"] == "true"
    assert attachment.headers["cache-control"] == "no-store"
    assert client.get("/api/download-pdf/missing").status_code == 404


def test_tampered_ledger_still_returns_pdf_with_warning(api_and_ledger):
    client, ledger = api_and_ledger
    clinical_data = ClinicalExtraction()
    block = ledger.append_record("tamper-case", ledger_payload("tamper-case", clinical_data))
    with ledger._get_connection() as connection:
        connection.execute(
            "UPDATE audit_blocks SET payload_hash = ? WHERE block_index = ?",
            ("f" * 64, block.index),
        )

    response = client.get("/api/download-pdf/tamper-case")

    assert response.status_code == 200
    assert response.content.startswith(b"%PDF-")
    assert response.headers["x-ledger-verified"] == "false"
    assert response.headers["x-ledger-verification-status"] == "TAMPER_DETECTED"


def test_duplicate_encounter_uses_latest_block_in_history_and_pdf(api_and_ledger):
    client, ledger = api_and_ledger
    first = ClinicalExtraction(narrative_summary="first version")
    latest = ClinicalExtraction(narrative_summary="latest version")
    ledger.append_record("duplicate-case", ledger_payload("duplicate-case", first))
    latest_block = ledger.append_record("duplicate-case", ledger_payload("duplicate-case", latest))

    history = client.get("/api/patient-history").json()
    matching = [item for item in history if item["encounter_id"] == "duplicate-case"]
    download = client.get("/api/download-pdf/duplicate-case")

    assert len(matching) == 1
    assert matching[0]["block_index"] == latest_block.index
    assert download.headers["x-block-index"] == str(latest_block.index)


def test_post_accepts_provisional_and_verifies_matching_ledger_block(api_and_ledger):
    client, ledger = api_and_ledger
    clinical_data = clinical_record(narrative_summary="Edited clinical data")
    standalone = client.post("/api/generate-pdf", json={
        "clinical_data": clinical_data.model_dump(),
        "encounter_id": "draft",
    })
    assert standalone.status_code == 200
    assert standalone.headers["x-ledger-verified"] == "false"
    assert standalone.content.startswith(b"%PDF-")

    record = ClinicalExtraction()
    block = ledger.append_record("verified-case", ledger_payload("verified-case", record))
    verified = client.post("/api/generate-pdf", json={
        "clinical_data": record.model_dump(),
        "audit_block": block.model_dump(),
        "encounter_id": "verified-case",
    })
    forged = client.post("/api/generate-pdf", json={
        "clinical_data": clinical_data.model_dump(),
        "audit_block": block.model_dump(),
        "encounter_id": "verified-case",
    })
    wrong_encounter = client.post("/api/generate-pdf", json={
        "clinical_data": record.model_dump(),
        "audit_block": block.model_dump(),
        "encounter_id": "other-case",
    })

    assert verified.status_code == 200
    assert verified.headers["x-ledger-verified"] == "true"
    assert forged.status_code == 200
    assert forged.headers["x-ledger-verified"] == "false"
    assert "x-block-hash" not in forged.headers
    assert wrong_encounter.headers["x-ledger-verified"] == "false"
