from __future__ import annotations

import re
from typing import Any

from .entity_linker import MedicationEvent, link_medication_events
from .event_segmenter import (
    ClinicalSegment,
    _CONFIRMATION as _SEG_CONFIRMATION,
    _OXYGEN_ACTION,
    PROCEDURE_PATTERN,
    segment_clinical_events,
)
from .negation_detector import detect_status
from .ner_extractor import Entity, NERExtractor
from .normalizer import normalize_medication_name, normalize_route
from .rule_extractor import (
    extract_doses,
    extract_medications,
    extract_routes,
    extract_times,
)


_RECORD_START = re.compile(
    r"\b(?:record|patient\s+record)\b.{0,40}\b(?:start(?:ed|ing)?|begin(?:ning|began)?)\b"
    r"|\b(?:start(?:ed|ing)?|begin(?:ning|began)?)\b.{0,40}\b(?:record|patient\s+record)\b",
    re.IGNORECASE,
)
_REASON = re.compile(
    r"\b(?:due\s+to|because\s+of|for)\s+(?P<reason>[^,.;!?]+)",
    re.IGNORECASE,
)
_PROCEDURE_PERFORMED = re.compile(
    r"\b(?:administer(?:ed|ing)?|give|gave|given|received|performed|completed|done|carried\s+out|"
    r"started|obtained|established|applied|placed|initiated|provided|supplied|inserted)\b",
    re.IGNORECASE,
)
_OXYGEN_FLOW_RATE = re.compile(
    r"(?<![\w.])(?P<value>\d+(?:\.\d+)?)\s*"
    r"(?:L\s*(?:/\s*(?:min|minute)|per\s+minute)|LPM|"
    r"lit(?:er|re)s?\s+(?:per\s+)?minute)\b",
    re.IGNORECASE,
)
_CONFIRMATION = _SEG_CONFIRMATION
_OBSERVATION_MENTION = re.compile(
    r"\b(?:(?:severe|mild|moderate|persistent|intermittent|ongoing)\s+)?"
    r"(?:shortness\s+of\s+breath|difficulty\s+breathing|dyspnea|dyspnoea|"
    r"chest\s+pain|abdominal\s+pain|back\s+pain|flank\s+pain|"
    r"dizziness|weakness|nausea|vomiting|diarrhea|pain|fever|headache|"
    r"diaphoresis|syncope|confusion|unresponsive|seizure|cough|"
    r"wheezing|stridor|rash|hives|angioedema|edema|bleeding|hemorrhage|"
    r"cyanosis|apnea|cardiac\s+arrest|palpitations|numbness)"
    r"(?:(?:\s+(?:is|was)\s+(?:still\s+)?present)|"
    r"(?:\s+still\s+present)|(?:\s+(?:is|was)\s+not\s+present))?\b",
    re.IGNORECASE,
)
_OBSERVATION_NEGATION = re.compile(
    r"\b(?:no|not|den(?:y|ies|ied)|without|negative\s+for|no\s+longer\s+present|resolved)\b",
    re.IGNORECASE,
)
_DOUBLE_NEGATION_OBS = re.compile(r"\b(?:does|did|do)\s+not\s+deny\b", re.IGNORECASE)
_OBSERVATION_UNCERTAINTY = re.compile(
    r"\b(?:maybe|possible|possibly|might|may|uncertain|unsure|not\s+sure|unclear|suspected)\b",
    re.IGNORECASE,
)

# Patient demographics
_AGE_UNIT_RE = re.compile(
    r"\b(?P<value>\d{1,3})\s*[-\s]?\s*(?P<unit>years?|yrs?|yo|y/o|months?|mos?|days?|weeks?|wks?)(?:\s*[-\s]?old)?\b",
    re.IGNORECASE,
)
_AGE_LABEL_RE = re.compile(r"\bage(?:d)?\s*(?:is|of|:)?\s*(?P<value>\d{1,3})\b", re.IGNORECASE)
_AGE_COMPACT_RE = re.compile(r"\b(?P<value>\d{1,3})(?P<sex>[MF])\b")
_SEX_RE = re.compile(r"\b(male|female|man|woman|boy|girl|gentleman|lady)\b", re.IGNORECASE)
_WEIGHT_RE = re.compile(
    r"\b(?:weight|wt\.?)?\s*(?:is|of|:)?\s*(?P<value>\d{1,3}(?:\.\d+)?)\s*(?P<unit>kg|kilograms?|lbs?|pounds?)\b",
    re.IGNORECASE,
)
_PATIENT_NAME_RE = re.compile(
    r"\b(?:patient\s+name|name)\s*(?:is|:)\s*(?P<name>[A-Z][a-z]+(?:\s+[A-Z][a-z]+){0,2})",
)
_PATIENT_ID_RE = re.compile(
    r"\b(?:MRN|patient\s+ID|chart\s+ID)\s*(?:is|#|no\.?|:)?\s*(?P<id>[A-Za-z0-9-]{3,24})\b",
    re.IGNORECASE,
)
_CHIEF_COMPLAINT_RE = re.compile(
    r"\b(?:chief\s+complaint|CC|presenting\s+with)\s*(?:is|:)?\s*(?P<cc>[^,.;!?\n]+)",
    re.IGNORECASE,
)
_DEMOGRAPHIC_WITH_CC_RE = re.compile(
    r"\b(?:\d{1,3}\s*[-\s]?\s*(?:years?|yrs?|yo|y/o|months?|days?)(?:\s*[-\s]?old)?\s+)?"
    r"(?:male|female|man|woman|boy|girl)(?:,\s*[^,.;!?]+){0,3},?\s+with\s+(?P<cc>[^,.;!?\n]+)",
    re.IGNORECASE,
)
_DISPOSITION_RE = re.compile(
    r"\b(?:transport(?:ed|ing)?\s+to|transfer(?:red|ring)?\s+to|en\s+route\s+to|handover\s+to|destination\s*:)\s*(?P<dest>[^,.;!?\n]+)",
    re.IGNORECASE,
)

# Vitals
_BP_RE = re.compile(
    r"\b(?:B/?P|blood\s+pressure)\s*(?:is|of|:)?\s*(\d{2,3})\s*(?:/|over)\s*(\d{2,3})\b",
    re.IGNORECASE,
)
_TEMP_RE = re.compile(
    r"\b(?:temp(?:erature)?|T)\s*(?:is|of|:)?\s*(\d{2,3}(?:\.\d+)?)\s*(?:°|deg(?:rees?)?)?\s*([CF])\b",
    re.IGNORECASE,
)
_GLUCOSE_RE = re.compile(
    r"\b(?:BG|BGL|CBG|blood\s+glucose|glucose|sugar)\s*(?:is|of|:)?\s*(\d{1,3}(?:\.\d+)?)\s*(mmol/L|mmol|mg/dL|mg/dl)?\b",
    re.IGNORECASE,
)
_PAIN_SCORE_RE = re.compile(
    r"\bpain(?:\s+score|\s+level)?\s*(?:is|of|:)?\s*(\d{1,2})\s*(?:/|out\s+of)\s*10\b",
    re.IGNORECASE,
)
_VITAL_RULES = (
    ("HR", "bpm", re.compile(r"\b(?:HR|heart\s*rate|pulse)\s*(?:is|of|:)?\s*(\d{2,3})\b", re.IGNORECASE), lambda v: 20 <= v <= 300, lambda v: v >= 100 or v <= 50),
    ("SpO2", "%", re.compile(r"\b(?:SpO2|sp02|oxygen\s+saturation|O2\s+sats?|sats?)\s*(?:is|of|:)?\s*(\d{2,3})\s*%?", re.IGNORECASE), lambda v: 30 <= v <= 100, lambda v: v < 94),
    ("RR", "/min", re.compile(r"\b(?:RR|respiratory\s+rate|respirations)\s*(?:is|of|:)?\s*(\d{1,2})\b", re.IGNORECASE), lambda v: 4 <= v <= 80, lambda v: v >= 22 or v <= 10),
    ("GCS", "/15", re.compile(r"\b(?:GCS|Glasgow(?:\s+Coma\s+Scale)?)\s*(?:is|of|:)?\s*(\d{1,2})\b", re.IGNORECASE), lambda v: 3 <= v <= 15, lambda v: v < 15),
    ("EtCO2", "mmHg", re.compile(r"\b(?:EtCO2|end[-\s]?tidal\s+CO2)\s*(?:is|of|:)?\s*(\d{1,3})\b", re.IGNORECASE), lambda v: 5 <= v <= 120, lambda v: v < 35 or v > 45),
)

# Alerts & NKDA
_NKDA_RE = re.compile(
    r"\b(?:NKDA|NKA|no\s+known\s+(?:drug\s+|medication\s+)?allergies)\b",
    re.IGNORECASE,
)
_ALLERGY_PHRASE_RE = re.compile(
    r"\b(?:allergic\s+to|allerg(?:y|ies)\s*(?:to|:))\s*(?P<item>[^,.;!?\n]+)",
    re.IGNORECASE,
)
_ALLERGY_PREFIX_RE = re.compile(
    r"\b(?P<item>[A-Za-z][A-Za-z0-9-]{2,24})\s+allergy\b",
    re.IGNORECASE,
)
_ALLERGY_PREFIX_STOPLIST = {
    "no", "known", "drug", "medication", "food", "severe", "mild", "moderate",
    "possible", "suspected", "confirmed", "reported", "active", "history", "prior",
}
_ALLERGY_NEG_RE = re.compile(
    r"\b(?:no\s+known(?:\s+drug)?|no|not|den(?:y|ies|ied)|negative(?:\s+for)?|without)\s*$",
    re.IGNORECASE,
)
_CRITICAL_FLAG_RE = re.compile(
    r"\b(anaphylaxis|DNR|DNI|do\s+not\s+resuscitate|latex\s+allergy)\b",
    re.IGNORECASE,
)
_CRITICAL_NEG_RE = re.compile(
    r"\b(?:no|not|den(?:y|ies|ied)|negative\s+for|without|rules?\s+out|ruled\s+out|full\s+code)\b[^,.;!?]{0,16}$",
    re.IGNORECASE,
)
_HISTORY_PHRASE_RE = re.compile(
    r"\b(?:past\s+medical\s+history\s*(?:of|:)?|history\s+of|PMH\s*:?|home\s+med(?:ication)?s?\s*:?|takes)\s*(?P<item>[^.;!?\n]+)",
    re.IGNORECASE,
)
_HISTORY_NEG_RE = re.compile(
    r"\b(?:no|not|den(?:y|ies|ied)|negative\s+for|without)\s*$",
    re.IGNORECASE,
)
_NON_PMH_TAKES_RE = re.compile(r"^\s*(?:\d+\s*(?:min|sec|hr|hour|day)|effect|place|care|time)\b", re.IGNORECASE)
_HISTORY_STOP_CLAUSE_RE = re.compile(
    r"\b(?:given|administered|gave|allergic|allergy|started|performed|bp|hr|spo2|rr|gcs|temp)\b",
    re.IGNORECASE,
)


def _normalize_age_unit(raw: str) -> str:
    low = raw.lower()
    if low.startswith(("m",)):
        return "months"
    if low.startswith(("d",)):
        return "days"
    if low.startswith(("w",)):
        return "weeks"
    return "years"


def _normalize_sex(raw: str) -> str:
    low = raw.lower()
    if low in {"m", "male", "man", "boy", "gentleman"}:
        return "male"
    if low in {"f", "female", "woman", "girl", "lady"}:
        return "female"
    return low


def _extract_patient(text: str, ner_entities: list[Entity], alerts: list[str]) -> dict[str, Any]:
    age: int | None = None
    age_unit: str | None = None
    sex: str | None = None
    weight: dict[str, Any] | None = None
    name: str | None = None
    patient_id: str | None = None

    m = _AGE_UNIT_RE.search(text)
    if m:
        val = int(m.group("value"))
        if 0 <= val <= 125:
            age = val
            age_unit = _normalize_age_unit(m.group("unit"))
    if age is None:
        m = _AGE_LABEL_RE.search(text)
        if m:
            val = int(m.group("value"))
            if 0 <= val <= 125:
                age = val
                age_unit = "years"
    if age is None:
        m = _AGE_COMPACT_RE.search(text)
        if m:
            val = int(m.group("value"))
            if 0 <= val <= 125:
                age = val
                age_unit = "years"
                sex = _normalize_sex(m.group("sex"))

    if sex is None:
        ms = _SEX_RE.search(text)
        if ms:
            sex = _normalize_sex(ms.group(1))

    mw = _WEIGHT_RE.search(text)
    if mw:
        # Exclude medication dose units / "kg" inside "mg/kg".
        prefix_char = text[mw.start("unit") - 1:mw.start("unit")] if mw.start("unit") > 0 else ""
        if prefix_char != "/":
            wval = float(mw.group("value"))
            wunit = "kg" if mw.group("unit").lower().startswith("k") else "lbs"
            if (wunit == "kg" and 0.3 <= wval <= 400) or (wunit == "lbs" and 1 <= wval <= 900):
                weight = {
                    "value": int(wval) if wval.is_integer() else wval,
                    "unit": wunit,
                }

    mn = _PATIENT_NAME_RE.search(text)
    if mn:
        name = mn.group("name").strip()
    mid = _PATIENT_ID_RE.search(text)
    if mid:
        patient_id = mid.group("id").strip()

    # Fallback to Hugging Face NER Age/Sex labels if rules missed them.
    for entity in ner_entities:
        label = entity.label.lower()
        if age is None and "age" in label:
            digits = re.search(r"\b(\d{1,3})\b", entity.text)
            if digits:
                val = int(digits.group(1))
                if 0 <= val <= 125:
                    age = val
                    age_unit = "months" if "month" in entity.text.lower() else "years"
        if sex is None and "sex" in label:
            ms = _SEX_RE.search(entity.text)
            if ms:
                sex = _normalize_sex(ms.group(1))

    has_allergy_alert = any(a.lower().startswith("allergy:") for a in alerts)
    if has_allergy_alert:
        allergy_status = "REPORTED"
    elif _NKDA_RE.search(text):
        allergy_status = "NKDA"
    else:
        allergy_status = "UNKNOWN"

    dob_match = re.search(r"\b(?:DOB|date\s+of\s+birth)\s*[:=]?\s*(\d{4}-\d{2}-\d{2}|\d{1,2}[/-]\d{1,2}[/-]\d{2,4})\b", text, re.IGNORECASE)
    lang_match = re.search(r"\b(?:language\s*[:=]\s*|speaks\s+)([A-Za-z]{3,20})\b", text, re.IGNORECASE)
    pregnancy_status: str | None = None
    if re.search(r"\b(?:not\s+pregnant|negative\s+pregnancy|non[-\s]?pregnant)\b", text, re.IGNORECASE):
        pregnancy_status = "not_pregnant"
    elif re.search(r"\b(?:pregnant|gravida|\bG\d+P\d+\b|\d+\s+weeks?\s+gestation)\b", text, re.IGNORECASE):
        pregnancy_status = "pregnant"

    return {
        "name": name,
        "patient_id": patient_id,
        "dob": dob_match.group(1) if dob_match else None,
        "age": age,
        "age_unit": age_unit,
        "sex": sex,
        "weight": weight,
        "pregnancy_status": pregnancy_status,
        "language": lang_match.group(1) if lang_match else None,
        "allergy_status": allergy_status,
    }


def _extract_incident(text: str) -> dict[str, Any]:
    inc_match = re.search(r"\b(?:CAD|incident|dispatch|run)\s*(?:#|number|id|no\.?)?\s*[:=]?\s*([A-Z0-9-]{3,24})\b", text, re.IGNORECASE)
    loc_match = re.search(r"\b(?:scene(?:\s+location)?|location)\s*[:=]\s*([^,.;!?\n]+)", text, re.IGNORECASE)
    eta_match = re.search(r"\bETA\s*(?:is|of|:)?\s*(\d{1,3}\s*(?:min(?:ute)?s?|hrs?|hours?)|[01]?\d:[0-5]\d(?:\s*(?:AM|PM))?)\b", text, re.IGNORECASE)
    priority: str | None = None
    if re.search(r"\b(?:lights\s+and\s+sirens|code\s*3|priority\s*1|emergent\s+transport)\b", text, re.IGNORECASE):
        priority = "EMERGENT"
    elif re.search(r"\b(?:code\s*2|priority\s*[23]|non[-\s]?emergent|routine\s+transport)\b", text, re.IGNORECASE):
        priority = "NON_EMERGENT"
    return {
        "incident_id": inc_match.group(1).strip() if inc_match else None,
        "location": loc_match.group(1).strip(" ,") if loc_match else None,
        "eta": eta_match.group(1).strip() if eta_match else None,
        "transport_priority": priority,
    }


def _extract_structured_allergies(alerts: list[str], events: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    structured: list[dict[str, Any]] = []
    for alert in alerts:
        if not alert.lower().startswith("allergy:"):
            continue
        raw = alert.split(":", 1)[1].strip()
        reaction_match = re.search(r"\(([^)]+)\)|\b(?:causes?|reaction[:\s]+)\s*([^,;]+)", raw, re.IGNORECASE)
        reaction = (reaction_match.group(1) or reaction_match.group(2)).strip() if reaction_match else None
        allergen = re.split(r"\(|\b(?:causes?|reaction)\b", raw, maxsplit=1, flags=re.IGNORECASE)[0].strip(" ,")
        severity = "SEVERE" if re.search(r"\b(?:anaphyla|severe|airway|angioedema)\b", raw, re.IGNORECASE) else ("MODERATE" if re.search(r"\b(?:hives|rash|urticaria|moderate)\b", raw, re.IGNORECASE) else "UNKNOWN")
        if allergen:
            structured.append({"allergen": allergen, "reaction": reaction, "severity": severity})

    conflicts: list[dict[str, Any]] = []
    for evt in events:
        if evt.get("event_type") != "medication_administration":
            continue
        if evt.get("status") in {"NOT_ADMINISTERED", "WITHHELD"}:
            continue
        med_name = str(evt.get("medication", {}).get("name") or "").lower()
        if not med_name:
            continue
        for item in structured:
            alg = item["allergen"].lower()
            if alg and (alg == med_name or alg in med_name or med_name in alg):
                conflicts.append({
                    "medication": med_name,
                    "allergen": item["allergen"],
                    "severity": item["severity"],
                    "event_id": evt.get("event_id"),
                })
    return structured, conflicts


def _extract_procedure_details(segment_text: str) -> dict[str, Any] | None:
    details: dict[str, Any] = {}
    gauge = re.search(r"\b(\d{2}\s*(?:G|gauge))\b", segment_text, re.IGNORECASE)
    if gauge:
        details["gauge"] = re.sub(r"\s+", "", gauge.group(1)).upper().replace("GAUGE", "G")
    site = re.search(r"\b((?:left|right|bilateral)\s+(?:AC|antecubital|EJ|external\s+jugular|hand|forearm|wrist|tibia|humerus|chest|arm|leg))\b", segment_text, re.IGNORECASE)
    if site:
        details["site"] = site.group(1)
    attempts = re.search(r"\b(\d+)\s+attempts?\b", segment_text, re.IGNORECASE)
    if attempts:
        details["attempts"] = int(attempts.group(1))
    shock = re.search(r"\b(\d{2,3})\s*(?:J|joules?)\b", segment_text, re.IGNORECASE)
    if shock:
        details["shock_energy_j"] = int(shock.group(1))
    if re.search(r"\bROSC\b", segment_text, re.IGNORECASE):
        details["rosc"] = not bool(re.search(r"\bno\s+ROSC\b", segment_text, re.IGNORECASE))
    tq_time = re.search(r"\btourniquet\s+(?:time\s*[:=]?\s*|applied\s+(?:at\s+)?)([01]?\d:[0-5]\d(?:\s*(?:AM|PM))?|\d{4}\s*hrs?)\b", segment_text, re.IGNORECASE)
    if tq_time:
        details["tourniquet_time"] = tq_time.group(1)
    return details or None


def _build_handover_summary(
    text: str,
    events: list[dict[str, Any]],
    observations: list[dict[str, Any]],
    vitals: list[dict[str, Any]],
    alerts: list[str],
    historical_context: list[str],
) -> dict[str, Any]:
    lpo = re.search(r"\b(?:last\s+(?:oral\s+intake|meal|ate|drank)|LPO)\s*(?:is|was|at|:)?\s*([^.;!?\n]+)", text, re.IGNORECASE)
    events_lead = re.search(r"\b(?:events?\s+leading(?:\s+up)?|mechanism(?:\s+of\s+injury)?|MOI)\s*(?:is|was|:)?\s*([^.;!?\n]+)", text, re.IGNORECASE)
    meds = [e["medication"]["name"] for e in events if e.get("event_type") == "medication_administration"]
    procs = [e["procedure"]["name"] for e in events if e.get("event_type") == "procedure"]
    present_obs = [o["observation"] for o in observations if o.get("status") == "PRESENT"]
    vital_strs = [f"{v['label']} {v['value']} {v['unit']}".strip() for v in vitals]
    return {
        "SAMPLE": {
            "symptoms": present_obs,
            "allergies": alerts,
            "medications": meds,
            "past_history": historical_context,
            "last_oral_intake": lpo.group(1).strip(" ,") if lpo else None,
            "events_leading_up": events_lead.group(1).strip(" ,") if events_lead else None,
        },
        "MIST": {
            "mechanism": events_lead.group(1).strip(" ,") if events_lead else None,
            "injuries_or_illness": present_obs,
            "signs_vitals": vital_strs,
            "treatments": meds + procs,
        },
    }


def _extract_chief_complaint(text: str) -> str | None:
    match = _CHIEF_COMPLAINT_RE.search(text) or _DEMOGRAPHIC_WITH_CC_RE.search(text)
    if not match:
        return None
    cc = match.group("cc").strip(" ,")
    return cc or None


def _extract_disposition(text: str) -> str | None:
    match = _DISPOSITION_RE.search(text)
    if not match:
        return None
    dest = match.group("dest").strip(" ,")
    return dest or None


def _extract_vitals(text: str, segments: list[ClinicalSegment] | None = None) -> list[dict[str, Any]]:
    def _time_for_pos(pos: int) -> str | None:
        if not segments:
            return None
        for seg in segments:
            if seg.start <= pos < seg.end:
                times = extract_times(seg.text)
                return times[0][0] if len(times) == 1 else None
        return None

    entries: list[tuple[int, dict[str, Any]]] = []
    for bp in _BP_RE.finditer(text):
        sys_v, dia_v = int(bp.group(1)), int(bp.group(2))
        if not (30 <= sys_v <= 300 and 20 <= dia_v <= 200 and sys_v > dia_v):
            continue
        item: dict[str, Any] = {
            "label": "BP",
            "value": f"{sys_v}/{dia_v}",
            "unit": "mmHg",
            "abnormal": sys_v >= 140 or sys_v <= 90 or dia_v >= 90 or dia_v <= 60,
        }
        vtime = _time_for_pos(bp.start())
        if vtime:
            item["time"] = vtime
        entries.append((bp.start(), item))

    for label, unit, pattern, is_valid, is_abnormal in _VITAL_RULES:
        for match in pattern.finditer(text):
            num = int(match.group(1))
            if not is_valid(num):
                continue
            item = {
                "label": label,
                "value": str(num),
                "unit": unit,
                "abnormal": is_abnormal(num),
            }
            vtime = _time_for_pos(match.start())
            if vtime:
                item["time"] = vtime
            entries.append((match.start(), item))

    for match in _TEMP_RE.finditer(text):
        val = float(match.group(1))
        scale = match.group(2).upper()
        if (scale == "C" and 25.0 <= val <= 45.0) or (scale == "F" and 77.0 <= val <= 113.0):
            abnormal = (val >= 38.0 or val < 36.0) if scale == "C" else (val >= 100.4 or val < 96.8)
            item = {
                "label": "Temp",
                "value": f"{val:g}",
                "unit": f"°{scale}",
                "abnormal": abnormal,
            }
            vtime = _time_for_pos(match.start())
            if vtime:
                item["time"] = vtime
            entries.append((match.start(), item))

    for match in _GLUCOSE_RE.finditer(text):
        val = float(match.group(1))
        raw_unit = (match.group(2) or "").lower()
        if raw_unit.startswith("mmol") or ("." in match.group(1) and val < 40 and not raw_unit):
            unit = "mmol/L"
            if not (0.5 <= val <= 55.0):
                continue
            abnormal = val < 3.9 or val > 11.1
        else:
            unit = "mg/dL"
            if not (10.0 <= val <= 1000.0):
                continue
            abnormal = val < 70 or val > 200
        item = {
            "label": "Glucose",
            "value": str(int(val)) if val.is_integer() else f"{val:g}",
            "unit": unit,
            "abnormal": abnormal,
        }
        vtime = _time_for_pos(match.start())
        if vtime:
            item["time"] = vtime
        entries.append((match.start(), item))

    for match in _PAIN_SCORE_RE.finditer(text):
        score = int(match.group(1))
        if 0 <= score <= 10:
            item = {
                "label": "Pain",
                "value": f"{score}/10",
                "unit": "NRS",
                "abnormal": score >= 7,
            }
            vtime = _time_for_pos(match.start())
            if vtime:
                item["time"] = vtime
            entries.append((match.start(), item))

    entries.sort(key=lambda pair: pair[0])
    return [item for _, item in entries]


def _extract_alerts(text: str) -> list[str]:
    alerts: list[str] = []
    for match in _ALLERGY_PHRASE_RE.finditer(text):
        prefix = text[max(0, match.start() - 28):match.start()]
        if _ALLERGY_NEG_RE.search(prefix):
            continue
        item = match.group("item").strip(" ,")
        if item:
            label = f"Allergy: {item}"
            if label not in alerts:
                alerts.append(label)
    for match in _ALLERGY_PREFIX_RE.finditer(text):
        prefix = text[max(0, match.start() - 28):match.start()]
        item = match.group("item").strip()
        if item.lower() in _ALLERGY_PREFIX_STOPLIST or _ALLERGY_NEG_RE.search(prefix):
            continue
        label = f"Allergy: {item}"
        if label not in alerts:
            alerts.append(label)
    for match in _CRITICAL_FLAG_RE.finditer(text):
        prefix = text[max(0, match.start() - 28):match.start()]
        if _CRITICAL_NEG_RE.search(prefix):
            continue
        flag = match.group(0).strip()
        if flag not in alerts:
            alerts.append(flag)
    return alerts


def _extract_historical_context(text: str) -> list[str]:
    items: list[str] = []
    for match in _HISTORY_PHRASE_RE.finditer(text):
        prefix = text[max(0, match.start() - 28):match.start()]
        if _HISTORY_NEG_RE.search(prefix):
            continue
        raw_chunk = match.group("item").strip(" ,")
        if match.group(0).lower().startswith("takes") and _NON_PMH_TAKES_RE.search(raw_chunk):
            continue
        for part in re.split(r",\s*|\band\b\s+", raw_chunk):
            cleaned = part.strip(" ,")
            if not cleaned or _HISTORY_STOP_CLAUSE_RE.search(cleaned):
                break
            if cleaned not in items:
                items.append(cleaned)
    return items


def _one_event_time(
    segment_text: str,
    include_missing_warning: bool = True,
) -> tuple[str | None, list[str]]:
    times = extract_times(segment_text)
    if len(times) == 1:
        return times[0][0], []
    if len(times) > 1:
        return None, ["AMBIGUOUS_EVENT_TIME"]
    return None, ["MISSING_EVENT_TIME"] if include_missing_warning else []


def _record_metadata(segments: list[ClinicalSegment]) -> dict[str, Any]:
    for segment in segments:
        if not _RECORD_START.search(segment.text):
            continue
        times = extract_times(segment.text)
        if len(times) == 1:
            return {
                "record_start_time": times[0][0],
                "source_text": segment.text,
                "source_start": segment.start,
                "source_end": segment.end,
                "warnings": [],
            }
        return {
            "record_start_time": None,
            "source_text": segment.text,
            "source_start": segment.start,
            "source_end": segment.end,
            "warnings": ["MISSING_RECORD_START_TIME"]
            if not times
            else ["AMBIGUOUS_RECORD_START_TIME"],
        }
    return {
        "record_start_time": None,
        "source_text": None,
        "source_start": None,
        "source_end": None,
        "warnings": [],
    }


def _medication_event(event: MedicationEvent, event_id: str) -> dict[str, Any]:
    dose = None
    if event.dose:
        dose = {
            "value": event.dose.value,
            "unit": event.dose.unit,
            "source_text": event.dose.text,
            "source_start": event.dose.start,
            "source_end": event.dose.end,
        }

    route = None
    if event.route:
        route = {
            "value": event.route.normalized or normalize_route(event.route.value),
            "source_text": event.route.value,
            "source_start": event.route.start,
            "source_end": event.route.end,
        }

    status = detect_status(event.segment)
    warnings = []
    if dose is None:
        warnings.append("MISSING_DOSE")
    if route is None:
        warnings.append("MISSING_ROUTE")
    if event.event_time is None:
        if len(extract_times(event.segment)) > 1:
            warnings.append("AMBIGUOUS_EVENT_TIME")
        else:
            warnings.append("MISSING_EVENT_TIME")
    if status == "UNCERTAIN":
        warnings.append("ADMINISTRATION_STATUS_UNCERTAIN")

    normalized_med_name = normalize_medication_name(event.name)
    return {
        "event_id": event_id,
        "event_type": "medication_administration",
        "event_time": event.event_time,
        "medication": {
            "name": normalized_med_name,
            "source_text": event.name,
            "source_start": event.name_start,
            "source_end": event.name_end,
        },
        "dose": dose,
        "route": route,
        "reason": _extract_reason(event.segment),
        "status": status,
        "source_text": event.segment,
        "source_start": event.segment_start,
        "source_end": event.segment_end,
        "warnings": warnings,
        "review_status": "PENDING",
    }


def _extract_reason(segment: str) -> str | None:
    match = _REASON.search(segment)
    if not match:
        return None
    reason = match.group("reason").strip()
    if re.match(r"^\d+\s*(?:min|sec|hr|hour|day)", reason, re.IGNORECASE):
        return None
    return reason or None


def _procedure_events(
    segment: ClinicalSegment,
    ner_procedures: list[Entity] | None = None,
) -> list[dict[str, Any]]:
    # Skip pure confirmation segments ("medic confirmed the wound dressing entry"),
    # but STILL extract when a segment explicitly states the procedure was performed AND confirmed.
    if _CONFIRMATION.search(segment.text) and not _PROCEDURE_PERFORMED.search(segment.text):
        return []

    matches = [
        (match.group(0), match.start(), match.end())
        for match in PROCEDURE_PATTERN.finditer(segment.text)
    ]
    oxygen_action = _OXYGEN_ACTION.search(segment.text)
    if oxygen_action:
        oxygen_start = oxygen_action.start("oxygen")
        oxygen_end = oxygen_action.end("oxygen")
        if not any(start <= oxygen_start and oxygen_end <= end for _, start, end in matches):
            matches.append(("oxygen", oxygen_start, oxygen_end))

    if ner_procedures:
        for ent in ner_procedures:
            if segment.start <= ent.start and ent.end <= segment.end:
                rel_s = ent.start - segment.start
                rel_e = ent.end - segment.start
                if not any(not (rel_e <= s or rel_s >= e) for _, s, e in matches):
                    if "oxygen saturation" not in ent.text.lower() and ent.text.strip().lower() not in {"ecg", "ekg"}:
                        matches.append((ent.text.strip(), rel_s, rel_e))

    if not matches:
        return []
    matches.sort(key=lambda item: item[1])
    event_time, warnings = _one_event_time(segment.text)
    detected_status = detect_status(segment.text)
    if detected_status == "ADMINISTERED":
        status = "PERFORMED"
    elif detected_status in {"NOT_ADMINISTERED", "WITHHELD", "PLANNED", "UNCERTAIN"}:
        status = detected_status
    elif _PROCEDURE_PERFORMED.search(segment.text):
        status = "PERFORMED"
    else:
        status = "NEEDS_REVIEW"

    events: list[dict[str, Any]] = []
    seen_spans: set[tuple[int, int]] = set()
    for name, name_start, name_end in matches:
        abs_span = (segment.start + name_start, segment.start + name_end)
        if abs_span in seen_spans:
            continue
        seen_spans.add(abs_span)

        flow_match = (
            _OXYGEN_FLOW_RATE.search(segment.text)
            if "oxygen" in name.lower()
            else None
        )
        procedure_warnings = warnings.copy()
        procedure: dict[str, Any] = {
            "name": name,
            "source_text": name,
            "source_start": abs_span[0],
            "source_end": abs_span[1],
        }
        if flow_match:
            flow_value = float(flow_match.group("value"))
            procedure["flow_rate"] = {
                "value": int(flow_value) if flow_value.is_integer() else flow_value,
                "unit": "L/min",
                "source_text": flow_match.group(0),
                "source_start": segment.start + flow_match.start(),
                "source_end": segment.start + flow_match.end(),
            }
        elif "oxygen" in name.lower():
            procedure_warnings.append("MISSING_OXYGEN_FLOW_RATE")
        proc_details = _extract_procedure_details(segment.text)
        if proc_details:
            procedure["details"] = proc_details
        events.append({
            "event_id": "",
            "event_type": "procedure",
            "event_time": event_time,
            "procedure": procedure,
            "status": status,
            "confirmation_time": None,
            "confirmation_source_text": None,
            "confirmation_source_start": None,
            "confirmation_source_end": None,
            "source_text": segment.text,
            "source_start": segment.start,
            "source_end": segment.end,
            "warnings": procedure_warnings,
            "review_status": "PENDING",
        })
    return events


def _observation_events(
    segment: ClinicalSegment,
    ner_symptoms: list[Entity] | None = None,
) -> list[dict[str, Any]]:
    if _CONFIRMATION.search(segment.text) and not _OBSERVATION_MENTION.search(segment.text):
        return []

    raw_mentions: list[tuple[str, int, int]] = [
        (match.group(0), match.start(), match.end())
        for match in _OBSERVATION_MENTION.finditer(segment.text)
    ]
    if ner_symptoms:
        for ent in ner_symptoms:
            if segment.start <= ent.start and ent.end <= segment.end:
                rel_s = ent.start - segment.start
                rel_e = ent.end - segment.start
                if not any(not (rel_e <= s or rel_s >= e) for _, s, e in raw_mentions):
                    raw_mentions.append((ent.text.strip(), rel_s, rel_e))

    if not raw_mentions:
        return []
    raw_mentions.sort(key=lambda item: item[1])

    events = []
    event_time, time_warnings = _one_event_time(
        segment.text,
        include_missing_warning=False,
    )
    for obs_text, m_start, m_end in raw_mentions:
        # Split on contrast conjunctions and commas so negation doesn't bleed across clauses.
        prefix = re.split(
            r"\b(?:but|however|although|reports?|reported|reporting|complains?|complained)\b|[,;]",
            segment.text[:m_start],
            flags=re.IGNORECASE,
        )[-1]
        # Re-include leading cue if immediately right before the symptom (e.g., "Patient denied pain")
        full_prefix = re.split(r"\b(?:but|however|although)\b|[,;]", segment.text[:m_start], flags=re.IGNORECASE)[-1]
        suffix = segment.text[m_end:m_end + 30]
        check_prefix = prefix if _OBSERVATION_NEGATION.search(prefix) or _OBSERVATION_UNCERTAINTY.search(prefix) else full_prefix
        if re.search(r"\b(?:reports?|reported|reporting|complains?|complained)\b", segment.text[max(0, m_start - 20):m_start], re.IGNORECASE):
            check_prefix = prefix

        if _DOUBLE_NEGATION_OBS.search(check_prefix):
            status = "PRESENT"
        elif _OBSERVATION_UNCERTAINTY.search(check_prefix) or suffix.lstrip().startswith("?"):
            status = "UNCERTAIN"
        elif (
            _OBSERVATION_NEGATION.search(check_prefix)
            or re.search(r"\b(?:is|was)\s+not\s+present\b", suffix, re.IGNORECASE)
        ):
            status = "NEGATED"
        else:
            status = "PRESENT"

        events.append({
            "observation_id": f"observation_{len(events) + 1:03d}",
            "event_type": "clinical_observation",
            "observation": obs_text,
            "status": status,
            "event_time": event_time,
            "source_text": segment.text,
            "source_start": segment.start,
            "source_end": segment.end,
            "observation_source_start": segment.start + m_start,
            "observation_source_end": segment.start + m_end,
            "warnings": time_warnings.copy(),
            "review_status": "PENDING",
        })
    return events


def _link_confirmations(
    events: list[dict[str, Any]],
    segments: list[ClinicalSegment],
) -> None:
    procedures = [event for event in events if event["event_type"] == "procedure"]
    for segment in segments:
        if not _CONFIRMATION.search(segment.text):
            continue
        seg_lower = segment.text.casefold()
        matches = []
        for event in procedures:
            proc_name = event["procedure"]["name"]
            # Avoid false confirmation matches like "oxygen saturation confirmed" -> "oxygen"
            # or substring "iv" inside "given".
            tokens = proc_name.split()
            if proc_name.lower() == "oxygen" and "oxygen saturation" in seg_lower:
                continue
            if all(re.search(rf"\b{re.escape(tok)}\b", segment.text, re.IGNORECASE) for tok in tokens):
                matches.append(event)
        if len(matches) != 1:
            if len(matches) > 1:
                for event in matches:
                    if "AMBIGUOUS_EVENT_REFERENCE" not in event["warnings"]:
                        event["warnings"].append("AMBIGUOUS_EVENT_REFERENCE")
            continue

        event = matches[0]
        event_time, warnings = _one_event_time(
            segment.text,
            include_missing_warning=False,
        )
        event["confirmation_time"] = event_time
        event["confirmation_source_text"] = segment.text
        event["confirmation_source_start"] = segment.start
        event["confirmation_source_end"] = segment.end
        for warning in warnings:
            if warning not in event["warnings"]:
                event["warnings"].append(warning)


def process_transcript(
    source_text: str,
    model_name: str = "d4data/biomedical-ner-all",
    use_ner: bool = True,
) -> dict[str, Any]:
    if not isinstance(source_text, str):
        raise TypeError("Transcript must be a string")

    # Work against the exact input so every emitted offset indexes source_text.
    text = source_text
    segments = segment_clinical_events(text)
    ner_entities: list[Entity] = []
    ner_used = False
    ner_fallback = False
    if use_ner and text.strip():
        try:
            ner_entities = NERExtractor(model_name).extract(text)
            ner_used = True
        except RuntimeError:
            # Rules remain usable in fully offline or model-unavailable environments.
            ner_entities = []
            ner_fallback = True

    ner_procedures = [
        ent for ent in ner_entities
        if any(k in ent.label.lower() for k in ("therapeutic_procedure", "diagnostic_procedure", "procedure"))
    ]
    ner_symptoms = [
        ent for ent in ner_entities
        if any(k in ent.label.lower() for k in ("sign_symptom", "symptom"))
    ]

    # Collect multi-label procedures across all segments (except pure confirmations).
    proc_candidates: list[tuple[int, dict[str, Any]]] = []
    proc_spans: list[tuple[int, int]] = []
    seen_proc_spans: set[tuple[int, int]] = set()
    for segment in segments:
        for event in _procedure_events(segment, ner_procedures=ner_procedures):
            ps = (event["procedure"]["source_start"], event["procedure"]["source_end"])
            if ps in seen_proc_spans:
                continue
            seen_proc_spans.add(ps)
            proc_spans.append(ps)
            proc_candidates.append((ps[0], event))

    medications = extract_medications(text, ner_entities, procedure_spans=proc_spans)
    doses = extract_doses(text)
    routes = extract_routes(text)
    times = extract_times(text)
    medication_segments = [
        segment
        for segment in segments
        if any(
            segment.start <= start and end <= segment.end
            for _, start, end in medications
        )
    ]
    linked_medications = link_medication_events(
        text,
        medications,
        doses,
        routes,
        times,
        segments=medication_segments,
    )

    candidates: list[tuple[int, dict[str, Any]]] = list(proc_candidates)
    for event in linked_medications:
        candidates.append((event.name_start, _medication_event(event, "")))

    candidates.sort(key=lambda item: item[0])
    events = []
    for index, (_, event) in enumerate(candidates, start=1):
        event["event_id"] = f"event_{index:03d}"
        events.append(event)

    _link_confirmations(events, segments)

    # Multi-label observations across all segments (fixes mixed clauses dropping symptoms).
    observations = []
    seen_obs_spans: set[tuple[int, int]] = set()
    for segment in segments:
        for observation in _observation_events(segment, ner_symptoms=ner_symptoms):
            os_span = (
                observation["observation_source_start"],
                observation["observation_source_end"],
            )
            if os_span in seen_obs_spans:
                continue
            seen_obs_spans.add(os_span)
            observation["observation_id"] = f"observation_{len(observations) + 1:03d}"
            observations.append(observation)

    alerts = _extract_alerts(text)
    patient = _extract_patient(text, ner_entities, alerts)
    incident = _extract_incident(text)
    allergies_structured, allergy_conflicts = _extract_structured_allergies(alerts, events)
    if allergy_conflicts:
        for conflict in allergy_conflicts:
            alerts.append(
                f"CRITICAL: Possible allergy conflict — {conflict['medication']} vs {conflict['allergen']}"
            )
    historical_context = _extract_historical_context(text)

    # Route NER Disease_disorder entities preceded by history cues into historical_context.
    for ent in ner_entities:
        if "disease" in ent.label.lower() or "disorder" in ent.label.lower():
            prefix = text[max(0, ent.start - 40):ent.start]
            if re.search(r"\b(?:history\s+of|pmh|known)\b", prefix, re.IGNORECASE):
                val = ent.text.strip()
                if val and not any(val.lower() in h.lower() for h in historical_context):
                    historical_context.append(val)

    vitals = _extract_vitals(text, segments)
    handover_summary = _build_handover_summary(text, events, observations, vitals, alerts, historical_context)

    return {
        "record_metadata": _record_metadata(segments),
        "patient": patient,
        "incident": incident,
        "chief_complaint": _extract_chief_complaint(text),
        "disposition": _extract_disposition(text),
        "source_text": text,
        "events": events,
        "observations": observations,
        "vitals": vitals,
        "alerts": alerts,
        "allergies_structured": allergies_structured,
        "allergy_medication_conflicts": allergy_conflicts,
        "historical_context": historical_context,
        "handover_summary": handover_summary,
        "processing_metadata": {
            "ner_requested": bool(use_ner),
            "ner_used": ner_used,
            "ner_fallback": ner_fallback,
            "model_name": model_name if use_ner else None,
        },
        "processing_status": "COMPLETED" if text.strip() else "NO_SOURCE_TEXT",
    }
