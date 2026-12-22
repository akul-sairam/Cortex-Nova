from __future__ import annotations

import argparse
import json
from dataclasses import dataclass
from datetime import datetime, timezone
from io import BytesIO
from pathlib import Path
from typing import Any

from reportlab.lib import colors
from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import inch
from reportlab.platypus import Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle


@dataclass
class HospitalInfo:
    """Standalone replacement for the server's SQLAlchemy Hospital model."""

    hospital_name: str = "Cortex Nova Hospital"
    hospital_code: str | None = None
    address: str | None = None
    contact_number: str | None = None


@dataclass
class ClinicalRecordData:
    """Standalone replacement for the server's SQLAlchemy ClinicalRecord model."""

    encounter_id: str
    clinical_data: dict[str, Any]
    verification_status: Any = "UNVERIFIED"
    received_at: datetime | str | None = None
    record_status: str = "PENDING"
    schema_version: str = "v2"
    payload_hash: str | None = None
    block_hash: str | None = None
    previous_hash: str | None = None


def _safe_str(val: Any) -> str:
    if val is None:
        return ""
    return str(val).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def _format_received_at(value: datetime | str | None) -> str:
    if value is None:
        return "N/A"
    if isinstance(value, datetime):
        dt = value.astimezone(timezone.utc) if value.tzinfo is not None else value
        return dt.strftime("%Y-%m-%d %H:%M:%S UTC")
    if isinstance(value, str):
        raw = value.strip()
        if not raw:
            return "N/A"
        try:
            parsed = datetime.fromisoformat(raw.replace("Z", "+00:00"))
            dt = parsed.astimezone(timezone.utc) if parsed.tzinfo is not None else parsed
            return dt.strftime("%Y-%m-%d %H:%M:%S UTC")
        except ValueError:
            return raw
    return str(value)


def _format_verification_status(value: Any) -> str:
    if value is None:
        return "UNVERIFIED"
    if hasattr(value, "value"):
        return str(value.value)
    return str(value)


def _coerce_hospital(hospital: Any) -> HospitalInfo | None:
    if hospital is None:
        return None
    if isinstance(hospital, HospitalInfo):
        return hospital
    if isinstance(hospital, dict):
        return HospitalInfo(
            hospital_name=hospital.get("hospital_name") or "Cortex Nova Hospital",
            hospital_code=hospital.get("hospital_code"),
            address=hospital.get("address"),
            contact_number=hospital.get("contact_number"),
        )
    return HospitalInfo(
        hospital_name=getattr(hospital, "hospital_name", None) or "Cortex Nova Hospital",
        hospital_code=getattr(hospital, "hospital_code", None),
        address=getattr(hospital, "address", None),
        contact_number=getattr(hospital, "contact_number", None),
    )


def _section_heading(title: str, styles) -> Paragraph:
    return Paragraph(
        title,
        ParagraphStyle(
            "SectionHeading",
            parent=styles["Heading2"],
            fontSize=11,
            spaceBefore=10,
            spaceAfter=4,
            textColor=colors.HexColor("#0F3D5E"),
        ),
    )


def _styled_table(rows: list[list[Any]], col_widths: list[float], header_bg: str = "#0F3D5E") -> Table:
    table = Table(rows, colWidths=col_widths, repeatRows=1)
    table.setStyle(
        TableStyle(
            [
                ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor(header_bg)),
                ("TEXTCOLOR", (0, 0), (-1, 0), colors.white),
                ("FONTNAME", (0, 0), (-1, 0), "Helvetica-Bold"),
                ("FONTSIZE", (0, 0), (-1, -1), 8.5),
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("GRID", (0, 0), (-1, -1), 0.4, colors.HexColor("#CBD5E1")),
                ("ROWBACKGROUNDS", (0, 1), (-1, -1), [colors.white, colors.HexColor("#F8FAFC")]),
                ("TOPPADDING", (0, 0), (-1, -1), 4),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
                ("LEFTPADDING", (0, 0), (-1, -1), 6),
                ("RIGHTPADDING", (0, 0), (-1, -1), 6),
            ]
        )
    )
    return table


def generate_clinical_record_pdf(record: Any, hospital: Any = None) -> bytes:
    """Render a professional hospital clinical report PDF from stored JSON without mutating it.

    Accepts either a standalone ``ClinicalRecordData`` instance or any duck-typed object
    matching the server's ``ClinicalRecord`` model (and ``HospitalInfo``, ``dict``, or
    the server's ``Hospital`` model for ``hospital``).
    """
    buffer = BytesIO()
    encounter_id = getattr(record, "encounter_id", None) or "UNKNOWN"
    doc = SimpleDocTemplate(
        buffer,
        pagesize=letter,
        leftMargin=0.6 * inch,
        rightMargin=0.6 * inch,
        topMargin=0.6 * inch,
        bottomMargin=0.6 * inch,
        title=f"Clinical Record {encounter_id}",
    )

    styles = getSampleStyleSheet()
    body_style = ParagraphStyle("Body", parent=styles["Normal"], fontSize=9, leading=12)
    muted_style = ParagraphStyle(
        "Muted", parent=styles["Normal"], fontSize=8, leading=10, textColor=colors.HexColor("#475569")
    )
    alert_style = ParagraphStyle(
        "Alert", parent=styles["Normal"], fontSize=9, leading=12, textColor=colors.HexColor("#991B1B")
    )

    data = getattr(record, "clinical_data", None) or {}
    hosp = _coerce_hospital(hospital)
    story: list[Any] = []

    # Hospital Header
    hosp_name = hosp.hospital_name if hosp else "Cortex Nova Hospital"
    hosp_meta = " | ".join(
        part
        for part in [
            hosp.hospital_code if hosp else None,
            hosp.address if hosp else None,
            hosp.contact_number if hosp else None,
        ]
        if part
    )
    story.append(
        Paragraph(
            f"<b>{_safe_str(hosp_name)}</b> — Clinical Handover Report",
            ParagraphStyle("DocTitle", parent=styles["Title"], fontSize=15, textColor=colors.HexColor("#0F3D5E"), alignment=0),
        )
    )
    if hosp_meta:
        story.append(Paragraph(_safe_str(hosp_meta), muted_style))
    story.append(Spacer(1, 8))

    # Encounter & Audit Summary Table
    verification_status = _format_verification_status(getattr(record, "verification_status", None))
    received_at_str = _format_received_at(getattr(record, "received_at", None))
    record_status = getattr(record, "record_status", None) or "PENDING"
    schema_version = getattr(record, "schema_version", None) or "v2"
    enc_rows = [
        [Paragraph("<b>Field</b>", body_style), Paragraph("<b>Value</b>", body_style),
         Paragraph("<b>Field</b>", body_style), Paragraph("<b>Value</b>", body_style)],
        [
            "Encounter ID", _safe_str(encounter_id),
            "Verification", _safe_str(verification_status),
        ],
        [
            "Received At (UTC)", _safe_str(received_at_str),
            "Record Status", _safe_str(record_status),
        ],
        [
            "Unit / Clinician", f"{_safe_str(data.get('unit') or 'N/A')} / {_safe_str(data.get('clinician') or 'N/A')}",
            "Schema Version", _safe_str(schema_version),
        ],
    ]
    story.append(_styled_table(enc_rows, [1.2 * inch, 2.45 * inch, 1.2 * inch, 2.45 * inch]))
    story.append(Spacer(1, 6))

    # Patient Information (only if present)
    patient = data.get("patient")
    if isinstance(patient, dict) and any(v is not None and v != "" for v in patient.values()):
        story.append(_section_heading("Patient Information", styles))
        p_rows = [[Paragraph("<b>Attribute</b>", body_style), Paragraph("<b>Details</b>", body_style)]]
        field_map = [
            ("Name", patient.get("name")),
            ("Patient ID", patient.get("patient_id")),
            ("DOB", patient.get("dob")),
            ("Age", f"{patient.get('age')} {patient.get('age_unit') or ''}".strip() if patient.get("age") is not None else None),
            ("Sex", patient.get("sex")),
            ("Allergy Status", patient.get("allergy_status")),
            ("Pregnancy Status", patient.get("pregnancy_status")),
        ]
        for label, val in field_map:
            if val:
                p_rows.append([label, _safe_str(val)])
        if len(p_rows) > 1:
            story.append(_styled_table(p_rows, [2.0 * inch, 5.3 * inch]))

    # Chief Complaint / Incident / Disposition
    incident = data.get("incident") if isinstance(data.get("incident"), dict) else None
    if data.get("chiefComplaint") or data.get("disposition") or incident:
        story.append(_section_heading("Incident & Clinical Summary", styles))
        s_rows = [[Paragraph("<b>Item</b>", body_style), Paragraph("<b>Details</b>", body_style)]]
        if data.get("chiefComplaint"):
            s_rows.append(["Chief Complaint", Paragraph(_safe_str(data["chiefComplaint"]), body_style)])
        if data.get("disposition"):
            s_rows.append(["Disposition", Paragraph(_safe_str(data["disposition"]), body_style)])
        if incident:
            if incident.get("incident_id"):
                s_rows.append(["Incident ID", _safe_str(incident["incident_id"])])
            if incident.get("location"):
                s_rows.append(["Location", _safe_str(incident["location"])])
            if incident.get("transport_priority"):
                s_rows.append(["Transport Priority", _safe_str(incident["transport_priority"])])
            if incident.get("eta"):
                s_rows.append(["ETA", _safe_str(incident["eta"])])
        if len(s_rows) > 1:
            story.append(_styled_table(s_rows, [2.0 * inch, 5.3 * inch]))

    # Alerts & Allergy Conflicts
    alerts = [a for a in (data.get("alerts") or []) if a]
    conflicts = data.get("allergyMedicationConflicts") or []
    if alerts or conflicts:
        story.append(_section_heading("Emergency Alerts & Safety Warnings", styles))
        for a in alerts:
            story.append(Paragraph(f"• {_safe_str(a)}", alert_style))
        for c in conflicts:
            story.append(
                Paragraph(
                    f"• ALLERGY CONFLICT ({_safe_str(c.get('severity'))}): {_safe_str(c.get('medication'))} vs {_safe_str(c.get('allergen'))}",
                    alert_style,
                )
            )

    # Vitals
    vitals = data.get("vitals") or []
    if vitals:
        story.append(_section_heading("Vital Signs", styles))
        v_rows = [["Vital", "Value", "Unit", "Severity", "Time"]]
        for v in vitals:
            v_rows.append([
                _safe_str(v.get("label")),
                _safe_str(v.get("value")),
                _safe_str(v.get("unit")),
                _safe_str(v.get("severity") or ("ABNORMAL" if v.get("abnormal") else "NORMAL")),
                _safe_str(v.get("time") or "—"),
            ])
        story.append(_styled_table(v_rows, [1.8 * inch, 1.3 * inch, 1.1 * inch, 1.3 * inch, 1.8 * inch]))

    # Allergies
    allergies = data.get("allergiesStructured") or []
    if allergies:
        story.append(_section_heading("Allergies", styles))
        a_rows = [["Allergen", "Reaction", "Severity"]]
        for al in allergies:
            a_rows.append([
                _safe_str(al.get("allergen")),
                _safe_str(al.get("reaction") or "—"),
                _safe_str(al.get("severity")),
            ])
        story.append(_styled_table(a_rows, [2.4 * inch, 3.3 * inch, 1.6 * inch], header_bg="#7F1D1D"))

    # Medications & Procedures
    entries = data.get("entry") or []
    meds = [e for e in entries if e.get("resource") == "MedicationAdministration"]
    procs = [e for e in entries if e.get("resource") == "Procedure"]

    if meds:
        story.append(_section_heading("Medications Administered", styles))
        m_rows = [["Medication", "Dose / Route", "Status", "Effective Time"]]
        for m in meds:
            dosage = m.get("dosage") or {}
            dose_str = f"{dosage.get('value') if dosage.get('value') is not None else 'N/A'} {dosage.get('unit') or ''}".strip()
            route_str = dosage.get("route") or "UNSPECIFIED"
            m_rows.append([
                Paragraph(_safe_str(m.get("drug")), body_style),
                _safe_str(f"{dose_str} / {route_str}"),
                _safe_str(m.get("status") or "—"),
                _safe_str(m.get("effectiveTime") or "—"),
            ])
        story.append(_styled_table(m_rows, [2.3 * inch, 2.0 * inch, 1.4 * inch, 1.6 * inch]))

    if procs:
        story.append(_section_heading("Procedures", styles))
        pr_rows = [["Procedure", "Status", "Details", "Performed Time"]]
        for p in procs:
            pr_rows.append([
                Paragraph(_safe_str(p.get("name")), body_style),
                _safe_str(p.get("status") or "—"),
                Paragraph(_safe_str(p.get("details") or "—"), body_style),
                _safe_str(p.get("performedTime") or "—"),
            ])
        story.append(_styled_table(pr_rows, [2.2 * inch, 1.2 * inch, 2.3 * inch, 1.6 * inch]))

    # Clinical Observations
    observations = data.get("observations") or []
    if observations:
        story.append(_section_heading("Clinical Observations", styles))
        o_rows = [["Observation", "Status", "Time", "Source"]]
        for obs in observations:
            o_rows.append([
                Paragraph(_safe_str(obs.get("observation")), body_style),
                _safe_str(obs.get("status")),
                _safe_str(obs.get("time")),
                Paragraph(_safe_str(obs.get("sourceText") or "—"), body_style),
            ])
        story.append(_styled_table(o_rows, [2.2 * inch, 1.2 * inch, 1.3 * inch, 2.6 * inch]))

    # Handover Summary (SAMPLE / MIST)
    handover = data.get("handoverSummary")
    if isinstance(handover, dict):
        story.append(_section_heading("Clinical Handover Summary", styles))
        for section_key in ("SAMPLE", "MIST"):
            sec = handover.get(section_key)
            if isinstance(sec, dict):
                parts = []
                for k, v in sec.items():
                    if v:
                        val_str = ", ".join(str(x) for x in v) if isinstance(v, list) else str(v)
                        parts.append(f"<b>{_safe_str(k.replace('_', ' ').title())}:</b> {_safe_str(val_str)}")
                if parts:
                    story.append(Paragraph(f"<b>{section_key}:</b> " + " | ".join(parts), body_style))
                    story.append(Spacer(1, 3))

    # Medical History / Context
    history = data.get("historicalContext") or []
    if history:
        story.append(_section_heading("Medical History & Context", styles))
        for item in history:
            story.append(Paragraph(f"• {_safe_str(item)}", body_style))

    # Original Transcript
    if data.get("transcript"):
        story.append(_section_heading("Original Clinical Transcript", styles))
        story.append(Paragraph(_safe_str(data["transcript"]), body_style))

    # Audit Reference Footer
    payload_hash = getattr(record, "payload_hash", None)
    block_hash = getattr(record, "block_hash", None)
    previous_hash = getattr(record, "previous_hash", None)
    story.append(Spacer(1, 10))
    story.append(_section_heading("Audit & Cryptographic Verification Reference", styles))
    story.append(
        Paragraph(
            f"<b>Payload Hash:</b> {_safe_str(payload_hash or 'N/A')}<br/>"
            f"<b>Block Hash (v2):</b> {_safe_str(block_hash or 'N/A')}<br/>"
            f"<b>Previous Hash:</b> {_safe_str(previous_hash or 'N/A')}",
            muted_style,
        )
    )

    doc.build(story)
    return buffer.getvalue()


def generate_pdf_from_json(
    clinical_data: dict[str, Any],
    *,
    hospital: HospitalInfo | dict[str, Any] | None = None,
    record_meta: dict[str, Any] | None = None,
) -> bytes:
    """Build a ``ClinicalRecordData`` wrapper directly from a raw ClinicalNote JSON dict and render PDF bytes."""
    meta = record_meta or {}
    payload_hash = meta["payload_hash"] if "payload_hash" in meta else clinical_data.get("payloadHash")
    raw_block_hash = meta["block_hash"] if "block_hash" in meta else clinical_data.get("auditHash")
    block_hash = None if (not raw_block_hash or raw_block_hash == "UNSEALED-OFFLINE") else raw_block_hash
    previous_hash = meta["previous_hash"] if "previous_hash" in meta else clinical_data.get("previousHash")

    record = ClinicalRecordData(
        encounter_id=str(meta.get("encounter_id") or clinical_data.get("encounterId") or "UNKNOWN"),
        clinical_data=clinical_data,
        verification_status=meta.get("verification_status") or "UNVERIFIED",
        received_at=meta.get("received_at") if "received_at" in meta else clinical_data.get("timestamp"),
        record_status=str(meta.get("record_status") or clinical_data.get("reviewStatus") or "PENDING"),
        schema_version=str(meta.get("schema_version") or "v2"),
        payload_hash=payload_hash,
        block_hash=block_hash,
        previous_hash=previous_hash,
    )
    return generate_clinical_record_pdf(record, hospital=hospital)


def generate_pdf_file(
    json_path: str | Path,
    output_path: str | Path,
    *,
    hospital: HospitalInfo | dict[str, Any] | None = None,
    record_meta: dict[str, Any] | None = None,
) -> Path:
    """Read a ClinicalNote JSON file and write the formatted PDF to ``output_path``."""
    data = json.loads(Path(json_path).read_text(encoding="utf-8"))
    pdf_bytes = generate_pdf_from_json(data, hospital=hospital, record_meta=record_meta)
    out = Path(output_path)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(pdf_bytes)
    return out


def _main() -> None:
    parser = argparse.ArgumentParser(
        description="Convert a MediScribe / Cortex Nova ClinicalNote JSON file to the server-format PDF."
    )
    parser.add_argument("input_json", help="Path to the ClinicalNote JSON file.")
    parser.add_argument("output_pdf", help="Destination path for the generated PDF file.")
    parser.add_argument("--hospital", help="Optional path to a JSON file with hospital header fields.")
    parser.add_argument("--meta", help="Optional path to a JSON file with record metadata overrides.")
    args = parser.parse_args()

    hospital = json.loads(Path(args.hospital).read_text(encoding="utf-8")) if args.hospital else None
    record_meta = json.loads(Path(args.meta).read_text(encoding="utf-8")) if args.meta else None
    out = generate_pdf_file(args.input_json, args.output_pdf, hospital=hospital, record_meta=record_meta)
    print(f"Wrote PDF: {out}")


if __name__ == "__main__":
    _main()
