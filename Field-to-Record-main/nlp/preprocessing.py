from __future__ import annotations

import re
import unicodedata


def preprocess(text: str) -> str:
    """Clean display whitespace while preserving clinical meaning and source text."""
    if not isinstance(text, str):
        raise TypeError("Transcript must be a string")
    text = unicodedata.normalize("NFKC", text)
    text = re.sub(r"\r\n?", "\n", text)
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"\s*([!?])\s*", r"\1 ", text)
    text = re.sub(r"(?<!\d)\s*([,.])\s*(?!\d)", r"\1 ", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    return text.strip()

