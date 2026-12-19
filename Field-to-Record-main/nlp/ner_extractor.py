from __future__ import annotations

import threading
from dataclasses import dataclass
from typing import Any, Iterable

_PIPELINE_CACHE: dict[str, Any] = {}
_CACHE_LOCK = threading.Lock()


@dataclass(frozen=True)
class Entity:
    text: str
    label: str
    start: int
    end: int
    score: float | None = None


class NERExtractor:
    def __init__(
        self,
        model_name: str = "d4data/biomedical-ner-all",
        min_score: float = 0.45,
        chunk_chars: int = 1600,
        overlap_chars: int = 200,
    ):
        self.model_name = model_name
        self.min_score = min_score
        self.chunk_chars = chunk_chars
        self.overlap_chars = overlap_chars
        self._pipeline = None

    def _load(self) -> None:
        if self._pipeline is not None:
            return
        with _CACHE_LOCK:
            cached = _PIPELINE_CACHE.get(self.model_name)
            if cached is not None:
                self._pipeline = cached
                return
            try:
                from transformers import pipeline
            except ImportError as exc:
                raise RuntimeError("Install requirements.txt before using model inference") from exc

            loaded = pipeline(
                "token-classification",
                model=self.model_name,
                aggregation_strategy="simple",
                device=-1,
            )
            _PIPELINE_CACHE[self.model_name] = loaded
            self._pipeline = loaded

    def extract(self, text: str) -> list[Entity]:
        if not text:
            return []
        try:
            self._load()
        except (OSError, ValueError) as exc:
            raise RuntimeError(
                f"Could not load local NER model '{self.model_name}'. "
                "Download it locally before offline use."
            ) from exc

        deduped: dict[tuple[int, int, str], Entity] = {}
        step = max(1, self.chunk_chars - self.overlap_chars)
        start_offset = 0
        while start_offset < len(text):
            chunk = text[start_offset:start_offset + self.chunk_chars]
            predictions: Iterable[dict] = self._pipeline(chunk)
            for item in predictions:
                rel_start = int(item.get("start", -1))
                rel_end = int(item.get("end", -1))
                score_raw = item.get("score")
                score = float(score_raw) if score_raw is not None else None
                if rel_start < 0 or rel_end <= rel_start:
                    continue
                if score is not None and score < self.min_score:
                    continue
                abs_start = start_offset + rel_start
                abs_end = start_offset + rel_end
                label = str(item.get("entity_group", item.get("entity", "")))
                key = (abs_start, abs_end, label)
                prev = deduped.get(key)
                if prev is None or (score or 0.0) > (prev.score or 0.0):
                    deduped[key] = Entity(
                        text=text[abs_start:abs_end],
                        label=label,
                        start=abs_start,
                        end=abs_end,
                        score=score,
                    )
            if start_offset + self.chunk_chars >= len(text):
                break
            start_offset += step

        return sorted(deduped.values(), key=lambda e: (e.start, e.end))
