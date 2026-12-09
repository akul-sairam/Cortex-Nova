"""In-memory fpdf2 generation for clinical handover PDFs."""

import os
import re
import unicodedata
from datetime import datetime, timedelta, timezone
from typing import Any, Optional
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fpdf import FPDF
from fpdf.enums import Align, WrapMode
from fpdf.fonts import FontFace

from schemas import AuditBlock, ClinicalExtraction

PAGE_WIDTH = 215.9
PAGE_HEIGHT = 279.4
MARGIN = 13
CONTENT_WIDTH = PAGE_WIDTH - MARGIN * 2
NAVY = (15, 23, 42)
MUTED = (71, 85, 105)
PALE = (241, 245, 249)
BORDER = (203, 213, 225)
RED = (185, 28, 28)
AMBER = (146, 64, 14)
GREEN = (22, 101, 52)
ALERT_TINT = (254, 226, 226)
ABNORMAL_TINT = (255, 247, 237)

_CHAR_TRANSLATION = str.maketrans({
    "°": " deg ",
    "µ": "u",
    "μ": "u",
    "→": "->",
    "≤": "<=",
    "≥": ">=",
    "±": "+/-",
    "—": "-",
    "–": "-",
    "•": "|",
    "\u00a0": " ",
})


def _local_timezone():
    timezone_name = os.getenv("MEDICSCRIBE_TIMEZONE", "Asia/Kolkata")
    try:
        return ZoneInfo(timezone_name)
    except (ZoneInfoNotFoundError, ValueError):
        return timezone(timedelta(hours=5, minutes=30), name="IST")


def _format_local_time(ts_str: Optional[str], default_val: str = "Scene") -> str:
    if not ts_str:
        return default_val
    try:
        parsed = datetime.fromisoformat(ts_str.strip().replace("Z", "+00:00"))
    except (AttributeError, TypeError, ValueError):
        return str(ts_str)

    local_tz = _local_timezone()
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=local_tz)
    local_time = parsed.astimezone(local_tz)
    zone_label = local_time.tzname() or "Local"
    offset = local_time.strftime("%z")
    if offset:
        offset = f"{offset[:3]}:{offset[3:]}"
    return f"{local_time:%Y-%m-%d %H:%M:%S} {zone_label} {offset}".strip()


def _safe_text(value: Any) -> str:
    text = str(value).translate(_CHAR_TRANSLATION)
    text = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]", "", text)
    text = unicodedata.normalize("NFKC", text)
    return text.encode("latin-1", errors="replace").decode("latin-1")


def _display_status(status: str) -> str:
    if status == "VERIFIED":
        return "VERIFIED"
    if status == "TAMPER_DETECTED":
        return "TAMPER ALERT"
    return "PROVISIONAL"


class HandoverPDF(FPDF):
    def __init__(
        self,
        encounter_id: str,
        generated_at: str,
        verification_status: str,
        fhir_bundle_id: Optional[str],
    ):
        super().__init__(orientation="P", unit="mm", format="letter")
        self.encounter_id = _safe_text(encounter_id)
        self.generated_at = generated_at
        self.verification_status = verification_status
        self.fhir_bundle_id = _safe_text(fhir_bundle_id or "Not supplied")
        self.set_margins(MARGIN, 29, MARGIN)
        self.set_auto_page_break(auto=True, margin=20)
        self.set_compression(True)
        self.alias_nb_pages()

    def header(self):
        status = _display_status(self.verification_status)
        status_color = (
            GREEN if status == "VERIFIED"
            else RED if status == "TAMPER ALERT"
            else AMBER
        )
        self.set_xy(MARGIN, 7)
        self.set_font("Helvetica", "B", 9)
        self.set_text_color(*NAVY)
        badge_width = 34
        self.cell(
            CONTENT_WIDTH - badge_width - 4,
            6,
            "MedicScribe EMS | Clinical Handover",
            markdown=False,
        )
        self.set_font("Helvetica", "B", 6.5)
        self.set_text_color(255, 255, 255)
        self.set_fill_color(*status_color)
        self.cell(
            badge_width,
            6,
            status,
            align=Align.C,
            fill=True,
            markdown=False,
        )
        self.set_xy(MARGIN, 13)
        self.set_font("Helvetica", "", 7)
        self.set_text_color(*MUTED)
        self.cell(
            CONTENT_WIDTH,
            4,
            f"Encounter ID: {self.encounter_id}",
            markdown=False,
        )
        self.set_draw_color(*BORDER)
        self.line(MARGIN, 20, PAGE_WIDTH - MARGIN, 20)
        self.set_y(29)

    def footer(self):
        status = _display_status(self.verification_status)
        self.set_draw_color(*BORDER)
        self.line(MARGIN, PAGE_HEIGHT - 17, PAGE_WIDTH - MARGIN, PAGE_HEIGHT - 17)
        self.set_y(PAGE_HEIGHT - 14)
        self.set_font("Helvetica", "", 6.5)
        self.set_text_color(*MUTED)
        self.cell(
            CONTENT_WIDTH,
            4,
            (
                f"Page {self.page_no()}/{{nb}} | Generated {self.generated_at} | "
                f"FHIR Bundle ID: {self.fhir_bundle_id} | {status}"
            ),
            align=Align.C,
            markdown=False,
        )


def _section(pdf: HandoverPDF, title: str):
    pdf.ln(3)
    pdf.set_font("Helvetica", "B", 9)
    pdf.set_text_color(*NAVY)
    pdf.set_fill_color(*PALE)
    pdf.cell(CONTENT_WIDTH, 6, _safe_text(title), fill=True, markdown=False)
    pdf.ln(7)


def _table(
    pdf: HandoverPDF,
    headings: list[str],
    rows: list[list[str]],
    col_widths: list[float],
    abnormal_rows: Optional[set[int]] = None,
):
    with pdf.table(
        width=pdf.epw,
        col_widths=col_widths,
        headings_style=FontFace(
            family="Helvetica",
            emphasis="B",
            size_pt=7,
            color=(15, 23, 42),
            fill_color=(226, 232, 240),
        ),
        line_height=4,
        padding=(1.2, 1.4),
        borders_layout="ALL",
        repeat_headings=1,
        markdown=False,
        text_align=Align.L,
        wrapmode=WrapMode.WORD,
    ) as table:
        table.row(headings)
        for index, row in enumerate(rows):
            style = None
            if abnormal_rows and index in abnormal_rows:
                style = FontFace(fill_color=ABNORMAL_TINT)
            table.row(row, style=style)


def generate_handover_pdf(
    clinical_data: ClinicalExtraction,
    audit_block: Optional[AuditBlock] = None,
    encounter_id: str = "UNASSIGNED",
    call_sign: Optional[str] = "Medic 1",
    fhir_bundle_id: Optional[str] = None,
    transcript: Optional[str] = None,
    include_transcript: bool = True,
    verification_status: str = "PROVISIONAL_UNVERIFIED",
    verification_detail: str = "No ledger verification was performed.",
) -> bytes:
    """Build a compact clinical handover report entirely in memory using fpdf2."""
    generated_at = _format_local_time(
        datetime.now(timezone.utc).isoformat(timespec="seconds")
    )
    pdf = HandoverPDF(
        encounter_id,
        generated_at,
        verification_status,
        fhir_bundle_id,
    )
    pdf.add_page()

    if verification_status == "TAMPER_DETECTED":
        banner = "TAMPER ALERT: LEDGER INTEGRITY CHECK FAILED"
        banner_color = RED
        banner_detail = verification_detail
    elif verification_status != "VERIFIED":
        banner = "PROVISIONAL / UNVERIFIED EXPORT"
        banner_color = AMBER
        banner_detail = "Not verified against ledger. " + verification_detail
    else:
        banner = "VERIFIED LEDGER RECORD"
        banner_color = GREEN
        banner_detail = verification_detail

    pdf.set_font("Helvetica", "B", 9)
    pdf.set_text_color(255, 255, 255)
    pdf.set_fill_color(*banner_color)
    pdf.cell(CONTENT_WIDTH, 6, _safe_text(banner), fill=True, markdown=False)
    pdf.ln(6)
    pdf.set_font("Helvetica", "", 7)
    pdf.multi_cell(
        CONTENT_WIDTH,
        4,
        _safe_text(banner_detail),
        fill=True,
        markdown=False,
        wrapmode=WrapMode.WORD,
    )
    pdf.set_text_color(*NAVY)
    pdf.ln(2)

    patient = clinical_data.patient
    unit = call_sign or patient.call_sign_or_unit or "Medic Unit"
    metadata_rows = [
        ["Encounter ID", encounter_id],
        ["Responding Unit / Call Sign", unit],
        ["Age", patient.age if patient.age is not None else "Unspecified"],
        ["Gender", patient.gender or "Unspecified"],
        ["Chief Complaint", patient.chief_complaint or "Acute emergency on scene"],
        ["Transfer Status", patient.transfer_status or "FIELD TRANSFERRED"],
        ["FHIR Bundle ID", fhir_bundle_id or "Not supplied"],
    ]
    if getattr(clinical_data, "record_start_time", None):
        metadata_rows.append(["Record Start Time", clinical_data.record_start_time])

    _section(pdf, "INCIDENT & PATIENT METADATA")
    _table(
        pdf,
        ["Field", "Details"],
        [[_safe_text(key), _safe_text(value)] for key, value in metadata_rows],
        [0.34, 0.66],
    )

    if clinical_data.flags_or_allergies:
        pdf.ln(3)
        pdf.set_font("Helvetica", "B", 8)
        pdf.set_text_color(*RED)
        pdf.set_fill_color(*ALERT_TINT)
        pdf.multi_cell(
            CONTENT_WIDTH,
            4.5,
            _safe_text(
                "CRITICAL ALERTS / ALLERGIES: "
                + "; ".join(clinical_data.flags_or_allergies)
            ),
            border=1,
            fill=True,
            markdown=False,
            wrapmode=WrapMode.WORD,
        )
        pdf.set_text_color(*NAVY)

    _section(pdf, "PHYSIOLOGICAL VITALS")
    vital_headings = ["Time", "BP", "HR", "RR", "SpO2", "GCS", "Glucose"]
    vital_rows = []
    abnormal_vitals = set()
    for index, vital in enumerate(clinical_data.vitals):
        bp = (
            f"{vital.bp_systolic}/{vital.bp_diastolic}"
            if vital.bp_systolic is not None and vital.bp_diastolic is not None
            else "-"
        )
        if vital.bp_systolic is not None:
            bp += " [LOW]" if vital.bp_systolic < 90 else (
                " [HIGH]" if vital.bp_systolic >= 180 else ""
            )
        hr = str(vital.heart_rate) if vital.heart_rate is not None else "-"
        hr += " [LOW]" if vital.heart_rate is not None and vital.heart_rate < 50 else (
            " [HIGH]" if vital.heart_rate is not None and vital.heart_rate > 120 else ""
        )
        rr = str(vital.respiratory_rate) if vital.respiratory_rate is not None else "-"
        rr += " [LOW]" if vital.respiratory_rate is not None and vital.respiratory_rate < 10 else (
            " [HIGH]" if vital.respiratory_rate is not None and vital.respiratory_rate > 24 else ""
        )
        spo2 = f"{vital.spo2}%" if vital.spo2 is not None else "-"
        if vital.spo2 is not None and vital.spo2 < 90:
            spo2 += " [LOW]"
        gcs = f"{vital.gcs}/15" if vital.gcs is not None else "-"
        if vital.gcs is not None and vital.gcs <= 8:
            gcs += " [CRIT]"
        glucose = str(vital.blood_glucose) if vital.blood_glucose is not None else "-"
        if vital.blood_glucose is not None and vital.blood_glucose < 70:
            glucose += " [LOW]"
        elif vital.blood_glucose is not None and vital.blood_glucose > 250:
            glucose += " [HIGH]"
        if any(tag in (bp, hr, rr, spo2, gcs, glucose) for tag in ("[LOW]", "[HIGH]", "[CRIT]")):
            abnormal_vitals.add(index)
        vital_rows.append([
            _safe_text(_format_local_time(vital.timestamp, "Scene")),
            _safe_text(bp),
            _safe_text(hr),
            _safe_text(rr),
            _safe_text(spo2),
            _safe_text(gcs),
            _safe_text(glucose),
        ])
    if vital_rows:
        _table(
            pdf,
            vital_headings,
            vital_rows,
            [0.22, 0.15, 0.12, 0.12, 0.13, 0.11, 0.15],
            abnormal_vitals,
        )
    else:
        pdf.set_font("Helvetica", "", 8)
        pdf.multi_cell(CONTENT_WIDTH, 4.5, "No discrete vitals recorded.", markdown=False)

    _section(pdf, "MEDICATIONS & FLUIDS")
    medication_rows = []
    for medication in clinical_data.medications:
        dose = f"{medication.dose or ''} {medication.unit or ''}".strip() or "Standard"
        status_str = (getattr(medication, "status", None) or "ADMINISTERED").replace("_", " ")
        if getattr(medication, "reason", None):
            status_str = f"{status_str} ({medication.reason})"
        medication_rows.append([
            _safe_text(medication.name),
            _safe_text(dose),
            _safe_text(medication.route or "Unspecified"),
            _safe_text(status_str),
            _safe_text(medication.raw_term or "-"),
            _safe_text(
                medication.relative_time_phrase
                or _format_local_time(medication.timestamp, "On scene")
            ),
        ])
    if medication_rows:
        _table(
            pdf,
            ["Medication", "Dose", "Route", "Status", "Spoken Term", "Time"],
            medication_rows,
            [0.22, 0.13, 0.14, 0.17, 0.17, 0.17],
        )
    else:
        pdf.set_font("Helvetica", "", 8)
        pdf.multi_cell(CONTENT_WIDTH, 4.5, "No medications administered.", markdown=False)

    _section(pdf, "PROCEDURES & INTERVENTIONS")
    procedure_rows = []
    for procedure in clinical_data.procedures:
        result_str = (getattr(procedure, "status", None) or ("SUCCESSFUL" if procedure.success else "ATTEMPTED")).replace("_", " ")
        time_str = procedure.relative_time_phrase or _format_local_time(procedure.timestamp, "Scene")
        if getattr(procedure, "confirmation_time", None):
            time_str = f"{time_str} (Conf: {procedure.confirmation_time})"
        procedure_rows.append([
            _safe_text(procedure.name),
            _safe_text(procedure.site or "Unspecified"),
            _safe_text(result_str),
            _safe_text(procedure.details or procedure.raw_term or "-"),
            _safe_text(time_str),
        ])
    if procedure_rows:
        _table(
            pdf,
            ["Procedure", "Site / Size", "Result", "Details", "Time"],
            procedure_rows,
            [0.22, 0.17, 0.14, 0.27, 0.20],
        )
    else:
        pdf.set_font("Helvetica", "", 8)
        pdf.multi_cell(CONTENT_WIDTH, 4.5, "No procedures recorded.", markdown=False)

    if getattr(clinical_data, "observations", None):
        _section(pdf, "CLINICAL OBSERVATIONS & SYMPTOMS")
        obs_rows = [
            [
                _safe_text(obs.observation),
                _safe_text(obs.status),
                _safe_text(obs.event_time or "Scene"),
            ]
            for obs in clinical_data.observations
        ]
        _table(pdf, ["Observation", "Polarity", "Time"], obs_rows, [0.54, 0.22, 0.24])

    _section(pdf, "OBJECTIVE CLINICAL NARRATIVE")
    pdf.set_font("Helvetica", "", 8)
    pdf.set_fill_color(*PALE)
    pdf.multi_cell(
        CONTENT_WIDTH,
        4.5,
        _safe_text(clinical_data.narrative_summary or "No narrative dictated."),
        border=1,
        fill=True,
        markdown=False,
        wrapmode=WrapMode.WORD,
    )

    if include_transcript and transcript:
        _section(pdf, "SOURCE TRANSCRIPT / FIELD NOTE APPENDIX")
        pdf.set_font("Courier", "", 7)
        pdf.multi_cell(
            CONTENT_WIDTH,
            3.8,
            _safe_text(transcript),
            border=1,
            markdown=False,
            wrapmode=WrapMode.WORD,
        )

    _section(pdf, "CRYPTOGRAPHIC AUDIT SEAL")
    pdf.set_font("Helvetica", "B", 8)
    if verification_status == "VERIFIED":
        seal_status = "VERIFIED"
    elif verification_status == "TAMPER_DETECTED":
        seal_status = "TAMPER ALERT"
    else:
        seal_status = "PROVISIONAL / UNVERIFIED EXPORT (Not verified against ledger)"
    pdf.cell(CONTENT_WIDTH, 5, f"Verification Status: {seal_status}", markdown=False)
    pdf.ln(5)
    pdf.set_font("Courier", "", 6.5)
    verified = verification_status == "VERIFIED" and audit_block is not None
    unverified_value = "UNVERIFIED - NOT PRESENTED AS A VALID SEAL"
    seal_values = [
        ("Block Index", str(audit_block.index) if audit_block else "Not verified"),
        ("Block Hash", audit_block.block_hash if verified else unverified_value),
        ("Payload Hash", audit_block.payload_hash if verified else unverified_value),
        ("Previous Hash", audit_block.prev_hash if verified else unverified_value),
        ("Ledger Timestamp", audit_block.timestamp if verified else "Unverified"),
    ]
    for label, value in seal_values:
        pdf.set_font("Helvetica", "B", 7)
        pdf.cell(28, 4, _safe_text(label) + ":", markdown=False)
        pdf.set_font("Courier", "", 6.5)
        pdf.multi_cell(
            CONTENT_WIDTH - 28,
            3.5,
            _safe_text(value),
            markdown=False,
            wrapmode=WrapMode.CHAR,
        )
    pdf.set_font("Helvetica", "", 7)
    pdf.multi_cell(
        CONTENT_WIDTH,
        4,
        _safe_text(verification_detail),
        markdown=False,
        wrapmode=WrapMode.WORD,
    )

    return bytes(pdf.output())
