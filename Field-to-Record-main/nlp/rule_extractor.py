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
    r"(?<![\w])(\d+(?:\.\d+)?)\s*(mg|mcg|µg|ug|g|mL|ml|cc|units?|tablets?|tabs?)(?![\w])",
    re.IGNORECASE,
)


TIME_PATTERN = re.compile(
    r"(?<!\d)(?:(?:approximately|approx\.?)\s+)?"
    r"(?:\d{1,2}:\d{2}(?:\s*(?:AM|PM))?(?!\d)|\b(?:midnight|noon)\b)",
    re.IGNORECASE,
)


ROUTE_PATTERN = re.compile(
    r"\b("
    r"IVPB|IV|IM|SC|"
    r"intravenously|intravenous|"
    r"intramuscularly|intramuscular|"
    r"subcutaneously|subcutaneous|"
    r"intradermally|intradermal|"
    r"orally|oral|PO|"
    r"sublingual|SL|"
    r"inhaled|topical|rectal"
    r")\b",
    re.IGNORECASE,
)


COMMON_MEDICATIONS = (
    "morphine", "paracetamol", "acetaminophen", "aspirin", "ibuprofen",
    "adrenaline", "epinephrine", "naloxone", "nitroglycerin", "fentanyl",
    "ketamine", "midazolam", "ondansetron", "metoprolol", "amiodarone",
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
    doses = []
    for match in DOSE_PATTERN.finditer(text):
        doses.append(Dose(
            value=_number(match.group(1)),
            unit=match.group(2),
            text=match.group(0),
            start=match.start(),
            end=match.end(),
        ))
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


def extract_medications(text: str, ner_entities: list[Entity]) -> list[tuple[str, int, int]]:
    candidates: dict[tuple[int, int], str] = {}

    for entity in ner_entities:
        label = entity.label.lower()
        if any(token in label for token in ("med", "drug", "medicine", "chemical")):
            candidates[(entity.start, entity.end)] = entity.text

    for medication in COMMON_MEDICATIONS:
        pattern = re.compile(rf"\b{re.escape(medication)}\b", re.IGNORECASE)
        for match in pattern.finditer(text):
            candidates[(match.start(), match.end())] = match.group(0)

    # Fall back to the first meaningful noun after an administration action.
    for action in MED_ACTION_PATTERN.finditer(text):
        tail = text[action.end():]
        match = re.match(r"^\s*(?:the\s+)?([A-Za-z][A-Za-z-]*)", tail)
        if match:
            word = match.group(1)
            start = action.end() + match.start(1)
            end = action.end() + match.end(1)
            if word.lower() not in {"a", "an", "the", "dose", "no", "not", "patient", "to"}:
                candidates.setdefault((start, end), word)

    return [(text[start:end], start, end) for start, end in sorted(candidates)]

