from __future__ import annotations

from dataclasses import dataclass
from typing import Iterable


@dataclass(frozen=True)
class Entity:
    text: str
    label: str
    start: int
    end: int
    score: float | None = None


class NERExtractor:
    def __init__(self, model_name: str = "d4data/biomedical-ner-all"):
        self.model_name = model_name
        self._pipeline = None

    def _load(self) -> None:
        if self._pipeline is not None:
            return
        try:
            from transformers import pipeline
        except ImportError as exc:
            raise RuntimeError("Install requirements.txt before using model inference") from exc

        self._pipeline = pipeline(
            "token-classification",
            model=self.model_name,
            aggregation_strategy="simple",
            device=-1,
        )

    def extract(self, text: str) -> list[Entity]:
        try:
            self._load()
        except (OSError, ValueError) as exc:
            raise RuntimeError(
                f"Could not load local NER model '{self.model_name}'. "
                "Download it locally before offline use."
            ) from exc

        predictions: Iterable[dict] = self._pipeline(text)
        entities: list[Entity] = []
        for item in predictions:
            start = int(item.get("start", -1))
            end = int(item.get("end", -1))
            if start < 0 or end <= start:
                continue
            entities.append(
                Entity(
                    text=text[start:end],
                    label=str(item.get("entity_group", item.get("entity", ""))),
                    start=start,
                    end=end,
                    score=item.get("score"),
                )
            )
        return entities

