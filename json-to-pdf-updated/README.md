# JSON-to-PDF Converter (`json-to-pdf-updated`)

Standalone copy of the server's structured clinical handover PDF engine (`backend/app/services/pdf_generator.py`), decoupled from FastAPI and SQLAlchemy so you can drop it into your app-side repo as-is.

The original server files were left untouched.

## Files Included

- `pdf_generator.py` — Complete ReportLab PDF engine matching the server's exact layout, colors, margins, tables, section order, and footer, plus a `generate_pdf_from_json` wrapper, `generate_pdf_file` helper, and CLI.
- `__init__.py` — Package exports (`ClinicalRecordData`, `HospitalInfo`, `generate_clinical_record_pdf`, `generate_pdf_from_json`, `generate_pdf_file`).
- `clinical_note_schema.py` — Optional standalone Pydantic schema matching `ClinicalNoteIngest` from the server (`backend/app/schemas/clinical_note.py`).
- `requirements.txt` — Minimal dependency list (`reportlab>=4.2.5`).
- `sample_note.json` — Synthetic `ClinicalNote` example exercising every rendered PDF section.
- `test_pdf_generator.py` — Standalone tests with no FastAPI/SQLAlchemy/DB dependency.
- `pdfexport/` — Native Kotlin Android `:pdfexport` library module (linked by `field-to-record-android-main/android/settings.gradle`) porting this exact 14-section layout (`#0F3D5E` / `#7F1D1D`, 0.6 in margins, repeating grid table headers, Audit Reference footer) to `android.graphics.pdf.PdfDocument` with optional `LETTER`/`A4` page size and watermark support.

## What Was Decoupled from the Server

Only the ORM imports (`app.models.clinical_record.ClinicalRecord` and `app.models.hospital.Hospital`) were replaced with lightweight dataclasses (`ClinicalRecordData` and `HospitalInfo`) and duck-typing helpers:

- `generate_clinical_record_pdf(record, hospital=None)` still accepts the server's SQLAlchemy models directly as well as `ClinicalRecordData` / `HospitalInfo` / `dict` (for `hospital`).
- `generate_pdf_from_json(clinical_data, *, hospital=None, record_meta=None)` accepts a plain `ClinicalNote` JSON dict directly and maps `encounterId`, `reviewStatus`, `timestamp`, `payloadHash`, `auditHash` (treating `"UNSEALED-OFFLINE"` as `None`, matching server ingestion), and `previousHash`.
- `received_at` formats timezone-aware datetimes and ISO strings as `YYYY-MM-DD HH:MM:SS UTC` and falls back to `"N/A"` when missing.

## Installation

```bash
pip install -r requirements.txt
```

(Only install `pydantic>=2.10.4` if you also want to validate JSON payloads using `clinical_note_schema.py`.)

## Usage

### From a raw JSON dict (app side)

```python
from pdf_generator import generate_pdf_from_json

pdf_bytes = generate_pdf_from_json(
    clinical_note_dict,
    hospital={
        "hospital_name": "Cortex Nova Hospital",
        "hospital_code": "CNH-001",
        "address": "100 Medical Center Dr",
        "contact_number": "+1-555-0100",
    },
    record_meta={
        "verification_status": "VERIFIED",  # VERIFIED | PARTIAL_CHAIN | UNVERIFIED | MISMATCH
        "record_status": "PENDING",
        "schema_version": "v2",
    },
)
```

### From `ClinicalRecordData` (or server ORM objects)

```python
from datetime import datetime, timezone
from pdf_generator import ClinicalRecordData, HospitalInfo, generate_clinical_record_pdf

record = ClinicalRecordData(
    encounter_id="LOC-1766379500-ABC1",
    clinical_data=clinical_note_dict,
    verification_status="VERIFIED",
    received_at=datetime.now(timezone.utc),
    record_status="PENDING",
    schema_version="v2",
    payload_hash=clinical_note_dict.get("payloadHash"),
    block_hash=clinical_note_dict.get("auditHash"),
    previous_hash=clinical_note_dict.get("previousHash"),
)
hospital = HospitalInfo(hospital_name="Cortex Nova Hospital", hospital_code="CNH-001")
pdf_bytes = generate_clinical_record_pdf(record, hospital)
```

### CLI

```bash
python pdf_generator.py sample_note.json output.pdf
python pdf_generator.py input.json output.pdf --hospital hospital.json --meta meta.json
```

## Rendered PDF Sections (Exact Server Format)

1. Hospital Header (`<b>{hospital_name}</b> — Clinical Handover Report` + optional code / address / contact)
2. Encounter & Audit Summary Table (Encounter ID, Verification, Received At (UTC), Record Status, Unit / Clinician, Schema Version)
3. Patient Information
4. Incident & Clinical Summary (Chief Complaint, Disposition, Incident ID, Location, Transport Priority, ETA)
5. Emergency Alerts & Safety Warnings (alerts + allergy-medication conflicts)
6. Vital Signs
7. Allergies (crimson `#7F1D1D` header)
8. Medications Administered (`entry` items with `resource == "MedicationAdministration"`)
9. Procedures (`entry` items with `resource == "Procedure"`)
10. Clinical Observations
11. Clinical Handover Summary (`SAMPLE` / `MIST`)
12. Medical History & Context
13. Original Clinical Transcript
14. Audit & Cryptographic Verification Reference (Payload Hash, Block Hash (v2), Previous Hash)

## Note on Verification Status

This converter only prints hash values and `verification_status`; it does not recompute SHA-256 v2 hashes. If your app verifies the hash chain before printing, pass the resulting status in `record_meta["verification_status"]` (otherwise it defaults to `"UNVERIFIED"`).
