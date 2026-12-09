
from __future__ import annotations

import re


NOT_PATTERNS = (
    r"\bdid\s+not\s+(?:administer|give|receive)\b",
    r"\bwas\s+not\s+(?:administered|given)\b",
    r"\bwere\s+not\s+(?:administered|given)\b",
    r"\bdo\s+not\s+(?:administer|give)\b",
    r"\bnot\s+given\b",
    r"\bnot\s+administered\b",
    r"\bno\s+(?:medication\s+)?(?:was\s+)?(?:administered|given)\b",
)

WITHHELD_PATTERNS = (
    r"\bwithheld\b",
    r"\bwithhold(?:ing)?\b",
)

PLANNED_PATTERNS = (
    r"\bplan(?:s|ned|ning)?\b",
    r"\bto\s+be\s+(?:administered|given)\b",
    r"\bwill\s+(?:administer|give)\b",
)

UNCERTAIN_PATTERNS = (
    r"\bmaybe\b",
    r"\bpossibly\b",
    r"\buncertain\b",
    r"\bif\s+(?:possible|needed)\b",
    r"\bnot\s+sure\s+whether\b",
    r"\bnot\s+sure\s+if\b",
    r"\bunable\s+to\s+confirm\b",
    r"\bunknown\s+whether\b",
    r"\bunclear\s+whether\b",
    r"\bunclear\s+if\b",
    r"\bstatus\s+is\s+unknown\b",
)


def _matches(patterns: tuple[str, ...], text: str) -> bool:
    return any(re.search(pattern, text) for pattern in patterns)


def detect_status(segment: str) -> str:
    lowered = segment.lower()

    if _matches(UNCERTAIN_PATTERNS, lowered):
        return "UNCERTAIN"

    if _matches(WITHHELD_PATTERNS, lowered):
        return "WITHHELD"

    if _matches(NOT_PATTERNS, lowered):
        return "NOT_ADMINISTERED"

    if _matches(PLANNED_PATTERNS, lowered):
        return "PLANNED"

    if re.search(
        r"\b(?:administered|gave|given|received|infused|bolused)\b",
        lowered,
    ):
        return "ADMINISTERED"

    return "NEEDS_REVIEW"
