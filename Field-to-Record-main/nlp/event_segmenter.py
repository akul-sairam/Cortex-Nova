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
    r"sutur(?:e|es|ed|ing)|catheter(?:ization| insertion)?|"
    r"intubat(?:ion|e|ed|ing)|defibrillat(?:ion|e|ed|ing)|"
    r"bandag(?:e|ing)|splint(?:ed|ing)?|incision\s+and\s+drainage|"
    r"12[-\s]?lead\s+ECG|ECG|EKG|cardiac\s+monitoring|IV\s+access|"
    r"oxygen\s+(?:therapy|supply|support|administration)|supplemental\s+oxygen|"
    r"suctioning|tourniquet|cervical\s+collar|"
    r"CPR|procedure)\b",
    re.IGNORECASE,
)
_OXYGEN_ACTION = re.compile(
    r"\b(?:administer(?:ed|ing)?|give|gave|given|start(?:ed|ing)?|"
    r"provid(?:e|ed|ing)|suppl(?:y|ied|ying))\s+"
    r"(?:the\s+)?(?:supplemental\s+)?(?P<oxygen>oxygen)\b",
    re.IGNORECASE,
)
_OXYGEN_THERAPY = re.compile(
    r"\b(?:supplemental\s+oxygen|oxygen\s+(?:therapy|supply|support|administration))\b",
    re.IGNORECASE,
)
_MEDICATION = re.compile(
    r"\b(?:medicat(?:ion|ions|ed)|drug(?:s)?|dose|"
    r"morphine|paracetamol|paracetomal|paracetomol|acetaminophen|aspirin|ibuprofen|"
    r"adrenaline|epinephrine|naloxone|nitroglycerin|fentanyl|"
    r"ketamine|midazolam|ondansetron|metoprolol|amiodarone|"
    r"albuterol|salbutamol|insulin|heparin|furosemide|dextrose|"
    r"lorazepam|diazepam|tranexamic\s+acid|ketorolac|ceftriaxone|"
    r"diphenhydramine|normal\s+saline|adenosine|atropine|"
    r"lidocaine|dopamine|norepinephrine|"
    r"calpol|dolo|tylenol|crocin|panadol|advil|motrin|brufen|"
    r"epipen|narcan|zofran|ventolin|lasix|ativan|valium|txa)\b",
    re.IGNORECASE,
)
_MEDICATION_ACTION = re.compile(
    r"\b(?:administer(?:ed|s|ing)?|gave|give|given|withheld|withhold|held|planned)\b",
    re.IGNORECASE,
)
_OBSERVATION = re.compile(
    r"\b(?:patient|he|she|they)\s+(?:later\s+)?"
    r"(?:report(?:ed|s|ing)?|complain(?:ed|s|ing)?|"
    r"describ(?:ed|es|ing)|experienc(?:ed|es|ing)|den(?:y|ied|ies|ying))\b"
    r"|\b(?:severe\s+)?(?:pain|dizziness|nausea|weakness|"
    r"shortness\s+of\s+breath|difficulty\s+breathing|fever)\b",
    re.IGNORECASE,
)
_EVENT_ACTION = re.compile(
    r"\b(?:administer(?:ed|s|ing)?|give|gave|given|perform(?:ed|s|ing)?|"
    r"report(?:ed|s|ing)?|complain(?:ed|s|ing)?|confirm(?:ed|s|ing)|"
    r"verif(?:y|ied|ies|ying)|validat(?:e|ed|es|ing))\b",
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
    if _OXYGEN_ACTION.search(text) or _OXYGEN_THERAPY.search(text):
        return "PROCEDURE"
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
