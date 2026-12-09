from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Literal


EventCategory = Literal["MEDICATION", "PROCEDURE", "OBSERVATION", "OTHER"]


@dataclass(frozen=True)
class ClinicalSegment:
    segment_id: str
    category: EventCategory
    text: str
    start: int
    end: int


_SENTENCE_BOUNDARY = re.compile(r"(?<=[.!?])\s*(?=[A-Za-z])")
_CLAUSE_BOUNDARY = re.compile(
    r";\s*|,\s*|\b(?:and|but|then)\b\s*",
    re.IGNORECASE,
)
_RECORD_CONTEXT = re.compile(
    r"\b(?:record|patient\s+record)\b.{0,40}\b(?:start(?:s|ed|ing)?|begin(?:ning|began)?)\b"
    r"|\b(?:start(?:s|ed|ing)?|begin(?:ning|began)?)\b.{0,40}\b(?:record|patient\s+record)\b",
    re.IGNORECASE,
)

_CONFIRMATION = re.compile(
    r"\b(?:confirm(?:ed|s|ing)|verif(?:y|ied|ies|ying)|validat(?:e|ed|es|ing))\b",
    re.IGNORECASE,
)
PROCEDURE_PATTERN = re.compile(
    r"\b(?:wound\s+dressing|dressing\s+change|wound\s+care|"
    r"sutur(?:e|es|ed|ing)|catheter(?:ization|\s+insertion)?|"
    r"endotracheal\s+intubat(?:ion|e|ed|ing)|intubat(?:ion|e|ed|ing)|tubed|et\s+tube|"
    r"defibrillat(?:ion|e|ed|ing)|shocked|defib|"
    r"12[-\s]lead(?:\s+(?:ecg|ekg))?|(?:ecg|ekg)|"
    r"(?:started|placed|established)\s+(?:an?\s+)?(?:\d+\s*g(?:auge)?\s+)?iv|iv\s+access|"
    r"bag[-\s]valve[-\s]mask(?:\s+ventilation)?|bvm(?:\s+ventilation)?|bagged|"
    r"chest\s+compressions|lucas|cpr|"
    r"c[-\s]collar|c[-\s]spine|backboard|spinal\s+immobilization|"
    r"needle\s+thoracostomy|(?:needle|chest)\s+decomp(?:ression)?|"
    r"c[-\s]?pap|tourniquet|"
    r"bandag(?:e|ing)|splint(?:ed|ing)?|incision\s+and\s+drainage|"
    r"procedure)\b",
    re.IGNORECASE,
)
_MEDICATION = re.compile(
    r"\b(?:medicat(?:ion|ions|ed)|drug(?:s)?|dose|"
    r"morphine|paracetamol|acetaminophen|aspirin|asa|ibuprofen|"
    r"adrenaline|epinephrine|epi|naloxone|narcan|nitroglycerin|nitro|"
    r"fentanyl|sublimaze|ketamine|midazolam|versed|ondansetron|zofran|"
    r"metoprolol|amiodarone|amio|atropine|albuterol|ventolin|"
    r"dextrose(?:\s+50%)?|d50|toradol|normal\s+saline|saline|"
    r"lactated\s+ringer(?:'?s)?|ringers)\b|\bNS\b",
    re.IGNORECASE,
)
_MEDICATION_ACTION = re.compile(
    r"\b(?:administer(?:ed|s|ing)?|gave|give|given|withheld|withhold|held|planned|infused|bolused)\b",
    re.IGNORECASE,
)
_OBSERVATION = re.compile(
    r"\b(?:patient|he|she|they)\s+(?:later\s+)?"
    r"(?:report(?:ed|s|ing)?|complain(?:ed|s|ing)?|"
    r"describ(?:ed|es|ing)|experienc(?:ed|es|ing)|den(?:y|ied|ies|ying))\b"
    r"|\b(?:severe\s+|mild\s+|moderate\s+|acute\s+)?(?:chest\s+pain|pain|dizziness|nausea|vomiting|"
    r"weakness|shortness\s+of\s+breath|difficulty\s+breathing|respiratory\s+distress|dyspnea|"
    r"diaphoresis|syncope|unresponsive|altered\s+mental\s+status|wheezing|cyanosis|bleeding|fever)\b",
    re.IGNORECASE,
)
_EVENT_ACTION = re.compile(
    r"\b(?:administer(?:ed|s|ing)?|give|gave|given|perform(?:ed|s|ing)?|"
    r"report(?:ed|s|ing)?|complain(?:ed|s|ing)?|confirm(?:ed|s|ing)|"
    r"verif(?:y|ied|ies|ying)|validat(?:e|ed|es|ing)|"
    r"placed|established|completed|obtained|started|intubated|tubed|bagged|shocked|applied)\b",
    re.IGNORECASE,
)


def _trim_span(text: str, start: int, end: int) -> tuple[int, int]:
    while start < end and text[start].isspace():
        start += 1
    while end > start and text[end - 1].isspace():
        end -= 1
    return start, end


def _classify(text: str) -> EventCategory:
    if _CONFIRMATION.search(text):
        return "OTHER"
    if _MEDICATION.search(text):
        return "MEDICATION"
    if PROCEDURE_PATTERN.search(text):
        return "PROCEDURE"
    if _OBSERVATION.search(text):
        return "OBSERVATION"
    if _MEDICATION_ACTION.search(text):
        return "MEDICATION"
    return "OTHER"


def _should_split(left: str, right: str) -> bool:
    left_category = _classify(left)
    right_category = _classify(right)
    if left_category == "OTHER":
        return (
            _RECORD_CONTEXT.search(left) is not None
            and right_category != "OTHER"
        )
    if right_category == "OTHER" and not _CONFIRMATION.search(right):
        return False
    return (
        left_category != right_category
        or (
            _EVENT_ACTION.search(left) is not None
            and _EVENT_ACTION.search(right) is not None
        )
    )


def _sentence_spans(text: str) -> list[tuple[int, int]]:
    spans = []
    start = 0
    for boundary in _SENTENCE_BOUNDARY.finditer(text):
        spans.append((start, boundary.start()))
        start = boundary.end()
    spans.append((start, len(text)))
    return spans


def _split_clauses(text: str, start: int, end: int) -> list[tuple[int, int]]:
    clauses = []
    clause_start = start
    for boundary in _CLAUSE_BOUNDARY.finditer(text, start, end):
        left_start, left_end = _trim_span(text, clause_start, boundary.start())
        right_start, right_end = _trim_span(text, boundary.start(), end)
        if left_start < left_end and right_start < right_end:
            left = text[left_start:left_end]
            right = text[right_start:right_end]
            if _should_split(left, right):
                clauses.append((clause_start, boundary.start()))
                clause_start = boundary.start()
    clauses.append((clause_start, end))
    return clauses


def segment_clinical_events(text: str) -> list[ClinicalSegment]:
    """Split a transcript into source-preserving, heuristically classified segments."""
    if not isinstance(text, str):
        raise TypeError("Transcript must be a string")

    spans = []
    for sentence_start, sentence_end in _sentence_spans(text):
        spans.extend(_split_clauses(text, sentence_start, sentence_end))

    segments = []
    for start, end in spans:
        start, end = _trim_span(text, start, end)
        if start == end:
            continue
        segment_text = text[start:end]
        segments.append(
            ClinicalSegment(
                segment_id=f"segment_{len(segments) + 1:03d}",
                category=_classify(segment_text),
                text=segment_text,
                start=start,
                end=end,
            )
        )
    return segments
