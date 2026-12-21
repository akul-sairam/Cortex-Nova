"""Minimal FHIR R4 Bundle exporter for sealed MedicScribe / Field-to-Record encounters."""

from __future__ import annotations

from typing import Any


def _med_status_to_fhir(status: str | None) -> str:
    value = (status or "").upper()
    if value in {"ADMINISTERED", "GIVEN", "COMPLETED"}:
        return "completed"
    if value in {"NOT_ADMINISTERED", "WITHHELD"}:
        return "not-done"
    if value == "PLANNED":
        return "in-progress"
    return "unknown"


def _proc_status_to_fhir(status: str | None) -> str:
    value = (status or "").upper()
    if value in {"PERFORMED", "COMPLETED", "ADMINISTERED"}:
        return "completed"
    if value in {"NOT_ADMINISTERED", "WITHHELD"}:
        return "not-done"
    if value == "PLANNED":
        return "preparation"
    return "unknown"


def build_fhir_r4_bundle(record: dict[str, Any]) -> dict[str, Any]:
    """Convert an AuditLedger record dict into a FHIR R4 collection Bundle."""
    enc_id = str(record.get("encounter_id") or "ENC-UNKNOWN")
    timestamp = str(record.get("timestamp") or "")
    payload = record.get("payload") or {}
    patient_info = payload.get("patient") or {}
    raw = payload.get("raw_extraction") or {}
    patient_ref = f"urn:uuid:patient-{enc_id}"
    encounter_ref = f"urn:uuid:encounter-{enc_id}"

    bundle_entries: list[dict[str, Any]] = []

    patient_resource: dict[str, Any] = {
        "resourceType": "Patient",
        "id": f"patient-{enc_id}",
    }
    if patient_info.get("name"):
        patient_resource["name"] = [{"text": str(patient_info["name"])}]
    if patient_info.get("patient_id"):
        patient_resource["identifier"] = [{"value": str(patient_info["patient_id"])}]
    if patient_info.get("sex") in {"male", "female"}:
        patient_resource["gender"] = patient_info["sex"]
    if patient_info.get("dob"):
        patient_resource["birthDate"] = str(patient_info["dob"])
    bundle_entries.append({"fullUrl": patient_ref, "resource": patient_resource})

    encounter_resource: dict[str, Any] = {
        "resourceType": "Encounter",
        "id": f"encounter-{enc_id}",
        "status": "finished",
        "class": {"code": "EMER", "display": "emergency"},
        "subject": {"reference": patient_ref},
        "period": {"start": timestamp} if timestamp else {},
    }
    if payload.get("chiefComplaint"):
        encounter_resource["reasonCode"] = [{"text": str(payload["chiefComplaint"])}]
    if payload.get("disposition"):
        encounter_resource["hospitalization"] = {
            "destination": {"display": str(payload["disposition"])}
        }
    bundle_entries.append({"fullUrl": encounter_ref, "resource": encounter_resource})

    for idx, entry in enumerate(payload.get("entry") or [], start=1):
        res_type = entry.get("resource")
        if res_type == "MedicationAdministration":
            dosage = entry.get("dosage") or {}
            raw_drug = str(entry.get("drug") or "unknown")
            spoken_phrase = entry.get("spokenPhrase") or entry.get("brandName")
            med_text = f"{raw_drug} (spoken: {spoken_phrase})" if spoken_phrase else raw_drug
            med_res: dict[str, Any] = {
                "resourceType": "MedicationAdministration",
                "id": f"med-{enc_id}-{idx}",
                "status": _med_status_to_fhir(entry.get("status")),
                "medicationCodeableConcept": {"text": med_text},
                "subject": {"reference": patient_ref},
                "context": {"reference": encounter_ref},
                "effectiveDateTime": str(entry.get("effectiveTime") or timestamp or "unknown"),
            }
            if dosage.get("value") is not None or dosage.get("route"):
                med_res["dosage"] = {
                    "dose": (
                        {"value": dosage["value"], "unit": str(dosage.get("unit") or "")}
                        if dosage.get("value") is not None
                        else None
                    ),
                    "route": (
                        {"text": str(dosage["route"])}
                        if dosage.get("route") and dosage.get("route") != "UNSPECIFIED"
                        else None
                    ),
                }
            if entry.get("reason"):
                med_res["reasonCode"] = [{"text": str(entry["reason"])}]
            bundle_entries.append({"fullUrl": f"urn:uuid:med-{enc_id}-{idx}", "resource": med_res})
        elif res_type == "Procedure":
            proc_res: dict[str, Any] = {
                "resourceType": "Procedure",
                "id": f"proc-{enc_id}-{idx}",
                "status": _proc_status_to_fhir(entry.get("status")),
                "code": {"text": str(entry.get("name") or "unknown")},
                "subject": {"reference": patient_ref},
                "encounter": {"reference": encounter_ref},
            }
            if entry.get("details"):
                proc_res["note"] = [{"text": str(entry["details"])}]
            bundle_entries.append({"fullUrl": f"urn:uuid:proc-{enc_id}-{idx}", "resource": proc_res})

    for idx, vital in enumerate(payload.get("vitals") or [], start=1):
        obs_res: dict[str, Any] = {
            "resourceType": "Observation",
            "id": f"vital-{enc_id}-{idx}",
            "status": "final",
            "category": [{"coding": [{"code": "vital-signs", "display": "Vital Signs"}]}],
            "code": {"text": str(vital.get("label") or "vital")},
            "subject": {"reference": patient_ref},
            "encounter": {"reference": encounter_ref},
            "valueString": f"{vital.get('value', '')} {vital.get('unit', '')}".strip(),
        }
        bundle_entries.append({"fullUrl": f"urn:uuid:vital-{enc_id}-{idx}", "resource": obs_res})

    for idx, alg in enumerate(raw.get("allergies_structured") or [], start=1):
        alg_res: dict[str, Any] = {
            "resourceType": "AllergyIntolerance",
            "id": f"allergy-{enc_id}-{idx}",
            "patient": {"reference": patient_ref},
            "code": {"text": str(alg.get("allergen") or "unknown")},
            "clinicalStatus": {"coding": [{"code": "active"}]},
        }
        if alg.get("reaction"):
            alg_res["reaction"] = [{"manifestation": [{"text": str(alg["reaction"])}]}]
        bundle_entries.append({"fullUrl": f"urn:uuid:allergy-{enc_id}-{idx}", "resource": alg_res})

    return {
        "resourceType": "Bundle",
        "id": f"bundle-{enc_id}",
        "type": "collection",
        "timestamp": timestamp,
        "meta": {
            "tag": [
                {
                    "system": "urn:field-to-record:audit-hash",
                    "code": str(record.get("block_hash") or ""),
                }
            ]
        },
        "entry": bundle_entries,
    }
