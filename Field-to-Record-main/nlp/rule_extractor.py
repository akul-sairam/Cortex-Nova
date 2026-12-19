from __future__ import annotations

import re
from dataclasses import dataclass

from .ner_extractor import Entity
from .normalizer import (
    COMBO_BRAND_MAP,
    SINGLE_BRAND_MAP,
    get_brand_entry,
    normalize_route,
    normalize_unit,
)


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
    r"(?<![\w.])((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)\s*"
    r"(mcg/kg/min|mg/kg|mcg/kg|mL/kg|ml/kg|units/kg|mcg/min|mg/hr|mL/hr|ml/hr|units/hr|gtt/min|"
    r"mg|mcg|µg|ug|g|mL|ml|L|cc|IU|mEq|mmol|units?|tablets?|tabs?|puffs?|sprays?|drops?|patch(?:es)?)(?![\w])",
    re.IGNORECASE,
)

_ALL_BRAND_STRENGTH_TERMS = sorted(
    {
        *(k for k in SINGLE_BRAND_MAP),
        *(k for k in COMBO_BRAND_MAP),
        "aspirin", "paracetamol", "paracetomal", "paracetomol", "parasetamol", "ibuprofen",
    },
    key=len,
    reverse=True,
)
_BRAND_STRENGTH_ALT = "|".join(re.escape(t).replace(r"\ ", r"\s+") for t in _ALL_BRAND_STRENGTH_TERMS)
BRAND_STRENGTH_PATTERN = re.compile(
    rf"\b(?:{_BRAND_STRENGTH_ALT})[-\s]?(\d{{2,4}}(?:\.\d+)?)"
    r"(?!\s*(?:%|/|mmHg|bpm|:|min(?:ute)?s?|hrs?|hours?|sec(?:ond)?s?|days?|wk|weeks?|mo|months?|y/?o|years?))(?=\s|$|[,.;!?])",
    re.IGNORECASE,
)

TIME_PATTERN = re.compile(
    r"(?<!\d)(?:(?:approximately|approx\.?)\s+)?"
    r"(?:"
    r"(?:[01]?\d|2[0-3]):[0-5]\d(?:\s*(?:a\.m\.|p\.m\.|AM|PM)(?!\w))?(?!\d)"
    r"|(?:1[0-2]|0?[1-9])\s*(?:a\.m\.|p\.m\.|AM|PM)\b"
    r"|(?:[01]\d|2[0-3])[0-5]\d\s*(?:hrs?|hours?)\b"
    r"|\b(?:midnight|noon)\b"
    r")",
    re.IGNORECASE,
)

ROUTE_PATTERN = re.compile(
    r"\b("
    r"IVPB|IVP|IV\s+push|IV|IO|IM|SC|SQ|subQ|ID|PO|SL|NG|OG|PR|ETT|ET|MDI|neb|"
    r"p\.o\.?|i\.v\.?|i\.m\.?|s\.c\.?|s\.l\.?|i\.o\.?|i\.n\.?|"
    r"intravenously|intravenous|"
    r"intraosseously|intraosseous|"
    r"intramuscularly|intramuscular|"
    r"subcutaneously|subcutaneous|"
    r"intradermally|intradermal|"
    r"intranasally|intranasal|"
    r"orally|oral|"
    r"sublingually|sublingual|"
    r"nebulized|nebulised|inhaled|topical|transdermal|rectal|buccal"
    r")\b",
    re.IGNORECASE,
)

# Case-sensitive uppercase "IN" route only when not acting as the English preposition "in".
_UPPERCASE_IN_ROUTE = re.compile(r"(?<![A-Za-z])IN(?![A-Za-z])")
_IN_PREPOSITION_FOLLOW = re.compile(
    r"^\s+(?:the|a|an|this|that|left|right|both|chest|abdomen|back|arm|leg|head|neck|ambulance|scene|field|room)\b",
    re.IGNORECASE,
)

COMMON_MEDICATIONS = (
    "morphine", "hydromorphone", "paracetamol", "acetaminophen", "aspirin", "ibuprofen",
    "adrenaline", "epinephrine", "ephedrine", "noradrenaline", "norepinephrine",
    "naloxone", "nitroglycerin", "fentanyl", "sufentanil", "alfentanil",
    "ketamine", "midazolam", "ondansetron", "metoprolol", "amiodarone",
    "albuterol", "salbutamol", "insulin", "heparin", "furosemide",
    "dextrose", "oral glucose", "lorazepam", "diazepam", "tranexamic acid",
    "ketorolac", "ceftriaxone", "cefepime", "diphenhydramine", "normal saline",
    "lactated ringer's", "lactated ringers", "adenosine", "atropine",
    "lidocaine", "lignocaine", "bupivacaine", "dopamine", "dobutamine",
    "glucagon", "magnesium sulfate", "magnesium", "calcium", "sodium bicarbonate",
    "dexamethasone", "etomidate", "propofol", "rocuronium", "succinylcholine",
    "haloperidol", "ipratropium", "clopidogrel", "warfarin", "hydralazine",
    "hydroxyzine", "pantoprazole", "omeprazole", "metoclopramide", "promethazine",
    "enoxaparin", "labetalol", "azithromycin", "hydrocortisone",
    "methylprednisolone", "activated charcoal", "duoneb",
    "paracetomal", "paracetomol", "parasetamol", "parasetamole", "acetaminofen",
    "ondansatron", "ondansetran", "ondensetron", "ondansetrin",
    "fentanil", "fentanol", "fentenyl", "fentnal",
    "ibuprofin", "ibuproffen", "epinefrin", "epinphrine", "epinephrin",
    "epineferine", "naloxon", "naloxene", "ketamin", "ketameen",
    "midazolm", "midazolan", "amiodaron", "amioderone", "furosemid",
    "frusemide", "lorazapam", "diazapam", "salbutmol", "albutrol",
    "lidocain", "lidocane", "atropin", "adenosin", "dopamin",
    "ceftriaxon", "ketorolack", "diphenhydramin", "nitroglycerine",
    "metaprolol", "metropolol", "metoclopramid", "enoxaperin",
    "azithromicin", "hydrocortison", "dexamethason", "succinylcholin",
    "rocuronum", "propafol", "etomidat", "haloperidal", "ipratropum", "clopidogral",
    "calpol", "dolo", "tylenol", "crocin", "panadol", "advil", "motrin",
    "brufen", "epipen", "narcan", "zofran", "ventolin", "lasix", "ativan",
    "valium", "txa",
    *sorted(k for k in SINGLE_BRAND_MAP if not any(ch.isdigit() for ch in k)),
    *sorted(k for k in COMBO_BRAND_MAP if not any(ch.isdigit() for ch in k)),
)

MED_ACTION_PATTERN = re.compile(
    r"\b(?:administer(?:ed|ing)?|gave|give|given|plan(?:ned)?\s+to\s+administer|"
    r"withh(?:e|o)ld(?:ing)?|held|received|ordered|started|pushed|bolused|infusing|applied|took|taken)\b",
    re.IGNORECASE,
)

# INN pharmaceutical stem matcher catches unlisted drugs when paired with dose/route/action context.
_DRUG_SUFFIX_PATTERN = re.compile(
    r"\b([A-Za-z]{4,}(?:caine|[oi]lol|pam|lam|pril|sartan|mycin|cillin|cycline|"
    r"zole|tidine|setron|parin|terol|profen|statin|mab|vaptan|gliptin))\b",
    re.IGNORECASE,
)
_CLINICAL_SLOT_PATTERN = re.compile(
    r"\b(?:mg/kg|mcg/kg|mcg/min|mg|mcg|µg|ug|mL|ml|units?|tablets?|tabs?|"
    r"IV|IO|IM|SC|SQ|PO|SL|IN|administered|gave|given|pushed|infusing|withheld|held)\b",
)

_FALLBACK_STOPLIST = {
    "a", "an", "the", "dose", "no", "not", "patient", "him", "her", "them",
    "to", "oxygen", "supplemental", "at", "on", "in", "of", "for", "with",
    "by", "via", "after", "before", "iv", "io", "im", "sc", "po", "sl",
    "fluid", "fluids", "pressure", "cpr", "care", "support", "therapy",
    "supply", "dressing", "monitoring", "ecg", "ekg", "intubation", "splint",
    "tourniquet", "suctioning", "collar", "catheter", "cardiac", "continuous",
    "direct", "wound", "spinal", "cervical", "oral", "nasal", "non",
    "bag", "bvm", "aed", "needle", "chest", "pelvic", "blood", "pulse",
    "active", "high", "low", "slow", "rapid", "normal", "severe", "mild",
    "moderate", "another", "additional", "repeat", "same", "first", "second",
    "approximately", "approx", "stat", "slowly", "rapidly", "bolus",
    "immediately", "now", "again", "cooling", "ice", "verbal", "line",
}


def _number(value: str) -> float | int:
    number = float(value.replace(",", ""))
    return int(number) if number.is_integer() else number


def extract_doses(text: str) -> list[Dose]:
    doses: list[Dose] = []
    occupied: list[tuple[int, int]] = []
    for match in DOSE_PATTERN.finditer(text):
        doses.append(Dose(
            value=_number(match.group(1)),
            unit=normalize_unit(match.group(2)),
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
    routes: list[Route] = []
    occupied: list[tuple[int, int]] = []
    for match in ROUTE_PATTERN.finditer(text):
        val = match.group(1)
        routes.append(Route(
            value=val,
            normalized=normalize_route(val),
            start=match.start(),
            end=match.end(),
        ))
        occupied.append((match.start(), match.end()))

    for match in _UPPERCASE_IN_ROUTE.finditer(text):
        s, e = match.start(), match.end()
        if any(not (e <= os or s >= oe) for os, oe in occupied):
            continue
        if _IN_PREPOSITION_FOLLOW.search(text[e:e + 24]):
            continue
        prefix = text[max(0, s - 24):s]
        if re.search(r"\b(?:mg|mcg|mL|ml|units?|g|dose|naloxone|narcan|midazolam|fentanyl|ketamine)\s+$", prefix, re.IGNORECASE):
            routes.append(Route(
                value="IN",
                normalized="intranasal",
                start=s,
                end=e,
            ))

    routes.sort(key=lambda r: r.start)
    return routes


def extract_times(text: str) -> list[tuple[str, int, int]]:
    matches = []
    for match in TIME_PATTERN.finditer(text):
        matches.append((match.group(0).strip(), match.start(), match.end()))
    return matches


_ALLERGY_OR_HISTORY_CONTEXT = re.compile(
    r"\b(?:allergic\s+to|allergy\s*(?:to|:)|history\s+of|pmh\b|home\s+med(?:ication)?s?[:\s]|takes)"
    r"\s*(?:(?!\b(?:and|but|then|however)\b)[^,.;!?])*$",
    re.IGNORECASE,
)
_SUFFIX_ALLERGY = re.compile(r"^\s+allergy\b", re.IGNORECASE)
_OXYGEN_THERAPY_CONTEXT = re.compile(
    r"\b(?:supplemental\s+oxygen|oxygen\s+(?:therapy|supply|support|administration)|"
    r"(?:administer(?:ed|ing)?|gave|give|given|start(?:ed|ing)?|provided|supplied)"
    r"\s+(?:the\s+)?oxygen)\b",
    re.IGNORECASE,
)


def _dedupe_longest_spans(spans: dict[tuple[int, int], str]) -> list[tuple[str, int, int]]:
    """Keep longest non-overlapping span when multiple matchers hit the same phrase."""
    ordered = sorted(spans.items(), key=lambda kv: (-(kv[0][1] - kv[0][0]), kv[0][0]))
    kept: list[tuple[tuple[int, int], str]] = []
    for (s, e), label in ordered:
        if any(not (e <= ks or s >= ke) for (ks, ke), _ in kept):
            continue
        kept.append(((s, e), label))
    kept.sort(key=lambda item: item[0][0])
    return [(label, s, e) for (s, e), label in kept]


def extract_medications(
    text: str,
    ner_entities: list[Entity],
    procedure_spans: list[tuple[int, int]] | None = None,
) -> list[tuple[str, int, int]]:
    candidates: dict[tuple[int, int], str] = {}
    proc_spans = procedure_spans or []

    for entity in ner_entities:
        label = entity.label.lower()
        if any(token in label for token in ("med", "drug", "medicine", "chemical")):
            ent_text = entity.text.strip().lower()
            prefix = text[max(0, entity.start - 64):entity.start]
            suffix = text[entity.end:min(len(text), entity.end + 16)]
            context = text[max(0, entity.start - 32):min(len(text), entity.end + 48)]
            is_oxygen_therapy = (
                ent_text == "oxygen"
                and _OXYGEN_THERAPY_CONTEXT.search(context) is not None
            )
            is_blood_glucose = (
                ent_text == "glucose"
                and re.search(r"\bblood\s+$", prefix, re.IGNORECASE) is not None
            )
            if (
                not _ALLERGY_OR_HISTORY_CONTEXT.search(prefix)
                and not _SUFFIX_ALLERGY.search(suffix)
                and not is_oxygen_therapy
                and not is_blood_glucose
            ):
                candidates[(entity.start, entity.end)] = entity.text

    for medication in COMMON_MEDICATIONS:
        pattern = re.compile(rf"\b{re.escape(medication)}\b", re.IGNORECASE)
        brand_entry = get_brand_entry(medication)
        for match in pattern.finditer(text):
            # Guard ambiguous short brands like "pan" unless followed by a strength or same-clause cue.
            if brand_entry and brand_entry.get("require_strength_or_cue"):
                after = re.split(r"[.!?;,]", text[match.end():match.end() + 18], maxsplit=1)[0]
                before = re.split(r"[.!?;,]", text[max(0, match.start() - 24):match.start()])[-1]
                has_strength = re.match(r"^[-\s]?\d{1,4}\b", after) is not None
                has_cue = re.search(r"\b(?:mg|mcg|mL|IV|PO|tab|tablet|given|gave|administered)\b", f"{before} {after}", re.IGNORECASE) is not None
                if not (has_strength or has_cue):
                    continue
            prefix = text[max(0, match.start() - 64):match.start()]
            suffix = text[match.end():min(len(text), match.end() + 16)]
            if _ALLERGY_OR_HISTORY_CONTEXT.search(prefix) or _SUFFIX_ALLERGY.search(suffix):
                continue
            candidates[(match.start(), match.end())] = match.group(0)

    # Also catch joined brand+strength tokens like "Dolo650", "Calpol650", "Pan40".
    _joined_re = re.compile(rf"\b({_BRAND_STRENGTH_ALT})(\d{{2,4}})\b", re.IGNORECASE)
    for match in _joined_re.finditer(text):
        prefix = text[max(0, match.start() - 64):match.start()]
        suffix = text[match.end():min(len(text), match.end() + 16)]
        if _ALLERGY_OR_HISTORY_CONTEXT.search(prefix) or _SUFFIX_ALLERGY.search(suffix):
            continue
        candidates[(match.start(1), match.end(1))] = match.group(1)

    # INN suffix fallback catches unlisted drug names when adjacent to dose/route/action cues.
    for match in _DRUG_SUFFIX_PATTERN.finditer(text):
        word = match.group(1)
        start, end = match.start(1), match.end(1)
        if word.lower() in _FALLBACK_STOPLIST:
            continue
        if any(not (end <= ps or start >= pe) for ps, pe in proc_spans):
            continue
        if any(not (end <= cs or start >= ce) for cs, ce in candidates):
            continue
        prefix = text[max(0, start - 64):start]
        suffix = text[end:min(len(text), end + 16)]
        if _ALLERGY_OR_HISTORY_CONTEXT.search(prefix) or _SUFFIX_ALLERGY.search(suffix):
            continue
        window = text[max(0, start - 28):min(len(text), end + 28)]
        if _CLINICAL_SLOT_PATTERN.search(window):
            candidates[(start, end)] = word

    # Fall back to the first meaningful drug-like word after an administration action,
    # skipping optional pre-nominal doses (e.g., "administered 4 mg of <drug>").
    for action in MED_ACTION_PATTERN.finditer(text):
        tail = text[action.end():]
        match = re.match(
            r"^\s*(?:the\s+)?(?:(?:\d+(?:\.\d+)?|\.\d+)\s*(?:mg|mcg|mL|ml|g|units?|tablets?|tabs?)\s+(?:of\s+)?)?([A-Za-z][A-Za-z-]*)",
            tail,
            re.IGNORECASE,
        )
        if match:
            word = match.group(1)
            start = action.end() + match.start(1)
            end = action.end() + match.end(1)
            if word.lower() in _FALLBACK_STOPLIST:
                continue
            prefix = text[max(0, start - 64):start]
            suffix = text[end:min(len(text), end + 16)]
            if _ALLERGY_OR_HISTORY_CONTEXT.search(prefix) or _SUFFIX_ALLERGY.search(suffix):
                continue
            if any(not (end <= ps or start >= pe) for ps, pe in proc_spans):
                continue
            if any(not (end <= cs or start >= ce) for cs, ce in candidates):
                continue
            candidates[(start, end)] = word

    return _dedupe_longest_spans(candidates)
