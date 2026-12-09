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
    r"(?<![\w/.:])(\d+(?:\.\d+)?)\s*"
    r"(mg|mcg|µg|ug|mikes|mics|mic|micrograms|milligrams|g|gm|grams|mL|ml|milliliters|cc|units?|tablets?|tabs?|puffs?|sprays?|amps?|liters?|L|joules?|J)"
    r"(?![\w])",
    re.IGNORECASE,
)

# Secondary EMS pattern for unitless decimal doses directly preceding route/med (e.g. "0.4 sublingual nitro")
_UNITLESS_MED_DOSE_PATTERN = re.compile(
    r"(?<![\w/.:])(\d+(?:\.\d+)?)\s+"
    r"(?=(?:sublingual|oral|iv|im|io|intranasal|nebulized|nitro|nitroglycerin|epi|epinephrine|narcan|naloxone|aspirin|asa)\b)",
    re.IGNORECASE,
)


TIME_PATTERN = re.compile(
    r"(?<!\d)(?:(?:approximately|approx\.?)\s+)?"
    r"(?:\d{1,2}:\d{2}(?:\s*(?:AM|PM))?(?!\d)|\b(?:midnight|noon)\b)",
    re.IGNORECASE,
)

RELATIVE_TIME_PATTERN = re.compile(
    r"\b(?:\d+\s*(?:mins?|minutes?|secs?|seconds?|hrs?|hours?)\s*(?:ago|prior(?:\s+to\s+arrival)?)|"
    r"just\s+now|on\s+arrival|immediately)\b",
    re.IGNORECASE,
)


ROUTE_PATTERN = re.compile(
    r"\b("
    r"IVPB|IV\s+push|IVP|IV|IM|SC|IO|"
    r"intravenously|intravenous|"
    r"intramuscularly|intramuscular|"
    r"intraosseous|subcutaneously|subcutaneous|"
    r"intradermally|intradermal|"
    r"intranasal|nebulized|neb|"
    r"orally|oral|PO|by\s+mouth|chewed|"
    r"sublingual|SL|under\s+the\s+tongue|"
    r"inhaled|topical|rectal"
    r")\b",
    re.IGNORECASE,
)

# Uppercase-only 'IN' intranasal route so English preposition 'in' ("in left AC") never false-triggers
_UPPER_IN_ROUTE_PATTERN = re.compile(r"\b(IN)\b")


COMMON_MEDICATIONS = (
    "morphine", "paracetamol", "acetaminophen", "aspirin", "asa", "ibuprofen",
    "adrenaline", "epinephrine", "epi", "naloxone", "narcan", "nitroglycerin", "nitro",
    "fentanyl", "sublimaze", "ketamine", "midazolam", "versed", "ondansetron", "zofran",
    "metoprolol", "amiodarone", "amio", "atropine", "albuterol", "ventolin",
    "dextrose 50%", "dextrose", "d50", "toradol", "normal saline", "saline",
    "lactated ringers", "ringers",
)

MED_ACTION_PATTERN = re.compile(
    r"\b(?:administer(?:ed|ing)?|gave|give|given|plan(?:ned)?\s+to\s+administer|"
    r"withhold(?:ed)?|held|infused|bolused)\b",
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

    for match in _UNITLESS_MED_DOSE_PATTERN.finditer(text):
        s, e = match.start(1), match.end(1)
        if any(os_ <= s < oe or os_ < e <= oe for os_, oe in occupied):
            continue
        doses.append(Dose(
            value=_number(match.group(1)),
            unit="",
            text=match.group(1),
            start=s,
            end=e,
        ))
    doses.sort(key=lambda d: d.start)
    return doses


def extract_routes(text: str) -> list[Route]:
    routes: list[Route] = []
    seen_spans: set[tuple[int, int]] = set()
    for match in ROUTE_PATTERN.finditer(text):
        span = (match.start(), match.end())
        seen_spans.add(span)
        routes.append(Route(
            value=match.group(1),
            normalized="",  # populated by normalizer
            start=match.start(),
            end=match.end(),
        ))
    for match in _UPPER_IN_ROUTE_PATTERN.finditer(text):
        span = (match.start(), match.end())
        if span not in seen_spans:
            routes.append(Route(
                value=match.group(1),
                normalized="",
                start=match.start(),
                end=match.end(),
            ))
    routes.sort(key=lambda r: r.start)
    return routes


def extract_times(text: str) -> list[tuple[str, int, int]]:
    matches = []
    for match in TIME_PATTERN.finditer(text):
        matches.append((match.group(0).strip(), match.start(), match.end()))
    return matches


def extract_relative_times(text: str) -> list[tuple[str, int, int]]:
    matches = []
    for match in RELATIVE_TIME_PATTERN.finditer(text):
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

    # Case-sensitive uppercase NS for Normal Saline
    for match in re.finditer(r"\bNS\b", text):
        candidates[(match.start(), match.end())] = match.group(0)

    # Deduplicate overlapping spans (prefer longer span like "normal saline" over "saline")
    sorted_spans = sorted(candidates.keys(), key=lambda sp: (sp[0], -(sp[1] - sp[0])))
    filtered: dict[tuple[int, int], str] = {}
    for start, end in sorted_spans:
        if any(s <= start and end <= e for s, e in filtered):
            continue
        filtered[(start, end)] = candidates[(start, end)]

    # Fall back to the first meaningful noun after an administration action.
    for action in MED_ACTION_PATTERN.finditer(text):
        tail = text[action.end():]
        match = re.match(r"^\s*(?:the\s+)?([A-Za-z][A-Za-z-]*)", tail)
        if match:
            word = match.group(1)
            start = action.end() + match.start(1)
            end = action.end() + match.end(1)
            if word.lower() not in {"a", "an", "the", "dose", "no", "not", "patient", "to", "for", "at"}:
                if not any(s <= start and end <= e for s, e in filtered):
                    filtered.setdefault((start, end), word)

    return [(text[start:end], start, end) for start, end in sorted(filtered)]
