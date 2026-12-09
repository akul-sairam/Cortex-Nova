from __future__ import annotations

import re
from typing import Any

from .entity_linker import MedicationEvent, link_medication_events
from .event_segmenter import (
    ClinicalSegment,
    PROCEDURE_PATTERN,
    segment_clinical_events,
)
from .negation_detector import detect_status
from .ner_extractor import NERExtractor
from .normalizer import normalize_route
from .rule_extractor import (
    extract_doses,
    extract_medications,
    extract_relative_times,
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
    r"\b(?:performed|completed|done|carried\s+out|started|placed|established|"
    r"obtained|intubated|tubed|bagged|shocked|defibrillated|applied)\b",
    re.IGNORECASE,
)
_CONFIRMATION = re.compile(
    r"\b(?:confirm(?:ed|s|ing)|verif(?:y|ied|ies|ying)|validat(?:e|ed|es|ing))\b",
    re.IGNORECASE,
)
_OBSERVATION_MENTION = re.compile(
    r"\b(?:(?:severe|mild|moderate|persistent|intermittent|ongoing|acute)\s+)?"
    r"(?:shortness\s+of\s+breath|difficulty\s+breathing|respiratory\s+distress|"
    r"altered\s+mental\s+status|chest\s+pain|dizziness|weakness|nausea|vomiting|"
    r"diaphoresis|syncope|unresponsive|wheezing|cyanosis|bleeding|dyspnea|pain|fever)"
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

    rel_times = extract_relative_times(event.segment)
    relative_time_phrase = rel_times[0][0] if rel_times else None

    status = detect_status(event.segment)
    # EMS fluid shorthand: "Normal saline wide open" implies active administration unless negated
    if status == "NEEDS_REVIEW" and "wide open" in event.segment.lower():
        status = "ADMINISTERED"

    warnings = []
    if dose is None and "wide open" not in event.segment.lower():
        warnings.append("MISSING_DOSE")
    if route is None:
        warnings.append("MISSING_ROUTE")
    if event.event_time is None and relative_time_phrase is None:
        if len(extract_times(event.segment)) > 1:
            warnings.append("AMBIGUOUS_EVENT_TIME")
        warnings.append("MISSING_EVENT_TIME")
    if status == "UNCERTAIN":
        warnings.append("ADMINISTRATION_STATUS_UNCERTAIN")

    return {
        "event_id": event_id,
        "event_type": "medication_administration",
        "event_time": event.event_time,
        "relative_time_phrase": relative_time_phrase,
        "medication": {
            "name": event.name,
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


def _procedure_event(
    segment: ClinicalSegment,
    event_id: str,
) -> dict[str, Any] | None:
    match = PROCEDURE_PATTERN.search(segment.text)
    if not match:
        return None
    event_time, warnings = _one_event_time(segment.text)
    rel_times = extract_relative_times(segment.text)
    relative_time_phrase = rel_times[0][0] if rel_times else None
    if relative_time_phrase and "MISSING_EVENT_TIME" in warnings:
        warnings.remove("MISSING_EVENT_TIME")

    status = (
        "PERFORMED"
        if _PROCEDURE_PERFORMED.search(segment.text)
        else "NEEDS_REVIEW"
    )
    return {
        "event_id": event_id,
        "event_type": "procedure",
        "event_time": event_time,
        "relative_time_phrase": relative_time_phrase,
        "procedure": {
            "name": match.group(0),
            "source_text": match.group(0),
            "source_start": segment.start + match.start(),
            "source_end": segment.start + match.end(),
        },
        "status": status,
        "confirmation_time": None,
        "confirmation_source_text": None,
        "confirmation_source_start": None,
        "confirmation_source_end": None,
        "source_text": segment.text,
        "source_start": segment.start,
        "source_end": segment.end,
        "warnings": warnings,
        "review_status": "PENDING",
    }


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
            event = _procedure_event(segment, "")
            if event:
                candidates.append((segment.start, event))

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
        "processing_status": "COMPLETED" if text else "NO_SOURCE_TEXT",
    }
