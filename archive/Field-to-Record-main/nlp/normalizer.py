from __future__ import annotations

import json
from pathlib import Path
from typing import Any

_LEXICON_PATH = Path(__file__).resolve().parents[2] / "shared" / "med_lexicon.json"


def _load_med_lexicon() -> dict[str, Any]:
    if _LEXICON_PATH.is_file():
        return json.loads(_LEXICON_PATH.read_text(encoding="utf-8"))
    return {"single_brands": [], "combination_brands": [], "safety_rules": {}, "phonetic_brand_phrases": {}}


MED_LEXICON: dict[str, Any] = _load_med_lexicon()
SINGLE_BRAND_MAP: dict[str, dict[str, Any]] = {}
COMBO_BRAND_MAP: dict[str, dict[str, Any]] = {}
SAFETY_RULES: dict[str, dict[str, Any]] = dict(MED_LEXICON.get("safety_rules") or {})

for _entry in MED_LEXICON.get("single_brands") or []:
    SINGLE_BRAND_MAP[_entry["brand"].lower()] = _entry
    for _alias in _entry.get("aliases") or []:
        SINGLE_BRAND_MAP[_alias.lower()] = _entry

for _entry in MED_LEXICON.get("combination_brands") or []:
    COMBO_BRAND_MAP[_entry["brand"].lower()] = _entry
    for _alias in _entry.get("aliases") or []:
        COMBO_BRAND_MAP[_alias.lower()] = _entry

ROUTE_MAP = {
    "iv": "intravenous",
    "ivpb": "intravenous",
    "ivp": "intravenous",
    "iv push": "intravenous",
    "i.v.": "intravenous",
    "i.v": "intravenous",
    "intravenous": "intravenous",
    "intravenously": "intravenous",
    "io": "intraosseous",
    "i.o.": "intraosseous",
    "i.o": "intraosseous",
    "intraosseous": "intraosseous",
    "intraosseously": "intraosseous",
    "im": "intramuscular",
    "i.m.": "intramuscular",
    "i.m": "intramuscular",
    "intramuscular": "intramuscular",
    "intramuscularly": "intramuscular",
    "sc": "subcutaneous",
    "sq": "subcutaneous",
    "subq": "subcutaneous",
    "s.c.": "subcutaneous",
    "s.c": "subcutaneous",
    "subcutaneous": "subcutaneous",
    "subcutaneously": "subcutaneous",
    "id": "intradermal",
    "intradermal": "intradermal",
    "intradermally": "intradermal",
    "oral": "oral",
    "orally": "oral",
    "po": "oral",
    "p.o.": "oral",
    "p.o": "oral",
    "sublingual": "sublingual",
    "sublingually": "sublingual",
    "sl": "sublingual",
    "s.l.": "sublingual",
    "s.l": "sublingual",
    "inhaled": "inhaled",
    "nebulized": "inhaled",
    "nebulised": "inhaled",
    "neb": "inhaled",
    "mdi": "inhaled",
    "in": "intranasal",
    "i.n.": "intranasal",
    "i.n": "intranasal",
    "intranasal": "intranasal",
    "intranasally": "intranasal",
    "topical": "topical",
    "transdermal": "transdermal",
    "rectal": "rectal",
    "pr": "rectal",
    "ng": "nasogastric",
    "og": "orogastric",
    "et": "endotracheal",
    "ett": "endotracheal",
    "buccal": "buccal",
}

UNIT_MAP = {
    "µg": "mcg",
    "ug": "mcg",
    "mcg": "mcg",
    "mg": "mg",
    "g": "g",
    "ml": "mL",
    "cc": "mL",
    "l": "L",
    "unit": "units",
    "units": "units",
    "iu": "IU",
    "meq": "mEq",
    "mmol": "mmol",
    "tab": "tablets",
    "tabs": "tablets",
    "tablet": "tablets",
    "tablets": "tablets",
    "puff": "puffs",
    "puffs": "puffs",
    "spray": "sprays",
    "sprays": "sprays",
    "drop": "drops",
    "drops": "drops",
    "patch": "patch",
    "patches": "patches",
    "mg/kg": "mg/kg",
    "mcg/kg": "mcg/kg",
    "mcg/kg/min": "mcg/kg/min",
    "mcg/min": "mcg/min",
    "mg/hr": "mg/hr",
    "ml/hr": "mL/hr",
    "ml/kg": "mL/kg",
    "units/hr": "units/hr",
    "units/kg": "units/kg",
    "gtt/min": "gtt/min",
}

BRAND_TO_GENERIC = {
    "calpol": "paracetamol",
    "dolo": "paracetamol",
    "tylenol": "paracetamol",
    "crocin": "paracetamol",
    "panadol": "paracetamol",
    "paracetomal": "paracetamol",
    "paracetomol": "paracetamol",
    "parasetamol": "paracetamol",
    "parasetamole": "paracetamol",
    "acetaminofen": "acetaminophen",
    "advil": "ibuprofen",
    "motrin": "ibuprofen",
    "brufen": "ibuprofen",
    "ibuprofin": "ibuprofen",
    "ibuproffen": "ibuprofen",
    "epipen": "epinephrine",
    "epinphrine": "epinephrine",
    "epinephrin": "epinephrine",
    "epinefrin": "epinephrine",
    "epineferine": "epinephrine",
    "narcan": "naloxone",
    "naloxon": "naloxone",
    "naloxene": "naloxone",
    "zofran": "ondansetron",
    "ondansatron": "ondansetron",
    "ondansetran": "ondansetron",
    "ondensetron": "ondansetron",
    "ondansetrin": "ondansetron",
    "fentanil": "fentanyl",
    "fentanol": "fentanyl",
    "fentenyl": "fentanyl",
    "fentnal": "fentanyl",
    "ketamin": "ketamine",
    "ketameen": "ketamine",
    "midazolm": "midazolam",
    "midazolan": "midazolam",
    "midazolum": "midazolam",
    "amiodaron": "amiodarone",
    "amioderone": "amiodarone",
    "amiodorone": "amiodarone",
    "frusemide": "furosemide",
    "furosemid": "furosemide",
    "furosimide": "furosemide",
    "lorazapam": "lorazepam",
    "lorazepan": "lorazepam",
    "diazapam": "diazepam",
    "diazepan": "diazepam",
    "salbutmol": "salbutamol",
    "salbutamal": "salbutamol",
    "albutrol": "albuterol",
    "albuteral": "albuterol",
    "lidocain": "lidocaine",
    "lidocane": "lidocaine",
    "atropin": "atropine",
    "atropene": "atropine",
    "adenosin": "adenosine",
    "dopamin": "dopamine",
    "ceftriaxon": "ceftriaxone",
    "ketorolack": "ketorolac",
    "diphenhydramin": "diphenhydramine",
    "nitroglycerine": "nitroglycerin",
    "nitroglyserin": "nitroglycerin",
    "metaprolol": "metoprolol",
    "metropolol": "metoprolol",
    "metoclopramid": "metoclopramide",
    "enoxaperin": "enoxaparin",
    "azithromicin": "azithromycin",
    "hydrocortison": "hydrocortisone",
    "dexamethason": "dexamethasone",
    "succinylcholin": "succinylcholine",
    "rocuronum": "rocuronium",
    "propafol": "propofol",
    "etomidat": "etomidate",
    "haloperidal": "haloperidol",
    "ipratropum": "ipratropium",
    "clopidogral": "clopidogrel",
    "ventolin": "albuterol",
    "lasix": "furosemide",
    "ativan": "lorazepam",
    "valium": "diazepam",
    "txa": "tranexamic acid",
    "lignocaine": "lidocaine",
    "noradrenaline": "norepinephrine",
}


for _k, _entry in SINGLE_BRAND_MAP.items():
    BRAND_TO_GENERIC[_k] = _entry["generic"]


def get_brand_entry(value: str) -> dict[str, Any] | None:
    key = value.strip().lower()
    return SINGLE_BRAND_MAP.get(key)


def get_combo_brand_entry(value: str) -> dict[str, Any] | None:
    key = value.strip().lower()
    return COMBO_BRAND_MAP.get(key)


def expand_combination_brand(name: str, strength_key: str | None = None) -> list[dict[str, Any]] | None:
    entry = get_combo_brand_entry(name)
    if entry is None:
        return None
    variants = entry.get("strength_variants") or {}
    if strength_key and str(strength_key) in variants:
        return [dict(item) for item in variants[str(strength_key)]]
    return [dict(item) for item in (entry.get("default_ingredients") or [])]


def check_medication_safety(
    generic: str,
    dose_value: float | int | None,
    dose_unit: str | None,
    route: str | None,
    brand_entry: dict[str, Any] | None = None,
    bare_strength: float | int | None = None,
) -> list[str]:
    warnings: list[str] = []
    rule = SAFETY_RULES.get(generic.strip().lower())
    unit_low = (dose_unit or "").strip().lower()
    route_low = (route or "").strip().lower()
    if rule:
        if dose_value is not None:
            if rule.get("disallow_mg") and unit_low == "mg":
                warnings.append("DOSE_OUT_OF_RANGE")
            elif rule.get("max_single_mg") is not None and unit_low == "mg" and dose_value > rule["max_single_mg"]:
                warnings.append("DOSE_OUT_OF_RANGE")
            elif rule.get("max_single_mcg") is not None and unit_low == "mcg" and dose_value > rule["max_single_mcg"]:
                warnings.append("DOSE_OUT_OF_RANGE")
        if route_low and route_low in {r.lower() for r in (rule.get("unusual_routes") or [])}:
            warnings.append("UNUSUAL_ROUTE")
    if brand_entry and bare_strength is not None:
        common = brand_entry.get("common_strengths_mg") or []
        if common and float(bare_strength) not in {float(v) for v in common}:
            warnings.append("STRENGTH_MISMATCH")
    return warnings


def normalize_route(value: str) -> str:
    key = value.strip().lower()
    return ROUTE_MAP.get(key, key)


def normalize_unit(value: str) -> str:
    key = value.strip().lower().replace(" ", "")
    return UNIT_MAP.get(key, value.strip())


def normalize_medication_name(value: str) -> str:
    cleaned = value.strip()
    return BRAND_TO_GENERIC.get(cleaned.lower(), cleaned)
