from __future__ import annotations

import re
from dataclasses import dataclass

from .ner_extractor import Entity


@dataclass(frozen=True)
class Dose:
    value: float | int
    unit: str
    text: str
    start: int
    end: int


@dataclass(frozen=True)
class Route:
    value: str
    normalized: str
    start: int
    end: int


DOSE_PATTERN = re.compile(
    r"(?<![\w])(\d+(?:\.\d+)?)\s*(mg|mcg|µg|ug|g|mL|ml|L|cc|units?|tablets?|tabs?)(?![\w])",
    re.IGNORECASE,
)

BRAND_STRENGTH_PATTERN = re.compile(
    r"\b(?:calpol|dolo|tylenol|crocin|panadol|aspirin|paracetamol|paracetomal|paracetomol|ibuprofen)\s+(\d{2,4})"
    r"(?!\s*(?:%|/|mmHg|bpm|:))(?=\s|$|[,.;!?])",
    re.IGNORECASE,
)


TIME_PATTERN = re.compile(
    r"(?<!\d)(?:(?:approximately|approx\.?)\s+)?"
    r"(?:\d{1,2}:\d{2}(?:\s*(?:AM|PM))?(?!\d)|\b(?:midnight|noon)\b)",
    re.IGNORECASE,
)


ROUTE_PATTERN = re.compile(
    r"\b("
    r"IVPB|IV|IO|IM|SC|IN|"
    r"intravenously|intravenous|"
    r"intraosseously|intraosseous|"
    r"intramuscularly|intramuscular|"
    r"subcutaneously|subcutaneous|"
    r"intradermally|intradermal|"
    r"intranasally|intranasal|"
    r"orally|oral|PO|"
    r"sublingually|sublingual|SL|"
    r"nebulized|inhaled|topical|rectal"
    r")\b",
    re.IGNORECASE,
)


COMMON_MEDICATIONS = (
    "morphine", "paracetamol", "acetaminophen", "aspirin", "ibuprofen",
    "adrenaline", "epinephrine", "naloxone", "nitroglycerin", "fentanyl",
    "ketamine", "midazolam", "ondansetron", "metoprolol", "amiodarone",
    "albuterol", "salbutamol", "insulin", "heparin", "furosemide",
    "dextrose", "lorazepam", "diazepam", "tranexamic acid", "ketorolac",
    "ceftriaxone", "diphenhydramine", "normal saline", "adenosine",
    "paracetomal", "paracetomol",
    "atropine", "lidocaine", "dopamine", "norepinephrine",
    "calpol", "dolo", "tylenol", "crocin", "panadol", "advil", "motrin",
    "brufen", "epipen", "narcan", "zofran", "ventolin", "lasix", "ativan",
    "valium", "txa",
)

MED_ACTION_PATTERN = re.compile(
    r"\b(?:administer(?:ed|ing)?|gave|give|given|plan(?:ned)?\s+to\s+administer|"
    r"withhold(?:ed)?|held)\b",
    re.IGNORECASE,
)


def _number(value: str) -> float | int:
    number = float(value)
    return int(number) if number.is_integer() else number


def extract_doses(text: str) -> list[Dose]:
    doses: list[Dose] = []
    occupied: list[tuple[int, int]] = []
    for match in DOSE_PATTERN.finditer(text):
        doses.append(Dose(
            value=_number(match.group(1)),
            unit=match.group(2),
            text=match.group(0),
            start=match.start(),
            end=match.end(),
        ))
        occupied.append((match.start(), match.end()))

    for match in BRAND_STRENGTH_PATTERN.finditer(text):
        s, e = match.start(1), match.end(1)
        if any(not (e <= os or s >= oe) for os, oe in occupied):
            continue
        doses.append(Dose(
            value=_number(match.group(1)),
            unit="mg",
            text=match.group(1),
            start=s,
            end=e,
        ))

    doses.sort(key=lambda d: d.start)
    return doses


def extract_routes(text: str) -> list[Route]:
    routes = []
    for match in ROUTE_PATTERN.finditer(text):
        routes.append(Route(
            value=match.group(1),
            normalized="",  # populated by normalizer
            start=match.start(),
            end=match.end(),
        ))
    return routes


def extract_times(text: str) -> list[tuple[str, int, int]]:
    matches = []
    for match in TIME_PATTERN.finditer(text):
        matches.append((match.group(0).strip(), match.start(), match.end()))
    return matches


_ALLERGY_OR_HISTORY_CONTEXT = re.compile(
    r"\b(?:allergic\s+to|allergy\s*(?:to|:)|history\s+of|pmh\b|home\s+med(?:ication)?s?[:\s]|takes)\s*[^,.;!?]*$",
    re.IGNORECASE,
)
_OXYGEN_THERAPY_CONTEXT = re.compile(
    r"\b(?:supplemental\s+oxygen|oxygen\s+(?:therapy|supply|support|administration)|"
    r"(?:administer(?:ed|ing)?|gave|give|given|start(?:ed|ing)?|provided|supplied)"
    r"\s+(?:the\s+)?oxygen)\b",
    re.IGNORECASE,
)


def extract_medications(text: str, ner_entities: list[Entity]) -> list[tuple[str, int, int]]:
    candidates: dict[tuple[int, int], str] = {}

    for entity in ner_entities:
        label = entity.label.lower()
        if any(token in label for token in ("med", "drug", "medicine", "chemical")):
            prefix = text[max(0, entity.start - 64):entity.start]
            context = text[max(0, entity.start - 32):min(len(text), entity.end + 48)]
            is_oxygen_therapy = (
                entity.text.strip().lower() == "oxygen"
                and _OXYGEN_THERAPY_CONTEXT.search(context) is not None
            )
            if not _ALLERGY_OR_HISTORY_CONTEXT.search(prefix) and not is_oxygen_therapy:
                candidates[(entity.start, entity.end)] = entity.text

    for medication in COMMON_MEDICATIONS:
        pattern = re.compile(rf"\b{re.escape(medication)}\b", re.IGNORECASE)
        for match in pattern.finditer(text):
            prefix = text[max(0, match.start() - 64):match.start()]
            if _ALLERGY_OR_HISTORY_CONTEXT.search(prefix):
                continue
            candidates[(match.start(), match.end())] = match.group(0)

    # Fall back to the first meaningful noun after an administration action.
    for action in MED_ACTION_PATTERN.finditer(text):
        tail = text[action.end():]
        match = re.match(r"^\s*(?:the\s+)?([A-Za-z][A-Za-z-]*)", tail)
        if match:
            word = match.group(1)
            start = action.end() + match.start(1)
            end = action.end() + match.end(1)
            if word.lower() not in {
                "a", "an", "the", "dose", "no", "not", "patient", "to", "oxygen",
                "at", "on", "in", "of", "for", "with", "by", "via", "after", "before",
            }:
                candidates.setdefault((start, end), word)

    return [(text[start:end], start, end) for start, end in sorted(candidates)]

