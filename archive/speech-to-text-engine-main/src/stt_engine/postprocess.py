"""Lightweight offline post-processing and time/number normalization for ASR output."""

from __future__ import annotations

import re

_ONES = {
    "zero": 0,
    "one": 1,
    "two": 2,
    "three": 3,
    "four": 4,
    "five": 5,
    "six": 6,
    "seven": 7,
    "eight": 8,
    "nine": 9,
    "ten": 10,
    "eleven": 11,
    "twelve": 12,
    "thirteen": 13,
    "fourteen": 14,
    "fifteen": 15,
    "sixteen": 16,
    "seventeen": 17,
    "eighteen": 18,
    "nineteen": 19,
}

_TENS = {
    "twenty": 20,
    "thirty": 30,
    "forty": 40,
    "fifty": 50,
    "sixty": 60,
    "seventy": 70,
    "eighty": 80,
    "ninety": 90,
}

_AMPM_PAT = r"(a\.\s*m\.?|p\.\s*m\.?|am|pm)"
_HOUR_WORDS = "|".join(k for k, v in _ONES.items() if 1 <= v <= 12)
_DIGIT_WORDS = "|".join(k for k, v in _ONES.items() if 1 <= v <= 9)

# Spoken compound numbers 21-99: "thirty-five", "sixty six"
_COMPOUND_NUM_RE = re.compile(
    rf"\b({'|'.join(_TENS)})[-\s]+({_DIGIT_WORDS})\b",
    re.IGNORECASE,
)

# "<digit> hundred (and) <1..99>" (e.g., "three hundred twenty-five" -> "325")
_HUNDRED_PLUS_RE = re.compile(
    rf"\b({_DIGIT_WORDS})\s+hundred(?:\s+and)?\s+([1-9][0-9]?)\b",
    re.IGNORECASE,
)

# "<num> hundred" (e.g., "three hundred")
_HUNDRED_RE = re.compile(
    rf"\b({_DIGIT_WORDS})\s+hundred\b",
    re.IGNORECASE,
)

# Decimal numbers spoken aloud: "two point five", "point five"
_WORD_OR_DIGIT_PAT = rf"(?:\d+|{'|'.join(_ONES)})"
_DECIMAL_WORDS_RE = re.compile(
    rf"\b({_WORD_OR_DIGIT_PAT})\s+point\s+({_WORD_OR_DIGIT_PAT})\b",
    re.IGNORECASE,
)
_LEADING_POINT_RE = re.compile(
    rf"(?<!\w)point\s+({_WORD_OR_DIGIT_PAT})\b",
    re.IGNORECASE,
)

# Common Whisper non-speech artifacts
_ARTIFACT_RE = re.compile(
    r"\[(?:music|applause|laughter|blank[_\s]audio|inaudible|silence)\]"
    r"|\((?:music|applause|laughter|silence)\)",
    re.IGNORECASE,
)

# Medical units, blood pressure, and ages (longest compound units first)
_MED_UNIT_RE = (
    (re.compile(r"\bmicrograms?\s+(?:per\s+|/\s*)kilograms?\s+(?:per\s+|/\s*)minute\b", re.IGNORECASE), "mcg/kg/min"),
    (re.compile(r"\bmilligrams?\s+(?:per\s+|/\s*)kilograms?\b", re.IGNORECASE), "mg/kg"),
    (re.compile(r"\bmicrograms?\s+(?:per\s+|/\s*)kilograms?\b", re.IGNORECASE), "mcg/kg"),
    (re.compile(r"\bmillilit(?:er|re)s?\s+(?:per\s+|/\s*)kilograms?\b", re.IGNORECASE), "mL/kg"),
    (re.compile(r"\bmicrograms?\s+(?:per\s+|/\s*)minute\b", re.IGNORECASE), "mcg/min"),
    (re.compile(r"\bmilligrams?\s+(?:per\s+|/\s*)hour\b", re.IGNORECASE), "mg/hr"),
    (re.compile(r"\bmillilit(?:er|re)s?\s+(?:per\s+|/\s*)hour\b", re.IGNORECASE), "mL/hr"),
    (re.compile(r"\blit(?:er|re)s?\s+(?:per\s+|/\s*)minute\b", re.IGNORECASE), "L/min"),
    (re.compile(r"\b(?:milligrams?|mgs?)\b", re.IGNORECASE), "mg"),
    (re.compile(r"\b(?:micrograms?|mcgs?)\b", re.IGNORECASE), "mcg"),
    (re.compile(r"\b(?:millilit(?:er|re)s?|mils?)\b", re.IGNORECASE), "mL"),
    (re.compile(r"\b(\d+(?:\.\d+)?)\s+joules?\b", re.IGNORECASE), r"\1 J"),
)
_SPOKEN_ABBREV_RE = (
    (re.compile(r"\bS\s+P\s+O\s+2\b|\bsp\s*02\b", re.IGNORECASE), "SpO2"),
    (re.compile(r"\bE\s+C\s+G\b", re.IGNORECASE), "ECG"),
    (re.compile(r"\bE\s+K\s+G\b", re.IGNORECASE), "EKG"),
    (re.compile(r"\bB\s+V\s+M\b", re.IGNORECASE), "BVM"),
    (re.compile(r"\bC\s+P\s+R\b", re.IGNORECASE), "CPR"),
    (re.compile(r"\bG\s+C\s+S\b", re.IGNORECASE), "GCS"),
    (re.compile(r"\bA\s+E\s+D\b", re.IGNORECASE), "AED"),
    (re.compile(r"\bN\s+K\s+D\s+A\b", re.IGNORECASE), "NKDA"),
    (re.compile(r"\bD\s+N\s+R\b", re.IGNORECASE), "DNR"),
    (re.compile(r"\bT\s+X\s+A\b", re.IGNORECASE), "TXA"),
    (re.compile(r"\bR\s+O\s+S\s+C\b", re.IGNORECASE), "ROSC"),
    (re.compile(r"\b(left|right|bilateral)\s+A\s+C\b", re.IGNORECASE), r"\1 AC"),
    (re.compile(r"\b(\d{2})\s+gauge\b", re.IGNORECASE), r"\1G"),
    (re.compile(r"\b12\s+lead\b", re.IGNORECASE), "12-lead"),
)
_BP_NUM_WORD = rf"(?:\d{{2,3}}|one\s+(?:\d{{2}}|{'|'.join(_ONES)}|{'|'.join(_TENS)})|{'|'.join(_TENS)}|{'|'.join(_ONES)})"
_PHONETIC_BRAND_RE = (
    (re.compile(r"\bcall\s+pole\b|\bcal\s+pol\b", re.IGNORECASE), "Calpol"),
    (re.compile(r"\beco\s+sprin\b", re.IGNORECASE), "Ecosprin"),
    (re.compile(r"\bcombi\s+flam\b", re.IGNORECASE), "Combiflam"),
    (re.compile(r"\bduo\s+lin\b", re.IGNORECASE), "Duolin"),
    (re.compile(r"\bpan\s+d\b", re.IGNORECASE), "Pan-D"),
    (re.compile(r"\bnitro\s+stat\b", re.IGNORECASE), "Nitrostat"),
    (re.compile(r"\bdolo[-]?650\b", re.IGNORECASE), "Dolo 650"),
    (re.compile(r"\bcalpol[-]?650\b", re.IGNORECASE), "Calpol 650"),
    (re.compile(r"\bcalpol[-]?500\b", re.IGNORECASE), "Calpol 500"),
    (re.compile(r"\b([A-Za-z]+)\s+(one|two|three|four|five|six|seven|eight|nine)\s+(2[0-9]|3[0-9]|4[0-9]|5[0-9]|6[0-9]|7[0-9]|8[0-9]|9[0-9]|ten|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)\b", re.IGNORECASE), None),
)
_BRAND_NAMES_FOR_SPOKEN_STRENGTH = re.compile(
    r"\b(calpol|dolo|crocin|tylenol|panadol|ecosprin|disprin|augmentin|brufen|advil|motrin|voveran|sorbitrate|clopitab|plavix|pan|pantocid|lasix|zofran|emeset)\s+"
    r"(one|two|three|four|five|six|seven|eight|nine)\s+"
    r"(2[0-9]|3[0-9]|4[0-9]|5[0-9]|6[0-9]|7[0-9]|8[0-9]|9[0-9]|ten|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)\b",
    re.IGNORECASE,
)


def _brand_strength_sub(m: re.Match[str]) -> str:
    brand = m.group(1)
    h = _ONES[m.group(2).lower()] * 100
    tail_low = m.group(3).lower()
    if tail_low.isdigit():
        t = int(tail_low)
    elif tail_low in _TENS:
        t = _TENS[tail_low]
    else:
        t = _ONES.get(tail_low, 0)
    return f"{brand} {h + t}"


_SPOKEN_BP_RE = re.compile(
    rf"\b(B/?P|blood\s+pressure)\s+(?:is\s+|of\s+)?({_BP_NUM_WORD})\s+over\s+({_BP_NUM_WORD})\b",
    re.IGNORECASE,
)


def _parse_bp_value(raw: str) -> str:
    tokens = raw.lower().split()
    if len(tokens) == 1:
        tok = tokens[0]
        if tok.isdigit():
            return tok
        if tok in _TENS:
            return str(_TENS[tok])
        if tok in _ONES:
            return str(_ONES[tok])
        return raw
    if len(tokens) == 2 and tokens[0] == "one":
        second = tokens[1]
        if second.isdigit():
            return f"1{second}" if len(second) == 2 else str(100 + int(second))
        if second in _TENS:
            return str(100 + _TENS[second])
        if second in _ONES:
            return str(100 + _ONES[second])
    return raw
_SPOKEN_AGE_RE = re.compile(
    r"\b(\d{1,3})\s+years?\s+old\b",
    re.IGNORECASE,
)
_SPOKEN_SPO2_RE = re.compile(
    r"\b(SpO2|oxygen\s+saturation|O2\s+sats?|sats?)\s+(?:is\s+|of\s+)?(\d{2,3})(?!\s*%)\b",
    re.IGNORECASE,
)
_UNIT_NUMBER_WORD_RE = re.compile(
    rf"\b({'|'.join(_ONES)})\s+(mg/kg|mcg/kg/min|mcg/kg|mcg/min|mg/hr|mL/hr|mL/kg|mg|mcg|mL|L/min|LPM|units?|joules?|gauge)\b",
    re.IGNORECASE,
)

# Spoken hour words 1-12 before time indicators: "ten 24 AM", "eight 45 PM"
_SPOKEN_HOUR_MINS_RE = re.compile(
    rf"\b({_HOUR_WORDS})\s+([0-5][0-9])\s*{_AMPM_PAT}(?=\s|$|[,!?;:.])",
    re.IGNORECASE,
)

# "ten oh four AM" / "10 o 4 PM" / "10 oh 5 a.m."
_OH_MINUTE_TIME_RE = re.compile(
    rf"\b(1[0-2]|0?[1-9]|{_HOUR_WORDS})\s+(?:oh|o)\s+([1-9]|{_DIGIT_WORDS})\s*{_AMPM_PAT}(?=\s|$|[,!?;:.])",
    re.IGNORECASE,
)

# Split tens + ones in time: "10 20 4 AM" -> "10:24 AM"
_SPLIT_TIME_RE = re.compile(
    rf"\b(1[0-2]|0?[1-9])\s+(20|30|40|50)\s+([1-9])\s*{_AMPM_PAT}(?=\s|$|[,!?;:.])",
    re.IGNORECASE,
)

# Standard/variant times with minutes: 10.24 AM, 10-24 am, 10:24 a.m., 10 24 p. m.
_TIME_WITH_MINS_RE = re.compile(
    rf"(?<!:)\b(1[0-2]|0?[1-9])(?:[:.\-\s])([0-5][0-9])\s*{_AMPM_PAT}(?=\s|$|[,!?;:.])",
    re.IGNORECASE,
)

# Compact 3-4 digit times: 1024 AM, 430 PM
_COMPACT_TIME_RE = re.compile(
    rf"(?<!:)\b(1[0-2]|[1-9])([0-5][0-9])\s*{_AMPM_PAT}(?=\s|$|[,!?;:.])",
    re.IGNORECASE,
)

# Hour-only times: 4 p.m., 5 pm, 12 a. m., "four pm"
_HOUR_ONLY_TIME_RE = re.compile(
    rf"(?<!:)\b(1[0-2]|0?[1-9]|{_HOUR_WORDS})\s*{_AMPM_PAT}(?=\s|$|[,!?;:.])",
    re.IGNORECASE,
)

# "4 o'clock" / "four o'clock" (+ optional "in the morning/afternoon/evening")
_OCLOCK_RE = re.compile(
    rf"\b(1[0-2]|0?[1-9]|{_HOUR_WORDS})\s+o['’]?clock(?:\s+(in\s+the\s+(?:morning|afternoon|evening)|at\s+night))?\b",
    re.IGNORECASE,
)

# "4 in the morning" / "5 in the evening" / "9 at night"
_DAYPART_TIME_RE = re.compile(
    rf"\b(1[0-2]|0?[1-9]|{_HOUR_WORDS})(?::([0-5][0-9]))?\s+(in\s+the\s+(?:morning|afternoon|evening)|at\s+night)\b",
    re.IGNORECASE,
)


def _to_int(token: str) -> int:
    low = token.lower()
    return _ONES[low] if low in _ONES else int(token)


def _norm_ampm(raw: str) -> str:
    return "AM" if raw.lower().startswith("a") else "PM"


def _daypart_to_ampm(phrase: str) -> str:
    return "AM" if "morning" in phrase.lower() else "PM"


def normalize_transcript(text: str) -> str:
    """Normalize time formats, compound numbers, and punctuation spacing."""
    if not text:
        return ""

    out = _ARTIFACT_RE.sub("", text).strip()

    # 1. Compound spoken numbers (21-99) and hundreds ("three hundred twenty-five" -> "325")
    out = _COMPOUND_NUM_RE.sub(
        lambda m: str(_TENS[m.group(1).lower()] + _ONES[m.group(2).lower()]),
        out,
    )
    out = _HUNDRED_PLUS_RE.sub(
        lambda m: str(_ONES[m.group(1).lower()] * 100 + int(m.group(2))),
        out,
    )
    out = _HUNDRED_RE.sub(
        lambda m: str(_ONES[m.group(1).lower()] * 100),
        out,
    )
    out = _DECIMAL_WORDS_RE.sub(
        lambda m: f"{_to_int(m.group(1))}.{_to_int(m.group(2))}",
        out,
    )
    out = _LEADING_POINT_RE.sub(
        lambda m: f"0.{_to_int(m.group(1))}",
        out,
    )

    # 2. "ten oh four AM" / "10 o 5 pm" -> "10:04 AM"
    out = _OH_MINUTE_TIME_RE.sub(
        lambda m: f"{_to_int(m.group(1))}:0{_to_int(m.group(2))} {_norm_ampm(m.group(3))}",
        out,
    )

    # 3. "10 20 4 AM" -> "10:24 AM"
    out = _SPLIT_TIME_RE.sub(
        lambda m: f"{int(m.group(1))}:{int(m.group(2)) + int(m.group(3)):02d} {_norm_ampm(m.group(4))}",
        out,
    )

    # 4. Spoken hour + 2-digit minutes + AM/PM: "ten 24 AM" -> "10:24 AM"
    out = _SPOKEN_HOUR_MINS_RE.sub(
        lambda m: f"{_to_int(m.group(1))}:{m.group(2)} {_norm_ampm(m.group(3))}",
        out,
    )

    # 5. 10.24 AM / 10-24 am / 10 24 a. m. -> 10:24 AM
    out = _TIME_WITH_MINS_RE.sub(
        lambda m: f"{int(m.group(1))}:{m.group(2)} {_norm_ampm(m.group(3))}",
        out,
    )

    # 6. Compact 1024 AM / 430 pm -> 10:24 AM / 4:30 PM
    out = _COMPACT_TIME_RE.sub(
        lambda m: f"{int(m.group(1))}:{m.group(2)} {_norm_ampm(m.group(3))}",
        out,
    )

    # 7. Hour-only: 4 p.m. / 5 pm / four pm -> 4:00 PM / 5:00 PM
    out = _HOUR_ONLY_TIME_RE.sub(
        lambda m: f"{_to_int(m.group(1))}:00 {_norm_ampm(m.group(2))}",
        out,
    )

    # 8. "4 o'clock" / "four o'clock in the evening" -> "4:00" / "4:00 PM"
    def _oclock_sub(m: re.Match[str]) -> str:
        hr = _to_int(m.group(1))
        part = m.group(2)
        if part:
            return f"{hr}:00 {_daypart_to_ampm(part)}"
        return f"{hr}:00"

    out = _OCLOCK_RE.sub(_oclock_sub, out)

    # 9. "4 in the morning" / "5:30 in the evening" -> "4:00 AM" / "5:30 PM"
    def _daypart_sub(m: re.Match[str]) -> str:
        hr = _to_int(m.group(1))
        mins = m.group(2) or "00"
        return f"{hr}:{mins} {_daypart_to_ampm(m.group(3))}"

    out = _DAYPART_TIME_RE.sub(_daypart_sub, out)

    # 9b. Clinical ITN: spoken brands/strengths, abbreviations, units, BP, SpO2, and ages
    for brand_re, replacement in _PHONETIC_BRAND_RE:
        if replacement is not None:
            out = brand_re.sub(replacement, out)
    out = _BRAND_NAMES_FOR_SPOKEN_STRENGTH.sub(_brand_strength_sub, out)
    for abbrev_re, replacement in _SPOKEN_ABBREV_RE:
        out = abbrev_re.sub(replacement, out)
    for unit_re, replacement in _MED_UNIT_RE:
        out = unit_re.sub(replacement, out)

    def _unit_num_sub(m: re.Match[str]) -> str:
        num = _to_int(m.group(1))
        unit = m.group(2)
        if unit.lower().startswith("joule"):
            return f"{num} J"
        if unit.lower() == "gauge":
            return f"{num}G"
        return f"{num} {unit}"

    out = _UNIT_NUMBER_WORD_RE.sub(_unit_num_sub, out)
    out = _SPOKEN_BP_RE.sub(
        lambda m: f"{m.group(1)} {_parse_bp_value(m.group(2))}/{_parse_bp_value(m.group(3))}",
        out,
    )
    out = _SPOKEN_SPO2_RE.sub(lambda m: f"{m.group(1)} {m.group(2)}%", out)
    out = _SPOKEN_AGE_RE.sub(lambda m: f"{m.group(1)}-year-old", out)

    # 10. Clean up spacing around punctuation
    out = re.sub(r"\s+([,.!?;:])", r"\1", out)
    out = re.sub(r"\s{2,}", " ", out).strip()
    return out
