from __future__ import annotations

import json
from datetime import datetime, timezone
from enum import Enum
from pathlib import Path

from pdf_generator import (
    ClinicalRecordData,
    HospitalInfo,
    generate_clinical_record_pdf,
    generate_pdf_file,
    generate_pdf_from_json,
)

SAMPLE_JSON_PATH = Path(__file__).parent / "sample_note.json"


class _FakeVerificationStatus(Enum):
    VERIFIED = "VERIFIED"


def test_generate_pdf_from_sample_json() -> None:
    payload = json.loads(SAMPLE_JSON_PATH.read_text(encoding="utf-8"))
    pdf_bytes = generate_pdf_from_json(
        payload,
        hospital={
            "hospital_name": "Cortex Nova Hospital",
            "hospital_code": "CNH-001",
            "address": "100 Medical Center Dr",
            "contact_number": "+1-555-0100",
        },
        record_meta={"verification_status": "VERIFIED"},
    )
    assert pdf_bytes.startswith(b"%PDF-")
    assert len(pdf_bytes) > 1000


def test_generate_clinical_record_pdf_with_duck_typed_record() -> None:
    payload = json.loads(SAMPLE_JSON_PATH.read_text(encoding="utf-8"))
    record = ClinicalRecordData(
        encounter_id="LOC-1766379500-DUCK",
        clinical_data=payload,
        verification_status=_FakeVerificationStatus.VERIFIED,
        received_at=datetime(2026, 12, 22, 10, 15, 0, tzinfo=timezone.utc),
        record_status="PENDING",
        schema_version="v2",
        payload_hash="a" * 64,
        block_hash="b" * 64,
        previous_hash="0" * 64,
    )
    hospital = HospitalInfo(hospital_name="Test EMS Receiving Hospital", hospital_code="ER-1")
    pdf_bytes = generate_clinical_record_pdf(record, hospital)
    assert pdf_bytes.startswith(b"%PDF-")
    assert len(pdf_bytes) > 1000


def test_generate_pdf_with_minimal_json_and_xml_chars(tmp_path: Path) -> None:
    minimal = {
        "resourceType": "Bundle",
        "encounterId": "LOC-MIN-1",
        "chiefComplaint": "Pain <severe> & nausea",
        "auditHash": "UNSEALED-OFFLINE",
        "entry": [],
    }
    out_json = tmp_path / "minimal.json"
    out_pdf = tmp_path / "minimal.pdf"
    out_json.write_text(json.dumps(minimal), encoding="utf-8")

    result_path = generate_pdf_file(out_json, out_pdf)
    assert result_path.exists()
    content = result_path.read_bytes()
    assert content.startswith(b"%PDF-")
    assert len(content) > 500
