from __future__ import annotations

import re

NOT_PATTERNS = (
    r"\bdid\s+not\s+(?:administer|give|receive|perform|start|apply|place)\b",
    r"\bdidn['’]t\s+(?:administer|give|receive|perform|start|apply|place)\b",
    r"\bwas\s+not\s+(?:administered|given|performed|started|applied|placed|indicated)\b",
    r"\bwasn['’]t\s+(?:administered|given|performed|started|applied|placed)\b",
    r"\bwere\s+not\s+(?:administered|given|performed|started|applied|placed)\b",
    r"\bweren['’]t\s+(?:administered|given|performed|started|applied|placed)\b",
    r"\bdo\s+not\s+(?:administer|give|perform)\b",
    r"\bdon['’]t\s+(?:administer|give|perform)\b",
    r"\bnot\s+(?:given|administered|performed|indicated|started|applied|placed)\b",
    r"\bnever\s+(?:given|administered|performed|received)\b",
    r"\b(?:refused|declined|discontinued|stopped|cancell?ed|omitted|aborted|failed|unsuccessful|contraindicated)\b",
    r"\bno\s+(?:[a-z-]+\s+){0,2}(?:was\s+|were\s+)?(?:administered|given|performed|started)\b",
    r"\bunable\s+to\s+(?:administer|give|perform|intubate|obtain|establish)\b",
)

WITHHELD_PATTERNS = (
    r"(?<!not\s)\bwithheld\b",
    r"(?<!not\s)\bwithhold(?:ing)?\b",
    r"(?<!not\s)\bdeferred\b",
    r"(?<!not\s)\bheld\b",
)

PLANNED_PATTERNS = (
    r"\bplan(?:s|ned|ning)?\b",
    r"\bto\s+be\s+(?:administered|given|performed)\b",
    r"\bwill\s+(?:administer|give|perform)\b",
)

UNCERTAIN_PATTERNS = (
    r"\bmaybe\b",
    r"\bpossibly\b",
    r"\bprobably\b",
    r"\bunsure\b",
    r"(?<!not\s)\buncertain\b",
    r"\bmight\b",
    r"\bmay\s+have\b",
    r"\bif\s+(?:possible|needed)\b",
    r"\bnot\s+sure\s+(?:whether|if)\b",
    r"\bunable\s+to\s+confirm\b",
    r"\bunknown\s+(?:whether|if)\b",
    r"\bunclear\s+(?:whether|if)\b",
    r"\bstatus\s+is\s+unknown\b",
)

_COMPILED_NOT = tuple(re.compile(p) for p in NOT_PATTERNS)
_COMPILED_WITHHELD = tuple(re.compile(p) for p in WITHHELD_PATTERNS)
_COMPILED_PLANNED = tuple(re.compile(p) for p in PLANNED_PATTERNS)
_COMPILED_UNCERTAIN = tuple(re.compile(p) for p in UNCERTAIN_PATTERNS)
_COMPILED_ADMINISTERED = re.compile(r"\b(?:administered|gave|given|received|performed|completed)\b")
_LATER_OVERRIDE_ADMINISTERED = re.compile(
    r"\b(?:then|subsequently|actually|later)\b[^,.;!?]{0,24}\b(?:administered|gave|given|received|performed)\b"
)


def _matches(patterns: tuple[re.Pattern[str], ...], text: str) -> bool:
    return any(pattern.search(text) for pattern in patterns)


def detect_status(segment: str) -> str:
    lowered = segment.lower()

    # Handle self-corrections or progression like "planned, then administered" / "not given, actually given".
    if _LATER_OVERRIDE_ADMINISTERED.search(lowered) and not _matches(_COMPILED_UNCERTAIN, lowered):
        return "ADMINISTERED"

    if _matches(_COMPILED_UNCERTAIN, lowered):
        return "UNCERTAIN"

    if _matches(_COMPILED_WITHHELD, lowered):
        return "WITHHELD"

    if _matches(_COMPILED_NOT, lowered):
        return "NOT_ADMINISTERED"

    if _matches(_COMPILED_PLANNED, lowered):
        return "PLANNED"

    if _COMPILED_ADMINISTERED.search(lowered):
        return "ADMINISTERED"

    return "NEEDS_REVIEW"
