"""Canonical adapters from Field-to-Record-main output -> React Native ClinicalNote + json_to_pdf."""

from __future__ import annotations

from typing import Any

WARNING_LABELS = {
    "MISSING_DOSE": "Medication dose missing or unconfirmed",
    "MISSING_ROUTE": "Medication route not specified",
    "MISSING_EVENT_TIME": "Event time not specified in dictation",
    "AMBIGUOUS_EVENT_TIME": "Multiple conflicting times detected",
    "AMBIGUOUS_EVENT_REFERENCE": "Ambiguous confirmation reference",
    "ADMINISTRATION_STATUS_UNCERTAIN": "Medication administration status uncertain",
    "MISSING_OXYGEN_FLOW_RATE": "Oxygen flow rate missing or unconfirmed",
    "MISSING_RECORD_START_TIME": "Record start time missing",
    "AMBIGUOUS_RECORD_START_TIME": "Multiple record start times detected",
    "ASR_FUZZY_MATCH": "Medication recovered from possible speech typo — verify spelling",
    "ASR_TERM_NORMALIZED": "Spoken medication variant normalized — verify spelling",
    "DOSE_OUT_OF_RANGE": "Dose exceeds typical single-dose EMS limit — verify decimal/unit",
    "UNUSUAL_ROUTE": "Unusual administration route for this medication — verify",
    "STRENGTH_MISMATCH": "Spoken brand strength does not match common formulation — verify",
    "VERIFY_COMBINATION_DOSE": "Expanded from combination brand — confirm exact formulation strength",
}


def _dedupe(items: list[str]) -> list[str]:
    seen: set[str] = set()
    result: list[str] = []
    for item in items:
        if item and item not in seen:
            seen.add(item)
            result.append(item)
    return result


def build_clinical_note_entries(raw: dict[str, Any]) -> tuple[list[dict[str, Any]], list[dict[str, Any]], list[str]]:
    """Convert raw Field-to-Record-main events and observations to Android ClinicalNote entries."""
    entries: list[dict[str, Any]] = []
    warnings: list[str] = []

    rec_meta = raw.get("record_metadata") or {}
    warnings.extend(list(rec_meta.get("warnings") or []))

    for ev in raw.get("events", []):
        ev_warnings = list(ev.get("warnings") or [])
        warnings.extend(ev_warnings)
        if ev.get("event_type") == "medication_administration":
            dose_obj = ev.get("dose") or {}
            route_obj = ev.get("route") or {}
            med_obj = ev.get("medication") or {}
            med_entry: dict[str, Any] = {
                "resource": "MedicationAdministration",
                "drug": med_obj.get("name") or "Unknown Medication",
                "dosage": {
                    "value": dose_obj.get("value"),
                    "unit": dose_obj.get("unit") or "",
                    "route": (route_obj.get("value") or "unspecified").upper(),
                },
                "status": ev.get("status") or "UNKNOWN",
                "reason": ev.get("reason"),
                "effectiveTime": ev.get("event_time") or "Unspecified",
                "reviewStatus": ev.get("review_status") or "PENDING",
                "warnings": ev_warnings,
            }
            if med_obj.get("brand_name"):
                med_entry["brandName"] = med_obj["brand_name"]
            if med_obj.get("spoken_phrase"):
                med_entry["spokenPhrase"] = med_obj["spoken_phrase"]
            if med_obj.get("normalization_type"):
                med_entry["normalizationType"] = med_obj["normalization_type"]
            entries.append(med_entry)
        elif ev.get("event_type") == "procedure":
            procedure = ev.get("procedure") or {}
            flow_rate = procedure.get("flow_rate") or {}
            detail_parts: list[str] = []
            if flow_rate.get("value") is not None and flow_rate.get("unit"):
                detail_parts.append(f"Flow rate: {flow_rate['value']} {flow_rate['unit']}")
            raw_details = procedure.get("details")
            if isinstance(raw_details, dict):
                if raw_details.get("gauge"):
                    detail_parts.append(str(raw_details["gauge"]))
                if raw_details.get("site"):
                    detail_parts.append(str(raw_details["site"]))
                if raw_details.get("attempts") is not None:
                    cnt = int(raw_details["attempts"])
                    detail_parts.append(f"{cnt} attempt{'s' if cnt != 1 else ''}")
                if raw_details.get("shock_energy_j") is not None:
                    detail_parts.append(f"{raw_details['shock_energy_j']} J")
                if raw_details.get("tube_size_mm") is not None:
                    detail_parts.append(f"ETT {raw_details['tube_size_mm']} mm")
                if raw_details.get("tube_depth_cm") is not None:
                    detail_parts.append(f"Depth {raw_details['tube_depth_cm']} cm")
                if raw_details.get("bolus_ml") is not None:
                    detail_parts.append(f"{raw_details['bolus_ml']} mL bolus")
                if raw_details.get("rosc") is True:
                    detail_parts.append("ROSC")
                elif raw_details.get("rosc") is False:
                    detail_parts.append("No ROSC")
                if raw_details.get("tourniquet_time"):
                    detail_parts.append(f"TQ time: {raw_details['tourniquet_time']}")
            entries.append(
                {
                    "resource": "Procedure",
                    "name": procedure.get("name") or "Procedure",
                    "status": ev.get("status") or "NEEDS_REVIEW",
                    "performedTime": ev.get("event_time") or "Unspecified",
                    "confirmationTime": ev.get("confirmation_time"),
                    "details": " · ".join(detail_parts) if detail_parts else None,
                    "reviewStatus": ev.get("review_status") or "PENDING",
                    "warnings": ev_warnings,
                }
            )

    observations: list[dict[str, Any]] = []
    for obs in raw.get("observations", []):
        obs_warnings = list(obs.get("warnings") or [])
        warnings.extend(obs_warnings)
        observations.append(
            {
                "observation": obs.get("observation") or "Observation",
                "status": obs.get("status") or "PRESENT",
                "time": obs.get("event_time") or "Unspecified",
                "sourceText": obs.get("source_text") or "",
                "reviewStatus": obs.get("review_status") or "PENDING",
                "warnings": obs_warnings,
            }
        )

    return entries, observations, _dedupe(warnings)


def summarize_entries(entries: list[dict[str, Any]], observations: list[dict[str, Any]]) -> str:
    """Create a concise one-line summary for history cards."""
    parts: list[str] = []
    for entry in entries:
        if entry["resource"] == "MedicationAdministration":
            dosage = entry.get("dosage") or {}
            val = dosage.get("value")
            unit = dosage.get("unit") or ""
            route = dosage.get("route") or ""
            dose_text = f"{val} {unit}".strip() if val is not None else ""
            route_text = str(route) if route and route != "UNSPECIFIED" else ""
            parts.append(" ".join(p for p in (str(entry["drug"]), dose_text, route_text) if p))
        else:
            parts.append(entry["name"])

    if not parts and observations:
        parts.extend(f"{obs['observation']} ({obs['status']})" for obs in observations[:2])

    return " + ".join(parts) if parts else "Clinical dictation note"


def _format_patient_age_sex(patient: dict[str, Any]) -> str:
    parts: list[str] = []
    age = patient.get("age")
    if age is not None:
        unit = patient.get("age_unit") or "years"
        parts.append(f"{age} {unit}")
    sex = patient.get("sex")
    if sex:
        parts.append(str(sex).capitalize())
    return " / ".join(parts)


def build_pdf_document(
    raw: dict[str, Any],
    encounter_id: str,
    timestamp: str,
    unit: str,
    clinician: str,
    audit_hash: str,
    payload_hash: str,
    previous_hash: str,
    verification_valid: bool | None = True,
    review_status: str = "PENDING",
) -> dict[str, Any]:
    """Map Field-to-Record-main output + audit seal to json_to_pdf JsonToPdfMapper JSON."""
    entries, observations, warnings = build_clinical_note_entries(raw)
    patient = raw.get("patient") or {}
    rec_meta = raw.get("record_metadata") or {}

    med_rows: list[list[str]] = []
    proc_rows: list[list[str]] = []
    critical_alerts: list[str] = [str(a) for a in (raw.get("alerts") or []) if str(a).strip()]
    alerts: list[str] = list(critical_alerts)

    if verification_valid is False:
        alerts.insert(0, "CRITICAL: Audit ledger integrity check FAILED — verify record authenticity")

    for entry in entries:
        if entry["resource"] == "MedicationAdministration":
            dosage = entry["dosage"]
            dose_val = dosage.get("value")
            dose_unit = dosage.get("unit") or ""
            dose_str = f"{dose_val} {dose_unit}".strip() if dose_val is not None else "Not specified"
            route_str = dosage.get("route") or "UNSPECIFIED"
            raw_drug = str(entry["drug"])
            display_drug = raw_drug[:1].upper() + raw_drug[1:] if raw_drug and raw_drug[:1].islower() else raw_drug
            drug_cell = display_drug
            if entry.get("spokenPhrase") or entry.get("brandName"):
                spoken = entry.get("spokenPhrase") or entry.get("brandName")
                drug_cell = f'{drug_cell}\nSpoken brand: "{spoken}"'
            if entry.get("reason"):
                drug_cell = f"{drug_cell}\nFor: {entry['reason']}"
            med_rows.append(
                [
                    drug_cell,
                    f"{dose_str} / {route_str}",
                    str(entry["status"]),
                    str(entry["effectiveTime"]),
                ]
            )
            if entry["status"] in {"NOT_ADMINISTERED", "WITHHELD", "PLANNED", "UNCERTAIN"}:
                alerts.append(f"{entry['status'].replace('_', ' ').title()}: {entry['drug']}")
        else:
            detail_parts = [
                part for part in (
                    entry.get("details"),
                    f"Confirmed: {entry['confirmationTime']}" if entry.get("confirmationTime") else None,
                )
                if part
            ]
            proc_rows.append(
                [
                    str(entry["name"]),
                    str(entry["status"]),
                    str(entry["performedTime"]),
                    " | ".join(detail_parts) if detail_parts else "Pending",
                ]
            )

    obs_rows: list[list[str]] = [
        [
            str(obs["observation"]),
            str(obs["status"]),
            str(obs["time"]),
            str(obs["sourceText"]),
        ]
        for obs in observations
    ]

    vital_rows: list[list[str]] = []
    abnormal_vitals: list[str] = []
    for vital in raw.get("vitals") or []:
        label = str(vital.get("label") or "").strip()
        val = str(vital.get("value") or "").strip()
        vunit = str(vital.get("unit") or "").strip()
        abnormal = bool(vital.get("abnormal"))
        if label and val:
            measurement = f"{val} {vunit}".strip()
            if vital.get("time"):
                measurement = f"{measurement} ({vital['time']})"
            vital_rows.append([label, measurement, "ABNORMAL" if abnormal else "NORMAL"])
            if abnormal:
                abnormal_vitals.append(f"{label}: {val} {vunit}".strip())

    if abnormal_vitals:
        alerts.append(f"Abnormal vitals: {', '.join(abnormal_vitals)}")

    for code in warnings:
        alerts.append(WARNING_LABELS.get(code, code))
    alerts = _dedupe(alerts)

    has_seal = bool((audit_hash or "").strip()) and audit_hash != "UNSEALED-OFFLINE"
    if verification_valid is False:
        status_severity = "CRITICAL"
        status_tag = "TAMPER DETECTED"
        ledger_status_text = "TAMPER DETECTED (Chain Mismatch)"
    elif critical_alerts:
        status_severity = "CRITICAL"
        status_tag = "CRITICAL ALERT" if has_seal else "PROVISIONAL / ALERT"
        ledger_status_text = (
            "VERIFIED (SQLite SHA-256 Chain)" if has_seal and verification_valid is True
            else "UNVERIFIED (Check Audit Chain)" if has_seal
            else "PROVISIONAL (Unsealed Offline Draft)"
        )
    elif not has_seal:
        status_severity = "WARNING"
        status_tag = "PROVISIONAL (UNSEALED)"
        ledger_status_text = "PROVISIONAL (Unsealed Offline Draft)"
    elif verification_valid is None:
        status_severity = "WARNING"
        status_tag = "UNVERIFIED"
        ledger_status_text = "UNVERIFIED (Audit Check Unavailable)"
    elif alerts:
        status_severity = "WARNING"
        status_tag = "NEEDS REVIEW"
        ledger_status_text = "VERIFIED (SQLite SHA-256 Chain)"
    else:
        status_severity = "NORMAL"
        status_tag = "VERIFIED"
        ledger_status_text = "VERIFIED (SQLite SHA-256 Chain)"

    tables: list[dict[str, Any]] = []
    if vital_rows:
        tables.append(
            {
                "title": "Vital Signs",
                "columnHeaders": ["Vital", "Measurement", "Status"],
                "columnWeights": [1.2, 1.5, 1.1],
                "rows": vital_rows,
            }
        )
    if med_rows:
        tables.append(
            {
                "title": "Medications",
                "columnHeaders": ["Medication", "Dose / Route", "Status", "Time"],
                "columnWeights": [1.5, 1.3, 1.2, 1.0],
                "rows": med_rows,
            }
        )
    if proc_rows:
        tables.append(
            {
                "title": "Procedures",
                "columnHeaders": ["Procedure", "Status", "Time", "Details / Confirmed"],
                "columnWeights": [1.4, 1.1, 1.0, 1.5],
                "rows": proc_rows,
            }
        )
    if obs_rows:
        tables.append(
            {
                "title": "Clinical Observations",
                "columnHeaders": ["Finding", "Status", "Time", "Notes"],
                "columnWeights": [1.3, 1.0, 0.9, 1.8],
                "rows": obs_rows,
            }
        )
    if not tables:
        tables.append(
            {
                "title": "Structured Clinical Events",
                "columnHeaders": ["Item", "Status", "Details"],
                "columnWeights": [1.2, 1.0, 1.8],
                "rows": [["No structured events detected", status_tag, "See source dictation below"]],
            }
        )

    metadata_pairs: list[dict[str, str]] = [
        {"key": "Encounter ID", "value": encounter_id},
        {"key": "Unit / Call Sign", "value": unit},
        {"key": "Clinician", "value": clinician},
        {"key": "Review Status", "value": review_status},
    ]
    if patient.get("name"):
        metadata_pairs.append({"key": "Patient", "value": str(patient["name"])})
    if patient.get("patient_id"):
        metadata_pairs.append({"key": "Patient ID / MRN", "value": str(patient["patient_id"])})
    age_sex = _format_patient_age_sex(patient)
    if age_sex:
        metadata_pairs.append({"key": "Age / Sex", "value": age_sex})
    weight = patient.get("weight")
    if isinstance(weight, dict) and weight.get("value") is not None:
        metadata_pairs.append({"key": "Weight", "value": f"{weight['value']} {weight.get('unit', 'kg')}"})
    if patient.get("allergy_status"):
        metadata_pairs.append({"key": "Allergy Status", "value": str(patient["allergy_status"])})
    if raw.get("chief_complaint"):
        metadata_pairs.append({"key": "Chief Complaint", "value": str(raw["chief_complaint"])})
    if raw.get("disposition"):
        metadata_pairs.append({"key": "Disposition", "value": str(raw["disposition"])})
    if rec_meta.get("record_start_time"):
        metadata_pairs.append({"key": "Record Started", "value": str(rec_meta["record_start_time"])})
    metadata_pairs.extend(
        [
            {"key": "Summary", "value": summarize_entries(entries, observations)},
            {"key": "Medications", "value": str(len(med_rows))},
            {"key": "Procedures", "value": str(len(proc_rows))},
        ]
    )

    source_text = (raw.get("source_text") or "").strip() or "No source dictation provided."
    text_sections = [
        {"heading": "Source Dictation", "body": source_text, "monospace": False}
    ]
    historical_items = [str(h) for h in (raw.get("historical_context") or []) if str(h).strip()]
    if historical_items:
        text_sections.append(
            {
                "heading": "Past History & Home Medications",
                "body": "\n".join(f"- {item}" for item in historical_items),
                "monospace": False,
            }
        )
    if warnings:
        text_sections.append(
            {
                "heading": "Extraction Review Flags",
                "body": "\n".join(f"- {WARNING_LABELS.get(w, w)} ({w})" for w in warnings),
                "monospace": False,
            }
        )

    return {
        "documentTitle": "Emergency Clinical Handover",
        "documentId": encounter_id,
        "subtitle": "Offline voice-to-record clinical handover sheet",
        "generatedAt": timestamp,
        "statusTag": status_tag,
        "statusSeverity": status_severity,
        "alerts": alerts,
        "metadataPairs": metadata_pairs,
        "tables": tables,
        "textSections": text_sections,
        "sealSection": {
            "title": "Cryptographic Audit Seal",
            "entries": [
                {"key": "Block Hash (SHA-256)", "value": audit_hash or "UNSEALED-OFFLINE"},
                {"key": "Payload Hash (SHA-256)", "value": payload_hash or "N/A"},
                {"key": "Previous Hash", "value": previous_hash or "N/A"},
                {"key": "Ledger Status", "value": ledger_status_text},
            ],
        },
    }
