from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Literal

from .rule_extractor import COMMON_MEDICATIONS

EventCategory = Literal["MEDICATION", "PROCEDURE", "OBSERVATION", "OTHER"]


@dataclass(frozen=True)
class ClinicalSegment:
    segment_id: str
    category: EventCategory
    text: str
    start: int
    end: int


_SENTENCE_BOUNDARY = re.compile(
    r"(?<!\bDr)(?<!\bMr)(?<!\bMrs)(?<!\bMs)(?<!\be\.g)(?<!\bi\.e)(?<!\ba\.m)(?<!\bp\.m)"
    r"(?:(?<=[.!?])(?:\s+(?=[A-Za-z0-9])|(?=[A-Za-z]))|\r?\n+)"
)
_CLAUSE_BOUNDARY = re.compile(
    r";\s*|,(?!\d)\s*|\b(?:and|but|then)\b\s*",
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
    r"\b(?:"
    r"wound\s+dressing|dressing\s+change|pressure\s+(?:dressing|bandage)|wound\s+packing|wound\s+care|"
    r"hemostatic\s+gauze|combat\s+gauze|ace\s+wrap|ice\s+pack|cold\s+compress|"
    r"active\s+warming|warming\s+blanket|"
    r"sutur(?:e|es|ed|ing)|foley(?:\s+catheter)?|urinary\s+catheter|catheter(?:ization|\s+insertion)?|"
    r"cricothyrotomy|surgical\s+airway|supraglottic\s+airway|king\s+airway|i[-\s]?gel|LMA|"
    r"rapid\s+sequence\s+intubation|RSI|endotracheal\s+tube|ET\s+tube|intubat(?:ion|e|ed|ing)|"
    r"synchronized\s+cardioversion|cardioversion|transcutaneous\s+pacing|pacing|"
    r"defibrillat(?:ion|e|ed|ing)|shock\s+delivered|shocked|"
    r"bandag(?:e|ing)|traction\s+splint|splint(?:ed|ing)?|incision\s+and\s+drainage|"
    r"12[-\s]?lead\s+ECG|12[-\s]?lead\s+EKG|[345][-\s]?lead\s+(?:ECG|EKG|monitor)|ECG|EKG|telemetry|"
    r"cardiac\s+monitoring|waveform\s+capnography|capnography|EtCO2\s+monitoring|pulse\s+oximetry|"
    r"peripheral\s+IV|central\s+line|arterial\s+line|IV\s+access|IV\s+insertion|IO\s+access|IO\s+insertion|"
    r"(?:started|placed|established)\s+(?:a\s+|an\s+)?(?:\d{2}G\s+)?(?:IV\s+)?line|"
    r"NG\s+tube|OG\s+tube|"
    r"oxygen\s+(?:therapy|supply|support|administration)|supplemental\s+oxygen|"
    r"nasal\s+cannula|non[-\s]?rebreather(?:\s+mask)?|"
    r"bag[-\s]?valve[-\s]?mask|assisted\s+ventilations?|ventilated|bagged|BVM|"
    r"OPA|NPA|oropharyngeal\s+airway|nasopharyngeal\s+airway|"
    r"jaw\s+thrust|head[-\s]?tilt\s+chin[-\s]?lift|recovery\s+position|log\s+roll|"
    r"finger\s+thoracostomy|chest\s+tube|needle\s+decompression|chest\s+seal|pelvic\s+binder|"
    r"c[-\s]?spine(?:\s+immobilization)?|spinal\s+immobilization|backboard|"
    r"blood\s+glucose\s+check|glucose\s+checked|blood\s+sugar\s+check|fingerstick|"
    r"direct\s+pressure|bleeding\s+control|nebulizer(?:\s+treatment)?|"
    r"airway\s+suction|suction(?:ing|ed)|tourniquet|cervical\s+collar|"
    r"manual\s+compressions?|mechanical\s+compressions?|LUCAS|chest\s+compressions?|"
    r"lung\s+sounds?\s+(?:checked|auscultated)|auscultat(?:ion|ed)|manual\s+BP|"
    r"AED(?:\s+shock)?|CPR"
    r")\b",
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
_MED_ALTERNATION = "|".join(re.escape(m).replace(r"\ ", r"\s+") for m in sorted(COMMON_MEDICATIONS, key=len, reverse=True))
_MEDICATION = re.compile(
    rf"\b(?:medicat(?:ion|ions|ed)|drug(?:s)?|dose|{_MED_ALTERNATION})\b",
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
    r"|\b(?:severe\s+|mild\s+|moderate\s+)?(?:"
    r"chest\s+pain|abdominal\s+pain|back\s+pain|flank\s+pain|pain|"
    r"dizziness|nausea|vomiting|diarrhea|weakness|fever|headache|"
    r"shortness\s+of\s+breath|difficulty\s+breathing|dyspnea|dyspnoea|"
    r"diaphoresis|syncope|confusion|unresponsive|seizure|cough|"
    r"wheezing|stridor|rash|hives|angioedema|edema|bleeding|hemorrhage|"
    r"cyanosis|apnea|cardiac\s+arrest|palpitations|numbness"
    r")\b",
    re.IGNORECASE,
)
_EVENT_ACTION = re.compile(
    r"\b(?:administer(?:ed|s|ing)?|give|gave|given|withheld|withhold|held|planned|"
    r"refused|declined|deferred|discontinued|stopped|cancell?ed|omitted|aborted|"
    r"failed|unsuccessful|contraindicated|"
    r"perform(?:ed|s|ing)?|started|obtained|established|applied|placed|inserted|"
    r"suctioned|bagged|ventilated|shocked|"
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
    # Keep referential follow-up clauses attached to the event they modify
    # (e.g. "Ondansetron 4 mg was planned, but I am not sure whether it was administered.").
    if (
        right_category == "MEDICATION"
        and _MEDICATION.search(right) is None
        and re.search(r"\b(?:it|that|this|they|them)\b", right, re.IGNORECASE) is not None
    ):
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
    boundaries = list(_CLAUSE_BOUNDARY.finditer(text, start, end))
    clauses = []
    clause_start = start
    for idx, boundary in enumerate(boundaries):
        left_start, left_end = _trim_span(text, clause_start, boundary.start())
        next_end = boundaries[idx + 1].start() if idx + 1 < len(boundaries) else end
        right_start, right_end = _trim_span(text, boundary.end(), next_end)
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
