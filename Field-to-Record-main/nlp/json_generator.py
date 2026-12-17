from __future__ import annotations

import re
from typing import Any

from .entity_linker import MedicationEvent, link_medication_events
from .event_segmenter import (
    ClinicalSegment,
    _OXYGEN_ACTION,
    PROCEDURE_PATTERN,
    segment_clinical_events,
)
from .negation_detector import detect_status
from .ner_extractor import NERExtractor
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
    r"started|obtained|established|applied|placed|initiated|provided|supplied)\b",
    re.IGNORECASE,
)
_OXYGEN_FLOW_RATE = re.compile(
    r"(?<![\w.])(?P<value>\d+(?:\.\d+)?)\s*"
    r"(?:L\s*(?:/\s*(?:min|minute)|per\s+minute)|LPM|"
    r"lit(?:er|re)s?\s+(?:per\s+)?minute)\b",
    re.IGNORECASE,
)
_CONFIRMATION = re.compile(
    r"\b(?:confirm(?:ed|s|ing)|verif(?:y|ied|ies|ying)|validat(?:e|ed|es|ing))\b",
    re.IGNORECASE,
)
_OBSERVATION_MENTION = re.compile(
    r"\b(?:(?:severe|mild|moderate|persistent|intermittent|ongoing)\s+)?"
    r"(?:shortness\s+of\s+breath|difficulty\s+breathing|"
    r"dizziness|weakness|nausea|pain|fever)"
    r"(?:(?:\s+(?:is|was)\s+(?:still\s+)?present)|"
    r"(?:\s+still\s+present)|(?:\s+(?:is|was)\s+not\s+present))?\b",
    re.IGNORECASE,
)
_OBSERVATION_NEGATION = re.compile(
    r"\b(?:no|not|den(?:y|ies|ied)|without)\b",
    re.IGNORECASE,
)
_OBSERVATION_UNCERTAINTY = re.compile(
    r"\b(?:maybe|possible|possibly|might|may|uncertain|unsure|not\s+sure|unclear)\b",
    re.IGNORECASE,
)


_BP_RE = re.compile(
    r"\b(?:BP|blood\s+pressure)\s*(?:is|of|:)?\s*(\d{2,3})\s*(?:/|over)\s*(\d{2,3})\b",
    re.IGNORECASE,
)
_VITAL_RULES = (
    ("HR", "bpm", re.compile(r"\b(?:HR|heart\s+rate|pulse)\s*(?:is|of|:)?\s*(\d{2,3})\b", re.IGNORECASE), lambda v: v >= 100 or v <= 50),
    ("SpO2", "%", re.compile(r"\b(?:SpO2|sp02|oxygen\s+saturation|O2\s+sat)\s*(?:is|of|:)?\s*(\d{2,3})\s*%?", re.IGNORECASE), lambda v: v < 94),
    ("RR", "/min", re.compile(r"\b(?:RR|respiratory\s+rate|respirations)\s*(?:is|of|:)?\s*(\d{1,2})\b", re.IGNORECASE), lambda v: v >= 22 or v <= 10),
    ("GCS", "/15", re.compile(r"\b(?:GCS|Glasgow(?:\s+Coma\s+Scale)?)\s*(?:is|of|:)?\s*(\d{1,2})\b", re.IGNORECASE), lambda v: v < 15),
    ("Glucose", "mg/dL", re.compile(r"\b(?:BG|BGL|blood\s+glucose|glucose)\s*(?:is|of|:)?\s*(\d{2,3})\b", re.IGNORECASE), lambda v: v < 70 or v > 200),
)
_ALLERGY_PHRASE_RE = re.compile(
    r"\b(?:allergic\s+to|allerg(?:y|ies)\s*(?:to|:))\s*(?P<item>[^,.;!?\n]+)",
    re.IGNORECASE,
)
_ALLERGY_PREFIX_RE = re.compile(
    r"\b(?P<item>[A-Za-z][A-Za-z0-9-]{2,24})\s+allergy\b",
    re.IGNORECASE,
)
_ALLERGY_NEG_RE = re.compile(r"\b(?:no\s+known(?:\s+drug)?|no|denies|negative)\s*$", re.IGNORECASE)
_CRITICAL_FLAG_RE = re.compile(r"\b(anaphylaxis|DNR|do\s+not\s+resuscitate)\b", re.IGNORECASE)
_HISTORY_PHRASE_RE = re.compile(
    r"\b(?:past\s+medical\s+history\s*(?:of|:)?|history\s+of|PMH\s*:?|home\s+med(?:ication)?s?\s*:?|takes)\s*(?P<item>[^,.;!?\n]+)",
    re.IGNORECASE,
)


def _extract_vitals(text: str) -> list[dict[str, Any]]:
    vitals: list[dict[str, Any]] = []
    bp = _BP_RE.search(text)
    if bp:
        sys_v, dia_v = int(bp.group(1)), int(bp.group(2))
        vitals.append({
            "label": "BP",
            "value": f"{sys_v}/{dia_v}",
            "unit": "mmHg",
            "abnormal": sys_v >= 140 or sys_v <= 90 or dia_v >= 90 or dia_v <= 60,
        })
    for label, unit, pattern, is_abnormal in _VITAL_RULES:
        match = pattern.search(text)
        if not match:
            continue
        num = int(match.group(1))
        vitals.append({
            "label": label,
            "value": str(num),
            "unit": unit,
            "abnormal": is_abnormal(num),
        })
    return vitals


def _extract_alerts(text: str) -> list[str]:
    alerts: list[str] = []
    for match in _ALLERGY_PHRASE_RE.finditer(text):
        prefix = text[max(0, match.start() - 24):match.start()]
        if _ALLERGY_NEG_RE.search(prefix):
            continue
        item = match.group("item").strip(" ,")
        if item:
            alerts.append(f"Allergy: {item}")
    for match in _ALLERGY_PREFIX_RE.finditer(text):
        prefix = text[max(0, match.start() - 24):match.start()]
        item = match.group("item").strip()
        if item.lower() in {"no", "known", "drug", "medication", "food"} or _ALLERGY_NEG_RE.search(prefix):
            continue
        label = f"Allergy: {item}"
        if label not in alerts:
            alerts.append(label)
    for match in _CRITICAL_FLAG_RE.finditer(text):
        flag = match.group(0).strip()
        if flag not in alerts:
            alerts.append(flag)
    return alerts


def _extract_historical_context(text: str) -> list[str]:
    items: list[str] = []
    for match in _HISTORY_PHRASE_RE.finditer(text):
        item = match.group("item").strip(" ,")
        if item and item not in items:
            items.append(item)
    return items


def _one_event_time(
    segment_text: str,
    include_missing_warning: bool = True,
) -> tuple[str | None, list[str]]:
    times = extract_times(segment_text)
    if len(times) == 1:
        return times[0][0], []
    if len(times) > 1:
        return None, ["AMBIGUOUS_EVENT_TIME", "MISSING_EVENT_TIME"]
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
            "value": normalize_route(event.route.value),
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
    return reason or None


def _procedure_events(
    segment: ClinicalSegment,
) -> list[dict[str, Any]]:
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
            matches.sort(key=lambda item: item[1])
    if not matches:
        return []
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
    for name, name_start, name_end in matches:
        flow_match = (
            _OXYGEN_FLOW_RATE.search(segment.text)
            if "oxygen" in name.lower()
            else None
        )
        procedure_warnings = warnings.copy()
        procedure: dict[str, Any] = {
            "name": name,
            "source_text": name,
            "source_start": segment.start + name_start,
            "source_end": segment.start + name_end,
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


def _observation_events(segment: ClinicalSegment) -> list[dict[str, Any]]:
    events = []
    event_time, time_warnings = _one_event_time(
        segment.text,
        include_missing_warning=False,
    )
    for match in _OBSERVATION_MENTION.finditer(segment.text):
        prefix = re.split(
            r"\b(?:but|however|although)\b",
            segment.text[:match.start()],
            flags=re.IGNORECASE,
        )[-1]
        suffix = segment.text[match.end():match.end() + 30]
        if _OBSERVATION_UNCERTAINTY.search(prefix):
            status = "UNCERTAIN"
        elif (
            _OBSERVATION_NEGATION.search(prefix)
            or re.search(r"\b(?:is|was)\s+not\s+present\b", suffix, re.IGNORECASE)
        ):
            status = "NEGATED"
        else:
            status = "PRESENT"

        events.append({
            "observation_id": f"observation_{len(events) + 1:03d}",
            "event_type": "clinical_observation",
            "observation": match.group(0),
            "status": status,
            "event_time": event_time,
            "source_text": segment.text,
            "source_start": segment.start,
            "source_end": segment.end,
            "observation_source_start": segment.start + match.start(),
            "observation_source_end": segment.start + match.end(),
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
        normalized_text = segment.text.casefold()
        matches = [
            event
            for event in procedures
            if all(
                token.casefold() in normalized_text
                for token in event["procedure"]["name"].split()
            )
        ]
        if len(matches) != 1:
            if len(matches) > 1:
                for event in matches:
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
    ner_entities = []
    if use_ner and text:
        try:
            ner_entities = NERExtractor(model_name).extract(text)
        except RuntimeError:
            # Rules remain usable in fully offline or model-unavailable environments.
            ner_entities = []

    medications = extract_medications(text, ner_entities)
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

    candidates: list[tuple[int, dict[str, Any]]] = []
    for event in linked_medications:
        candidates.append((event.segment_start, _medication_event(event, "")))
    for segment in segments:
        if segment.category == "PROCEDURE":
            for event in _procedure_events(segment):
                candidates.append((event["procedure"]["source_start"], event))

    candidates.sort(key=lambda item: item[0])
    events = []
    for index, (_, event) in enumerate(candidates, start=1):
        event["event_id"] = f"event_{index:03d}"
        events.append(event)

    _link_confirmations(events, segments)
    observations = []
    for segment in segments:
        if segment.category == "OBSERVATION":
            for observation in _observation_events(segment):
                observation["observation_id"] = (
                    f"observation_{len(observations) + 1:03d}"
                )
                observations.append(observation)

    return {
        "record_metadata": _record_metadata(segments),
        "source_text": text,
        "events": events,
        "observations": observations,
        "vitals": _extract_vitals(text),
        "alerts": _extract_alerts(text),
        "historical_context": _extract_historical_context(text),
        "processing_status": "COMPLETED" if text else "NO_SOURCE_TEXT",
    }
