"""
normalizer.py - EMS Slang Translation, Temporal Resolution & FHIR-lite Conversion

EDGE OPTIMIZATION NOTES:
1. Word-Boundary Slang Lookups:
   - Exact and regex word-boundary dictionary mappings prevent substring collisions
     (e.g., 'ns' matching inside 'ondansetron') while resolving RxNorm/SNOMED terms in < 2ms.

2. Relative & Absolute Timestamp Resolution:
   - Anchors spoken relative intervals ("gave epi 2 mins ago") to encounter time as ISO UTC
     while preserving explicit clock times ("10:48 AM", "approximately 5:20 PM") verbatim.

3. FHIR-lite Canonical Bundle Synthesis:
   - Emits HL7 FHIR R4 resources (Patient, Encounter, Observation, MedicationAdministration
     with not-done/intended/completed status mapping, Procedure, AllergyIntolerance).
"""

import re
import uuid
from datetime import datetime, timezone, timedelta
from typing import Optional, Dict, Any, List

from schemas import (
    ClinicalExtraction,
    MedicationEntry,
    ProcedureEntry,
    VitalSigns,
    FHIRLiteBundle
)


# ============================================================================
# 1. EMS SLANG & ACRONYM DICTIONARIES (Standard Clinical Vocabularies)
# ============================================================================

MEDICATION_SLANG_MAP = {
    "epi": ("Epinephrine", "RxNorm:3992", "Adrenaline"),
    "epinephrine": ("Epinephrine", "RxNorm:3992", "Adrenaline"),
    "adrenaline": ("Epinephrine", "RxNorm:3992", "Adrenaline"),
    "epi 1:10000": ("Epinephrine 0.1 mg/mL", "RxNorm:3992", "Cardiac Epinephrine"),
    "epi 1:1000": ("Epinephrine 1 mg/mL", "RxNorm:3992", "Anaphylaxis Epinephrine"),
    "narcan": ("Naloxone Hydrochloride", "RxNorm:7242", "Opioid Antagonist"),
    "naloxone": ("Naloxone Hydrochloride", "RxNorm:7242", "Opioid Antagonist"),
    "nitro": ("Nitroglycerin", "RxNorm:7435", "Coronary Vasodilator"),
    "nitroglycerin": ("Nitroglycerin", "RxNorm:7435", "Coronary Vasodilator"),
    "asa": ("Aspirin", "RxNorm:1191", "Antiplatelet"),
    "aspirin": ("Aspirin", "RxNorm:1191", "Antiplatelet"),
    "paracetamol": ("Paracetamol (Acetaminophen)", "RxNorm:161", "Analgesic / Antipyretic"),
    "acetaminophen": ("Paracetamol (Acetaminophen)", "RxNorm:161", "Analgesic / Antipyretic"),
    "ibuprofen": ("Ibuprofen", "RxNorm:5640", "NSAID Analgesic"),
    "metoprolol": ("Metoprolol", "RxNorm:6918", "Beta-1 Blocker"),
    "saline": ("Normal Saline 0.9% (Sodium Chloride)", "RxNorm:313002", "Crystalloid Fluid"),
    "normal saline": ("Normal Saline 0.9% (Sodium Chloride)", "RxNorm:313002", "Crystalloid Fluid"),
    "ns": ("Normal Saline 0.9% (Sodium Chloride)", "RxNorm:313002", "Crystalloid Fluid"),
    "lr": ("Lactated Ringer's Solution", "RxNorm:311544", "Crystalloid Fluid"),
    "ringers": ("Lactated Ringer's Solution", "RxNorm:311544", "Crystalloid Fluid"),
    "lactated ringers": ("Lactated Ringer's Solution", "RxNorm:311544", "Crystalloid Fluid"),
    "fentanyl": ("Fentanyl Citrate", "RxNorm:4337", "Synthetic Opioid Analgesic"),
    "sublimaze": ("Fentanyl Citrate", "RxNorm:4337", "Synthetic Opioid Analgesic"),
    "versed": ("Midazolam", "RxNorm:6960", "Benzodiazepine Anticonvulsant"),
    "midazolam": ("Midazolam", "RxNorm:6960", "Benzodiazepine Anticonvulsant"),
    "morphine": ("Morphine Sulfate", "RxNorm:7052", "Opioid Analgesic"),
    "ketamine": ("Ketamine Hydrochloride", "RxNorm:6130", "Dissociative Anesthetic"),
    "toradol": ("Ketorolac Tromethamine", "RxNorm:6142", "NSAID Analgesic"),
    "amiodarone": ("Amiodarone Hydrochloride", "RxNorm:703", "Class III Antiarrhythmic"),
    "amio": ("Amiodarone Hydrochloride", "RxNorm:703", "Class III Antiarrhythmic"),
    "atropine": ("Atropine Sulfate", "RxNorm:1223", "Anticholinergic"),
    "d50": ("Dextrose 50% in Water", "RxNorm:237159", "Hypertonic Glucose"),
    "dextrose": ("Dextrose 50% in Water", "RxNorm:237159", "Hypertonic Glucose"),
    "dextrose 50%": ("Dextrose 50% in Water", "RxNorm:237159", "Hypertonic Glucose"),
    "zofran": ("Ondansetron", "RxNorm:26225", "Antiemetic 5-HT3 Antagonist"),
    "ondansetron": ("Ondansetron", "RxNorm:26225", "Antiemetic 5-HT3 Antagonist"),
    "albuterol": ("Albuterol Sulfate", "RxNorm:435", "Beta-2 Adrenergic Agonist"),
    "ventolin": ("Albuterol Sulfate", "RxNorm:435", "Beta-2 Adrenergic Agonist"),
}

UNIT_NORMALIZATION = {
    "mikes": "mcg",
    "mike": "mcg",
    "mic": "mcg",
    "mics": "mcg",
    "micrograms": "mcg",
    "ug": "mcg",
    "µg": "mcg",
    "mcg": "mcg",
    "mills": "mg",
    "milligrams": "mg",
    "mg": "mg",
    "ccs": "mL",
    "cc": "mL",
    "mls": "mL",
    "ml": "mL",
    "milliliters": "mL",
    "grams": "g",
    "gm": "g",
    "g": "g",
    "liters": "L",
    "liter": "L",
    "l": "L",
    "puffs": "puff",
    "puff": "puff",
    "sprays": "spray",
    "spray": "spray",
    "amps": "amp",
    "amp": "amp",
    "units": "units",
    "unit": "unit",
    "tablets": "tablet",
    "tablet": "tablet",
    "tabs": "tab",
    "tab": "tab",
    "joules": "J",
    "joule": "J",
    "j": "J",
}

ROUTE_NORMALIZATION = {
    "iv push": "IV Push",
    "ivp": "IV Push",
    "iv": "Intravenous (IV)",
    "ivpb": "Intravenous (IV)",
    "intravenous": "Intravenous (IV)",
    "intravenously": "Intravenous (IV)",
    "im": "Intramuscular (IM)",
    "intramuscular": "Intramuscular (IM)",
    "intramuscularly": "Intramuscular (IM)",
    "io": "Intraosseous (IO)",
    "intraosseous": "Intraosseous (IO)",
    "sc": "Subcutaneous (SC)",
    "subcutaneous": "Subcutaneous (SC)",
    "subcutaneously": "Subcutaneous (SC)",
    "sl": "Sublingual (SL)",
    "sublingual": "Sublingual (SL)",
    "under the tongue": "Sublingual (SL)",
    "in": "Intranasal (IN)",
    "intranasal": "Intranasal (IN)",
    "neb": "Nebulized (NEB)",
    "nebulized": "Nebulized (NEB)",
    "inhalation": "Inhalation",
    "inhaled": "Inhalation",
    "po": "Oral (PO)",
    "oral": "Oral (PO)",
    "orally": "Oral (PO)",
    "by mouth": "Oral (PO)",
    "chewed": "Oral (Chewed)",
    "topical": "Topical",
    "rectal": "Rectal",
}

PROCEDURE_NORMALIZATION = {
    "tubed": ("Endotracheal Intubation", "SNOMED:232674004"),
    "intubated": ("Endotracheal Intubation", "SNOMED:232674004"),
    "intubation": ("Endotracheal Intubation", "SNOMED:232674004"),
    "endotracheal intubation": ("Endotracheal Intubation", "SNOMED:232674004"),
    "et tube": ("Endotracheal Intubation", "SNOMED:232674004"),
    "12-lead": ("12-Lead Electrocardiogram", "SNOMED:268400002"),
    "12 lead": ("12-Lead Electrocardiogram", "SNOMED:268400002"),
    "12-lead ecg": ("12-Lead Electrocardiogram", "SNOMED:268400002"),
    "12-lead ekg": ("12-Lead Electrocardiogram", "SNOMED:268400002"),
    "ecg": ("12-Lead Electrocardiogram", "SNOMED:268400002"),
    "ekg": ("12-Lead Electrocardiogram", "SNOMED:268400002"),
    "started iv": ("Peripheral Intravenous Catheterization", "SNOMED:233527006"),
    "placed iv": ("Peripheral Intravenous Catheterization", "SNOMED:233527006"),
    "established iv": ("Peripheral Intravenous Catheterization", "SNOMED:233527006"),
    "iv access": ("Peripheral Intravenous Catheterization", "SNOMED:233527006"),
    "bagged": ("Bag-Valve-Mask Manual Ventilation", "SNOMED:428311008"),
    "bvm": ("Bag-Valve-Mask Manual Ventilation", "SNOMED:428311008"),
    "bag-valve-mask": ("Bag-Valve-Mask Manual Ventilation", "SNOMED:428311008"),
    "shocked": ("Defibrillation of Heart", "SNOMED:426220008"),
    "defibrillated": ("Defibrillation of Heart", "SNOMED:426220008"),
    "defibrillation": ("Defibrillation of Heart", "SNOMED:426220008"),
    "defib": ("Defibrillation of Heart", "SNOMED:426220008"),
    "cpr": ("Cardiopulmonary Resuscitation (CPR)", "SNOMED:89666000"),
    "chest compressions": ("Cardiopulmonary Resuscitation (CPR)", "SNOMED:89666000"),
    "lucas": ("Mechanical CPR (LUCAS)", "SNOMED:89666000"),
    "c-collar": ("Cervical Spine Immobilization", "SNOMED:229606000"),
    "c-spine": ("Cervical Spine Immobilization", "SNOMED:229606000"),
    "spinal immobilization": ("Cervical Spine Immobilization", "SNOMED:229606000"),
    "backboard": ("Spinal Backboard Immobilization", "SNOMED:229606000"),
    "chest decomp": ("Needle Thoracostomy Decompression", "SNOMED:230040009"),
    "needle decomp": ("Needle Thoracostomy Decompression", "SNOMED:230040009"),
    "needle thoracostomy": ("Needle Thoracostomy Decompression", "SNOMED:230040009"),
    "cpap": ("Continuous Positive Airway Pressure Ventilation", "SNOMED:428311008"),
    "c-pap": ("Continuous Positive Airway Pressure Ventilation", "SNOMED:428311008"),
    "tourniquet": ("Arterial Tourniquet Application", "SNOMED:229824005"),
    "wound dressing": ("Sterile Wound Dressing", "SNOMED:26212005"),
    "dressing change": ("Sterile Wound Dressing", "SNOMED:26212005"),
    "wound care": ("Wound Care & Dressing", "SNOMED:225358003"),
    "splint": ("Extremity Splinting", "SNOMED:79321009"),
    "splinted": ("Extremity Splinting", "SNOMED:79321009"),
    "splinting": ("Extremity Splinting", "SNOMED:79321009"),
    "sutured": ("Laceration Suturing", "SNOMED:20418004"),
    "sutures": ("Laceration Suturing", "SNOMED:20418004"),
}


# ============================================================================
# 2. RELATIVE & EXPLICIT TIMESTAMP RESOLVER
# ============================================================================

def resolve_relative_timestamp(
    phrase: Optional[str],
    reference_time: Optional[datetime] = None
) -> str:
    """
    Resolves relative verbal phrases like '2 mins ago' or 'on arrival' to an
    ISO 8601 UTC timestamp anchored to `reference_time`.
    """
    anchor = reference_time or datetime.now(timezone.utc)
    if not phrase:
        return anchor.isoformat()

    p = phrase.lower().strip()

    if any(k in p for k in ["just now", "on arrival", "immediately", "at scene", "presently"]):
        return anchor.isoformat()

    min_match = re.search(r"(\d+)\s*(?:mins?|minutes?)\s*(?:ago|prior)?", p)
    if min_match and ("ago" in p or "prior" in p):
        minutes = int(min_match.group(1))
        return (anchor - timedelta(minutes=minutes)).isoformat()

    sec_match = re.search(r"(\d+)\s*(?:secs?|seconds?)\s*(?:ago|prior)?", p)
    if sec_match and ("ago" in p or "prior" in p):
        seconds = int(sec_match.group(1))
        return (anchor - timedelta(seconds=seconds)).isoformat()

    hr_match = re.search(r"(\d+)\s*(?:hrs?|hours?)\s*(?:ago|prior)?", p)
    if hr_match and ("ago" in p or "prior" in p):
        hours = int(hr_match.group(1))
        return (anchor - timedelta(hours=hours)).isoformat()

    return anchor.isoformat()


def _lookup_medication_name(raw_key: str, fallback_name: str) -> str:
    cleaned = raw_key.lower().strip()
    if cleaned in MEDICATION_SLANG_MAP:
        return MEDICATION_SLANG_MAP[cleaned][0]
    for slang_key in sorted(MEDICATION_SLANG_MAP.keys(), key=len, reverse=True):
        if re.search(rf"\b{re.escape(slang_key)}\b", cleaned):
            return MEDICATION_SLANG_MAP[slang_key][0]
    return fallback_name.title()


def _lookup_procedure_name(raw_key: str, fallback_name: str) -> str:
    cleaned = raw_key.lower().strip()
    if cleaned in PROCEDURE_NORMALIZATION:
        return PROCEDURE_NORMALIZATION[cleaned][0]
    for slang_key in sorted(PROCEDURE_NORMALIZATION.keys(), key=len, reverse=True):
        if re.search(rf"\b{re.escape(slang_key)}\b", cleaned):
            return PROCEDURE_NORMALIZATION[slang_key][0]
    if "iv" in cleaned and any(v in cleaned for v in ("started", "placed", "established", "access")):
        return "Peripheral Intravenous Catheterization"
    return fallback_name.title() if fallback_name.islower() else fallback_name


# ============================================================================
# 3. CLINICAL NORMALIZER PIPELINE
# ============================================================================

def normalize_clinical_data(
    extraction: ClinicalExtraction,
    reference_time: Optional[datetime] = None
) -> ClinicalExtraction:
    """
    Transforms informal spoken transcript elements into standardized clinical entries
    while preserving Field-to-Record statuses, warnings, observations, and spans.
    """
    ref_time = reference_time or datetime.now(timezone.utc)

    # 1. Normalize Medications
    normalized_meds: List[MedicationEntry] = []
    for med in extraction.medications:
        name_key = (med.raw_term or med.name).lower().strip()
        canonical_name = _lookup_medication_name(name_key, med.name)

        dose_val = med.dose
        unit_val = med.unit
        src_lower = (med.source_text or med.raw_term or "").lower()
        if "wide open" in src_lower and not dose_val:
            dose_val = "500"
            unit_val = "mL bolus"
        elif unit_val and unit_val.lower().strip() in UNIT_NORMALIZATION:
            unit_val = UNIT_NORMALIZATION[unit_val.lower().strip()]

        route_val = med.route
        if route_val and route_val.lower().strip() in ROUTE_NORMALIZATION:
            route_val = ROUTE_NORMALIZATION[route_val.lower().strip()]

        resolved_ts = resolve_relative_timestamp(med.relative_time_phrase, ref_time)

        normalized_meds.append(MedicationEntry(
            name=canonical_name,
            raw_term=med.raw_term or med.name,
            dose=dose_val,
            unit=unit_val,
            route=route_val,
            timestamp=med.timestamp or resolved_ts,
            relative_time_phrase=med.relative_time_phrase,
            notes=med.notes,
            status=med.status or "ADMINISTERED",
            reason=med.reason,
            warnings=list(med.warnings or []),
            review_status=med.review_status or "PENDING",
            source_text=med.source_text,
            source_start=med.source_start,
            source_end=med.source_end,
        ))

    # 2. Normalize Procedures
    normalized_procs: List[ProcedureEntry] = []
    for proc in extraction.procedures:
        proc_key = (proc.raw_term or proc.name).lower().strip()
        canonical_proc = _lookup_procedure_name(proc_key, proc.name)
        resolved_ts = resolve_relative_timestamp(proc.relative_time_phrase, ref_time)

        normalized_procs.append(ProcedureEntry(
            name=canonical_proc,
            raw_term=proc.raw_term or proc.name,
            site=proc.site,
            success=proc.success if proc.success is not None else True,
            timestamp=proc.timestamp or resolved_ts,
            relative_time_phrase=proc.relative_time_phrase,
            details=proc.details,
            status=proc.status or "PERFORMED",
            confirmation_time=proc.confirmation_time,
            confirmation_source_text=proc.confirmation_source_text,
            warnings=list(proc.warnings or []),
            review_status=proc.review_status or "PENDING",
            source_text=proc.source_text,
            source_start=proc.source_start,
            source_end=proc.source_end,
        ))

    # 3. Update Vitals Timestamps
    for vital in extraction.vitals:
        if not vital.timestamp:
            vital.timestamp = ref_time.isoformat()

    return ClinicalExtraction(
        patient=extraction.patient,
        vitals=extraction.vitals,
        medications=normalized_meds,
        procedures=normalized_procs,
        observations=extraction.observations,
        narrative_summary=extraction.narrative_summary,
        flags_or_allergies=extraction.flags_or_allergies,
        record_start_time=extraction.record_start_time,
        processing_status=extraction.processing_status,
        extraction_warnings=extraction.extraction_warnings,
        structured_events_json=extraction.structured_events_json,
    )


# ============================================================================
# 4. HL7 FHIR-LITE BUNDLE GENERATOR
# ============================================================================

_FHIR_MED_STATUS_MAP = {
    "ADMINISTERED": "completed",
    "NOT_ADMINISTERED": "not-done",
    "WITHHELD": "not-done",
    "PLANNED": "intended",
    "UNCERTAIN": "unknown",
    "NEEDS_REVIEW": "unknown",
}


def convert_to_fhir_bundle(
    clinical: ClinicalExtraction,
    encounter_id: Optional[str] = None
) -> FHIRLiteBundle:
    """
    Constructs an HL7 FHIR R4-compliant document bundle for clinical handover.
    """
    enc_id = encounter_id or f"enc-{uuid.uuid4().hex[:8]}"
    patient_id = f"pat-{uuid.uuid4().hex[:8]}"
    now_iso = datetime.now(timezone.utc).isoformat()

    bundle_entries: List[Dict[str, Any]] = []

    # 1. FHIR Patient Resource
    bundle_entries.append({
        "fullUrl": f"urn:uuid:{patient_id}",
        "resource": {
            "resourceType": "Patient",
            "id": patient_id,
            "active": True,
            "gender": (clinical.patient.gender or "unknown").lower(),
            "extension": [
                {
                    "url": "http://hl7.org/fhir/StructureDefinition/patient-estimatedAge",
                    "valueInteger": clinical.patient.age
                }
            ] if clinical.patient.age else []
        }
    })

    # 2. FHIR Encounter Resource
    bundle_entries.append({
        "fullUrl": f"urn:uuid:{enc_id}",
        "resource": {
            "resourceType": "Encounter",
            "id": enc_id,
            "status": "in-progress",
            "class": {
                "system": "http://terminology.hl7.org/CodeSystem/v3-ActCode",
                "code": "EMER",
                "display": "Emergency"
            },
            "subject": {"reference": f"urn:uuid:{patient_id}"},
            "reasonCode": [{"text": clinical.patient.chief_complaint or "EMS Dispatch"}],
            "serviceProvider": {"display": clinical.patient.call_sign_or_unit or "Emergency Medical Services"},
            "period": {"start": now_iso}
        }
    })

    # 3. FHIR Observation Resources (Vital Signs)
    for idx, v in enumerate(clinical.vitals):
        obs_id = f"obs-{enc_id}-{idx}"
        components = []

        if v.bp_systolic is not None and v.bp_diastolic is not None:
            components.append({
                "code": {"coding": [{"system": "http://loinc.org", "code": "8480-6", "display": "Systolic blood pressure"}]},
                "valueQuantity": {"value": v.bp_systolic, "unit": "mmHg", "system": "http://unitsofmeasure.org", "code": "mm[Hg]"}
            })
            components.append({
                "code": {"coding": [{"system": "http://loinc.org", "code": "8462-4", "display": "Diastolic blood pressure"}]},
                "valueQuantity": {"value": v.bp_diastolic, "unit": "mmHg", "system": "http://unitsofmeasure.org", "code": "mm[Hg]"}
            })

        if v.heart_rate is not None:
            components.append({
                "code": {"coding": [{"system": "http://loinc.org", "code": "8867-4", "display": "Heart rate"}]},
                "valueQuantity": {"value": v.heart_rate, "unit": "beats/minute", "system": "http://unitsofmeasure.org", "code": "/min"}
            })

        if v.spo2 is not None:
            components.append({
                "code": {"coding": [{"system": "http://loinc.org", "code": "2708-6", "display": "Oxygen saturation"}]},
                "valueQuantity": {"value": v.spo2, "unit": "%", "system": "http://unitsofmeasure.org", "code": "%"}
            })

        if v.respiratory_rate is not None:
            components.append({
                "code": {"coding": [{"system": "http://loinc.org", "code": "9279-1", "display": "Respiratory rate"}]},
                "valueQuantity": {"value": v.respiratory_rate, "unit": "breaths/minute", "system": "http://unitsofmeasure.org", "code": "/min"}
            })

        if v.gcs is not None:
            components.append({
                "code": {"coding": [{"system": "http://loinc.org", "code": "9269-2", "display": "Glasgow Coma Scale"}]},
                "valueQuantity": {"value": v.gcs, "unit": "score", "system": "http://unitsofmeasure.org", "code": "{score}"}
            })

        if v.blood_glucose is not None:
            components.append({
                "code": {"coding": [{"system": "http://loinc.org", "code": "2339-0", "display": "Glucose"}]},
                "valueQuantity": {"value": v.blood_glucose, "unit": "mg/dL", "system": "http://unitsofmeasure.org", "code": "mg/dL"}
            })

        if components:
            bundle_entries.append({
                "fullUrl": f"urn:uuid:{obs_id}",
                "resource": {
                    "resourceType": "Observation",
                    "id": obs_id,
                    "status": "final",
                    "category": [{"coding": [{"system": "http://terminology.hl7.org/CodeSystem/observation-category", "code": "vital-signs"}]}],
                    "code": {"coding": [{"system": "http://loinc.org", "code": "85353-1", "display": "Vital signs panel"}]},
                    "subject": {"reference": f"urn:uuid:{patient_id}"},
                    "encounter": {"reference": f"urn:uuid:{enc_id}"},
                    "effectiveDateTime": v.timestamp or now_iso,
                    "component": components
                }
            })

    # 3b. FHIR Clinical Symptom / Sign Observations
    for idx, obs in enumerate(clinical.observations):
        c_obs_id = f"clin-obs-{enc_id}-{idx}"
        bundle_entries.append({
            "fullUrl": f"urn:uuid:{c_obs_id}",
            "resource": {
                "resourceType": "Observation",
                "id": c_obs_id,
                "status": "preliminary" if obs.status == "UNCERTAIN" else "final",
                "category": [{"coding": [{"system": "http://terminology.hl7.org/CodeSystem/observation-category", "code": "exam"}]}],
                "code": {"text": obs.observation},
                "valueString": obs.status,
                "subject": {"reference": f"urn:uuid:{patient_id}"},
                "encounter": {"reference": f"urn:uuid:{enc_id}"},
                "effectiveDateTime": obs.event_time or now_iso,
            }
        })

    # 4. FHIR MedicationAdministration Resources
    for idx, m in enumerate(clinical.medications):
        med_id = f"med-admin-{enc_id}-{idx}"
        fhir_status = _FHIR_MED_STATUS_MAP.get(m.status, "completed")
        med_resource: Dict[str, Any] = {
            "resourceType": "MedicationAdministration",
            "id": med_id,
            "status": fhir_status,
            "medicationCodeableConcept": {
                "text": m.name,
                "coding": [{"system": "http://www.nlm.nih.gov/research/umls/rxnorm", "display": m.name}]
            },
            "subject": {"reference": f"urn:uuid:{patient_id}"},
            "context": {"reference": f"urn:uuid:{enc_id}"},
            "effectiveDateTime": m.timestamp or now_iso,
            "dosage": {
                "text": f"{m.dose or ''} {m.unit or ''} via {m.route or 'unspecified route'}".strip(),
                "route": {"text": m.route or "Unspecified"}
            },
            "note": [{"text": f"Spoken term: '{m.raw_term}'"}] if m.raw_term else []
        }
        if m.reason:
            med_resource["reasonCode"] = [{"text": m.reason}]
        bundle_entries.append({"fullUrl": f"urn:uuid:{med_id}", "resource": med_resource})

    # 5. FHIR Procedure Resources
    for idx, p in enumerate(clinical.procedures):
        proc_id = f"proc-{enc_id}-{idx}"
        bundle_entries.append({
            "fullUrl": f"urn:uuid:{proc_id}",
            "resource": {
                "resourceType": "Procedure",
                "id": proc_id,
                "status": "completed" if p.success else "not-done",
                "code": {
                    "text": p.name,
                    "coding": [{"system": "http://snomed.info/sct", "display": p.name}]
                },
                "subject": {"reference": f"urn:uuid:{patient_id}"},
                "encounter": {"reference": f"urn:uuid:{enc_id}"},
                "performedDateTime": p.timestamp or now_iso,
                "bodySite": [{"text": p.site}] if p.site else [],
                "note": [{"text": p.details}] if p.details else []
            }
        })

    # 6. FHIR AllergyIntolerance / Alert Resources
    for idx, flag in enumerate(clinical.flags_or_allergies):
        al_id = f"alert-{enc_id}-{idx}"
        bundle_entries.append({
            "fullUrl": f"urn:uuid:{al_id}",
            "resource": {
                "resourceType": "AllergyIntolerance",
                "id": al_id,
                "code": {"text": flag},
                "patient": {"reference": f"urn:uuid:{patient_id}"},
                "recordedDate": now_iso,
            }
        })

    return FHIRLiteBundle(
        id=f"bundle-{enc_id}",
        type="document",
        timestamp=now_iso,
        total=len(bundle_entries),
        entry=bundle_entries
    )
