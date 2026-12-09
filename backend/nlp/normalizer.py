from __future__ import annotations

ROUTE_MAP = {
    "iv": "intravenous",
    "ivpb": "intravenous",
    "ivp": "iv push",
    "iv push": "iv push",
    "intravenous": "intravenous",
    "intravenously": "intravenous",
    "im": "intramuscular",
    "intramuscular": "intramuscular",
    "intramuscularly": "intramuscular",
    "io": "intraosseous",
    "intraosseous": "intraosseous",
    "sc": "subcutaneous",
    "subcutaneous": "subcutaneous",
    "subcutaneously": "subcutaneous",
    "intradermal": "intradermal",
    "intradermally": "intradermal",
    "oral": "oral",
    "orally": "oral",
    "po": "oral",
    "by mouth": "oral",
    "chewed": "oral",
    "sublingual": "sublingual",
    "sl": "sublingual",
    "under the tongue": "sublingual",
    "in": "intranasal",
    "intranasal": "intranasal",
    "neb": "nebulized",
    "nebulized": "nebulized",
    "inhaled": "inhaled",
    "topical": "topical",
    "rectal": "rectal",
}


def normalize_route(value: str) -> str:
    return ROUTE_MAP.get(value.strip().lower(), value.strip().lower())
