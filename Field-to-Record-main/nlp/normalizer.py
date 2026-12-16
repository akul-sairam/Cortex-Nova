from __future__ import annotations

ROUTE_MAP = {
    "iv": "intravenous",
    "ivpb": "intravenous",
    "intravenous": "intravenous",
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
    "topical": "topical",
    "rectal": "rectal",
}


def normalize_route(value: str) -> str:
    return ROUTE_MAP.get(value.strip().lower(), value.strip().lower())

