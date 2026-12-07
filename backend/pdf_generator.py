"""In-memory ReportLab generation for clinical handover PDFs."""

import io
import os
import re
from datetime import datetime, timezone, timedelta
from typing import Any, Optional
from xml.sax.saxutils import escape
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from reportlab.lib import colors
from reportlab.lib.pagesizes import letter
from reportlab.lib.styles import getSampleStyleSheet, ParagraphStyle
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.pdfgen.canvas import Canvas
from reportlab.platypus import (
    SimpleDocTemplate,
    Paragraph,
    Spacer,
    Table,
    TableStyle,
    KeepTogether,
    HRFlowable,
)

from schemas import ClinicalExtraction, AuditBlock

_UNICODE_FONT_AVAILABLE = False


def _local_timezone():
    timezone_name = os.getenv("MEDICSCRIBE_TIMEZONE", "Asia/Kolkata")
    try:
        return ZoneInfo(timezone_name)
    except ZoneInfoNotFoundError:
        return timezone(timedelta(hours=5, minutes=30), name="IST")


def _format_local_time(ts_str: Optional[str], default_val: str = "Scene") -> str:
    if not ts_str:
        return default_val
    try:
        parsed = datetime.fromisoformat(ts_str.strip().replace("Z", "+00:00"))
    except ValueError:
        return ts_str

    local_tz = _local_timezone()
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=local_tz)
    local_time = parsed.astimezone(local_tz)
    zone_label = local_time.tzname() or "Local"
    offset = local_time.strftime("%z")
    if offset:
        offset = f"{offset[:3]}:{offset[3:]}"
    return f"{local_time:%H:%M:%S} {zone_label} {offset}".strip()


def _font_names() -> tuple[str, str]:
    global _UNICODE_FONT_AVAILABLE
    candidates = (
        ("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
         "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"),
        ("/usr/share/fonts/truetype/liberation2/LiberationSans-Regular.ttf",
         "/usr/share/fonts/truetype/liberation2/LiberationSans-Bold.ttf"),
    )
    for regular_path, bold_path in candidates:
        if os.path.isfile(regular_path) and os.path.isfile(bold_path):
            if "MedicscribeSans" not in pdfmetrics.getRegisteredFontNames():
                pdfmetrics.registerFont(TTFont("MedicscribeSans", regular_path))
                pdfmetrics.registerFont(TTFont("MedicscribeSans-Bold", bold_path))
            _UNICODE_FONT_AVAILABLE = True
            return "MedicscribeSans", "MedicscribeSans-Bold"
    _UNICODE_FONT_AVAILABLE = False
    return "Helvetica", "Helvetica-Bold"


def _safe_text(value: Any) -> str:
    text = str(value)
    text = re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", text)
    if not _UNICODE_FONT_AVAILABLE:
        text = text.translate(str.maketrans({
            "°": " deg ", "µ": "u", "→": "->", "≤": "<=",
            "≥": ">=", "±": "+/-", "—": "-", "–": "-",
        }))
    return escape(text)


def _plain_text(value: Any) -> str:
    return re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", str(value))


class _PageCountCanvas(Canvas):
    def __init__(self, *args, encounter_id: str, generated_at: str,
                 verification_status: str, verification_detail: str,
                 regular_font: str, bold_font: str, **kwargs):
        super().__init__(*args, **kwargs)
        self._page_states = []
        self.encounter_id = encounter_id
        self.generated_at = generated_at
        self.verification_status = verification_status
        self.verification_detail = verification_detail
        self.regular_font = regular_font
        self.bold_font = bold_font

    def showPage(self):
        self._page_states.append(dict(self.__dict__))
        self._startPage()

    def save(self):
        total_pages = len(self._page_states)
        for state in self._page_states:
            self.__dict__.update(state)
            self._draw_running_matter(total_pages)
            super().showPage()
        super().save()

    def _draw_running_matter(self, total_pages: int):
        width, height = letter
        verified = self.verification_status == "VERIFIED"
        status_color = colors.HexColor("#166534") if verified else colors.HexColor("#b91c1c")
        self.saveState()
        self.setFont(self.bold_font, 7)
        self.setFillColor(colors.HexColor("#0f172a"))
        self.drawString(36, height - 23, f"ENCOUNTER: {_plain_text(self.encounter_id)}")
        self.setFont(self.regular_font, 7)
        self.drawRightString(width - 36, height - 23, f"Generated: {self.generated_at}")
        self.setStrokeColor(colors.HexColor("#cbd5e1"))
        self.line(36, height - 30, width - 36, height - 30)
        self.line(36, 39, width - 36, 39)
        self.setFont(self.bold_font, 7)
        self.setFillColor(status_color)
        self.drawString(36, 26, f"LEDGER STATUS: {self.verification_status}")
        self.setFont(self.regular_font, 7)
        self.setFillColor(colors.HexColor("#475569"))
        self.drawRightString(width - 36, 26, f"Page {self._pageNumber} of {total_pages}")
        self.restoreState()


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
    """Build a clinical handover report, clearly labelling its ledger status."""
    buffer = io.BytesIO()
    regular_font, bold_font = _font_names()
    generated_at = datetime.now(timezone.utc).isoformat(timespec="seconds")
    doc = SimpleDocTemplate(
        buffer,
        pagesize=letter,
        leftMargin=36,
        rightMargin=36,
        topMargin=48,
        bottomMargin=48,
    )

    styles = getSampleStyleSheet()
    navy = colors.HexColor("#0f172a")
    blue = colors.HexColor("#0284c7")
    muted = colors.HexColor("#64748b")
    border = colors.HexColor("#cbd5e1")
    red = colors.HexColor("#b91c1c")
    regular = regular_font
    bold = bold_font
    title_style = ParagraphStyle(
        "HandoverTitle", parent=styles["Normal"], fontName=bold,
        fontSize=17, leading=21, textColor=navy,
    )
    subtitle_style = ParagraphStyle(
        "HandoverSubtitle", parent=styles["Normal"], fontName=bold,
        fontSize=9, leading=12, textColor=blue,
    )
    body_style = ParagraphStyle(
        "HandoverBody", parent=styles["Normal"], fontName=regular,
        fontSize=8.5, leading=11, textColor=navy,
        wordWrap="CJK", splitLongWords=1,
    )
    cell_style = ParagraphStyle(
        "HandoverCell", parent=body_style, fontSize=7.5, leading=9.5,
    )
    cell_bold = ParagraphStyle(
        "HandoverCellBold", parent=cell_style, fontName=bold,
    )
    hash_style = ParagraphStyle(
        "HandoverHash", parent=cell_style, fontName="Courier",
        fontSize=6.5, leading=8, wordWrap="CJK", splitLongWords=1,
    )
    heading_style = ParagraphStyle(
        "HandoverHeading", parent=styles["Normal"], fontName=bold,
        fontSize=10.5, leading=13, textColor=navy, spaceAfter=4,
    )
    meta_style = ParagraphStyle(
        "HandoverMeta", parent=styles["Normal"], fontName=regular,
        fontSize=7.5, leading=9.5, textColor=muted,
        wordWrap="CJK", splitLongWords=1,
    )

    def para(value: Any, style=cell_style) -> Paragraph:
        return Paragraph(_safe_text(value), style)

    def markup_para(value: Any, style=body_style) -> Paragraph:
        return Paragraph(value, style)

    def append_section(title: str, content):
        heading = Paragraph(_safe_text(title), heading_style)
        if isinstance(content, Table):
            story.append(KeepTogether([heading, content]))
        else:
            heading.keepWithNext = 1
            story.extend([heading, content])
        story.append(Spacer(1, 8))

    story = [
        Table(
            [[
                Paragraph("EMERGENCY MEDICAL SERVICES", subtitle_style),
                Paragraph("CLINICAL HANDOVER SUMMARY", title_style),
            ]],
            colWidths=[200, 340],
            style=TableStyle([
                ("VALIGN", (0, 0), (-1, -1), "TOP"),
                ("ALIGN", (1, 0), (1, 0), "RIGHT"),
            ]),
        ),
        Spacer(1, 4),
        HRFlowable(width="100%", thickness=1.5, color=blue, spaceAfter=8),
    ]

    patient = clinical_data.patient
    unit = call_sign or patient.call_sign_or_unit or "Medic Unit"
    demographics = Table([
        [
            markup_para(f"<b>Age:</b> {_safe_text(patient.age if patient.age is not None else 'Unspecified')}", body_style),
            markup_para(f"<b>Gender:</b> {_safe_text(patient.gender or 'Unspecified')}", body_style),
            markup_para(f"<b>Call Sign:</b> {_safe_text(unit)}", body_style),
            markup_para("<b>Status:</b> FIELD TRANSFERRED", body_style),
        ],
        [
            markup_para(
                f"<b>Encounter:</b> {_safe_text(encounter_id)}"
                f" &nbsp;&nbsp; <b>Chief Complaint / Impression:</b> "
                f"{_safe_text(patient.chief_complaint or 'Acute emergency on scene')}",
                body_style,
            ),
            "", "", "",
        ],
    ], colWidths=[120, 120, 150, 150])
    demographics.setStyle(TableStyle([
        ("SPAN", (0, 1), (-1, 1)),
        ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#f8fafc")),
        ("BOX", (0, 0), (-1, -1), 0.75, border),
        ("INNERGRID", (0, 0), (-1, -1), 0.4, border),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("TOPPADDING", (0, 0), (-1, -1), 5),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 5),
        ("LEFTPADDING", (0, 0), (-1, -1), 7),
        ("RIGHTPADDING", (0, 0), (-1, -1), 7),
    ]))
    story.extend([demographics, Spacer(1, 7)])

    if clinical_data.flags_or_allergies:
        alerts = markup_para(
            "<b>CRITICAL ALERTS &amp; ALLERGIES:</b> "
            + "; ".join(_safe_text(alert) for alert in clinical_data.flags_or_allergies),
            body_style,
        )
        alert_table = Table([[alerts]], colWidths=[540], style=TableStyle([
            ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#fef2f2")),
            ("BOX", (0, 0), (-1, -1), 1.5, red),
            ("TOPPADDING", (0, 0), (-1, -1), 7),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 7),
            ("LEFTPADDING", (0, 0), (-1, -1), 8),
            ("RIGHTPADDING", (0, 0), (-1, -1), 8),
        ]))
        story.extend([alert_table, Spacer(1, 8)])

    if verification_status != "VERIFIED":
        warning_title = (
            "TAMPER ALERT: LEDGER INTEGRITY CHECK FAILED"
            if verification_status == "TAMPER_DETECTED"
            else "PROVISIONAL / UNVERIFIED EXPORT"
        )
        warning_color = red if verification_status == "TAMPER_DETECTED" else colors.HexColor("#92400e")
        warning = Table(
            [[markup_para(
                f"<b>{_safe_text(warning_title)}</b><br/>"
                + _safe_text(verification_detail),
                ParagraphStyle(
                    "TamperWarning", parent=body_style, fontName=bold,
                    textColor=colors.white, fontSize=9, leading=12,
                ),
            )]],
            colWidths=[540],
            style=TableStyle([
                ("BACKGROUND", (0, 0), (-1, -1), warning_color),
                ("BOX", (0, 0), (-1, -1), 1.5, warning_color),
                ("TOPPADDING", (0, 0), (-1, -1), 8),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 8),
                ("LEFTPADDING", (0, 0), (-1, -1), 9),
                ("RIGHTPADDING", (0, 0), (-1, -1), 9),
            ]),
        )
        story.extend([warning, Spacer(1, 8)])

    if clinical_data.vitals:
        headers = ["Timestamp", "BP (mmHg)", "HR (bpm)", "RR (/min)", "SpO2", "GCS", "BGL (mg/dL)"]
        rows = [[para(value, cell_bold) for value in headers]]
        for vital in clinical_data.vitals:
            bp = f"{vital.bp_systolic}/{vital.bp_diastolic}" if (
                vital.bp_systolic is not None and vital.bp_diastolic is not None
            ) else "—"
            if vital.bp_systolic is not None:
                bp += " [LOW]" if vital.bp_systolic < 90 else (" [HIGH]" if vital.bp_systolic >= 180 else "")
            hr = f"{vital.heart_rate if vital.heart_rate is not None else '—'}"
            hr += " [LOW]" if vital.heart_rate is not None and vital.heart_rate < 50 else (
                " [HIGH]" if vital.heart_rate is not None and vital.heart_rate > 120 else ""
            )
            rr = f"{vital.respiratory_rate if vital.respiratory_rate is not None else '—'}"
            rr += " [LOW]" if vital.respiratory_rate is not None and vital.respiratory_rate < 10 else (
                " [HIGH]" if vital.respiratory_rate is not None and vital.respiratory_rate > 24 else ""
            )
            spo2 = f"{vital.spo2}%" if vital.spo2 is not None else "—"
            if vital.spo2 is not None and vital.spo2 < 90:
                spo2 += " [LOW]"
            gcs = f"{vital.gcs}/15" if vital.gcs is not None else "—"
            if vital.gcs is not None and vital.gcs <= 8:
                gcs += " [CRIT]"
            glucose = str(vital.blood_glucose) if vital.blood_glucose is not None else "—"
            if vital.blood_glucose is not None and vital.blood_glucose < 70:
                glucose += " [LOW]"
            elif vital.blood_glucose is not None and vital.blood_glucose > 250:
                glucose += " [HIGH]"
            rows.append([
                para(_format_local_time(vital.timestamp, "Scene")),
                para(bp), para(hr), para(rr), para(spo2), para(gcs), para(glucose),
            ])
        table = Table(rows, colWidths=[100, 75, 58, 58, 70, 65, 114], repeatRows=1)
        table.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#e2e8f0")),
            ("BOX", (0, 0), (-1, -1), 0.75, border),
            ("INNERGRID", (0, 0), (-1, -1), 0.4, border),
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ("TOPPADDING", (0, 0), (-1, -1), 4),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ]))
        append_section("PHYSIOLOGICAL VITAL SIGNS", table)
    else:
        append_section("PHYSIOLOGICAL VITAL SIGNS", para("No discrete vitals recorded in verbal notes.", meta_style))

    if clinical_data.medications:
        rows = [[para(v, cell_bold) for v in (
            "Clinical Medication", "Dose & Unit", "Route", "Spoken Phrasing", "Admin Time"
        )]]
        for medication in clinical_data.medications:
            dose = f"{medication.dose or ''} {medication.unit or ''}".strip() or "Standard"
            rows.append([
                markup_para(f"<b>{_safe_text(medication.name)}</b>", cell_style),
                para(dose), para(medication.route or "IV Push"),
                para(f"'{medication.raw_term}'" if medication.raw_term else "—"),
                para(medication.relative_time_phrase or _format_local_time(medication.timestamp, "On scene")),
            ])
        table = Table(rows, colWidths=[135, 85, 75, 125, 120], repeatRows=1)
        table.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#e2e8f0")),
            ("BOX", (0, 0), (-1, -1), 0.75, border),
            ("INNERGRID", (0, 0), (-1, -1), 0.4, border),
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ("TOPPADDING", (0, 0), (-1, -1), 4),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ]))
        append_section("MEDICATIONS & FLUIDS ADMINISTERED", table)
    else:
        append_section("MEDICATIONS & FLUIDS ADMINISTERED", para("No medications administered during this recording.", meta_style))

    if clinical_data.procedures:
        rows = [[para(v, cell_bold) for v in (
            "Procedure Performed", "Anatomical Site / Size", "Result", "Technical Details", "Time"
        )]]
        for procedure in clinical_data.procedures:
            rows.append([
                markup_para(f"<b>{_safe_text(procedure.name)}</b>", cell_style),
                para(procedure.site or "Unspecified site"),
                para("SUCCESSFUL" if procedure.success else "ATTEMPTED", cell_bold),
                para(procedure.details or procedure.raw_term or "—"),
                para(procedure.relative_time_phrase or _format_local_time(procedure.timestamp, "Scene")),
            ])
        table = Table(rows, colWidths=[125, 105, 75, 135, 100], repeatRows=1)
        table.setStyle(TableStyle([
            ("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#e2e8f0")),
            ("BOX", (0, 0), (-1, -1), 0.75, border),
            ("INNERGRID", (0, 0), (-1, -1), 0.4, border),
            ("VALIGN", (0, 0), (-1, -1), "TOP"),
            ("TOPPADDING", (0, 0), (-1, -1), 4),
            ("BOTTOMPADDING", (0, 0), (-1, -1), 4),
        ]))
        append_section("INTERVENTIONS & PROCEDURES", table)
    else:
        append_section("INTERVENTIONS & PROCEDURES", para("No invasive procedures recorded.", meta_style))

    narrative_style = ParagraphStyle(
        "HandoverNarrative", parent=body_style,
        backColor=colors.HexColor("#f8fafc"),
        borderColor=border, borderWidth=0.5, borderPadding=7,
    )
    append_section(
        "OBJECTIVE CLINICAL NARRATIVE",
        para(clinical_data.narrative_summary or "No narrative dictated.", narrative_style),
    )

    seal_status = (
        "VERIFIED & SEALED" if verification_status == "VERIFIED"
        else "PROVISIONAL / UNVERIFIED EXPORT (Not matched against verified ledger)"
    )
    hash_content = (
        f"<b>BLOCK SEAL HASH:</b><br/>{_safe_text(audit_block.block_hash)}<br/>"
        f"<b>PAYLOAD HASH:</b><br/>{_safe_text(audit_block.payload_hash)}<br/>"
        f"<b>PREVIOUS BLOCK HASH:</b><br/>{_safe_text(audit_block.prev_hash)}<br/>"
        if verification_status == "VERIFIED" and audit_block else
        "<b>HASHES:</b> Not presented as verified."
    )
    seal_meta = (
        f"<b>Ledger block:</b> #{audit_block.index}<br/>" if audit_block else ""
    ) + (
        f"<b>FHIR Bundle ID:</b> {_safe_text(fhir_bundle_id)}<br/>" if fhir_bundle_id else ""
    ) + (
        f"<b>Timestamp:</b> {_safe_text(audit_block.timestamp)}<br/>" if audit_block else ""
    ) + f"<b>Status:</b> {_safe_text(seal_status)}<br/><br/>{_safe_text(verification_detail)}"
    seal = Table([
        [markup_para("<b>CRYPTOGRAPHIC AUDIT SEAL</b>", cell_bold),
         markup_para(f"<b>{_safe_text(verification_status)}</b>", cell_bold)],
        [markup_para(hash_content, hash_style), markup_para(seal_meta, cell_style)],
    ], colWidths=[360, 180], style=TableStyle([
        ("BACKGROUND", (0, 0), (-1, -1), colors.HexColor("#f1f5f9")),
        ("BOX", (0, 0), (-1, -1), 1, colors.HexColor("#475569")),
        ("LINEBELOW", (0, 0), (-1, 0), 0.5, border),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("TOPPADDING", (0, 0), (-1, -1), 6),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
        ("LEFTPADDING", (0, 0), (-1, -1), 8),
        ("RIGHTPADDING", (0, 0), (-1, -1), 8),
    ]))
    story.extend([KeepTogether([Paragraph("AUDIT & PROVENANCE", heading_style), seal])])

    if include_transcript and transcript:
        transcript_heading = Paragraph(
            "SOURCE DICTATION / FIELD NOTE TRANSCRIPT", heading_style
        )
        transcript_heading.keepWithNext = 1
        story.extend([Spacer(1, 12), transcript_heading, para(transcript, narrative_style)])

    def canvas_factory(*args, **kwargs):
        return _PageCountCanvas(
            *args,
            encounter_id=encounter_id,
            generated_at=generated_at,
            verification_status=verification_status,
            verification_detail=verification_detail,
            regular_font=regular_font,
            bold_font=bold_font,
            **kwargs,
        )

    doc.build(story, canvasmaker=canvas_factory)
    return buffer.getvalue()
