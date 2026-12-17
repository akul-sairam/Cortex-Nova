from __future__ import annotations

ROUTE_MAP = {
    "iv": "intravenous",
    "ivpb": "intravenous",
    "intravenous": "intravenous",
    "io": "intraosseous",
    "intraosseous": "intraosseous",
    "im": "intramuscular",
    "intramuscular": "intramuscular",
    "sc": "subcutaneous",
    "subcutaneous": "subcutaneous",
    "intradermal": "intradermal",
    "oral": "oral",
    "orally": "oral",
    "po": "oral",
    "sublingual": "sublingual",
    "sl": "sublingual",
    "inhaled": "inhaled",
    "nebulized": "inhaled",
    "in": "intranasal",
    "intranasal": "intranasal",
    "topical": "topical",
    "rectal": "rectal",
}

BRAND_TO_GENERIC = {
    "calpol": "paracetamol",
    "dolo": "paracetamol",
    "tylenol": "paracetamol",
    "crocin": "paracetamol",
    "panadol": "paracetamol",
    "paracetomal": "paracetamol",
    "paracetomol": "paracetamol",
    "advil": "ibuprofen",
    "motrin": "ibuprofen",
    "brufen": "ibuprofen",
    "epipen": "epinephrine",
    "narcan": "naloxone",
    "zofran": "ondansetron",
    "ventolin": "albuterol",
    "lasix": "furosemide",
    "ativan": "lorazepam",
    "valium": "diazepam",
    "txa": "tranexamic acid",
}


def normalize_route(value: str) -> str:
    return ROUTE_MAP.get(value.strip().lower(), value.strip().lower())


def normalize_medication_name(value: str) -> str:
    cleaned = value.strip()
    return BRAND_TO_GENERIC.get(cleaned.lower(), cleaned)

