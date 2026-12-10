"""Offline CPU-optimized ASR wrapper around faster-whisper (CTranslate2 int8)."""

from __future__ import annotations

import os
import re
import threading
import time
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from stt_engine.postprocess import normalize_transcript

_DEFAULT_INITIAL_PROMPT = (
    "At 10:24 AM, Medic 4 examined the patient. "
    "Administered 324 mg aspirin orally and 0.4 mg sublingual nitroglycerin. "
    "By 4:00 PM, BP 140/90, HR 88, SpO2 96%."
)

_HALLUCINATION_EXACT = {
    "thank you",
    "thank you.",
    "thanks for watching",
    "thanks for watching.",
    "you",
    "you.",
    "bye",
    "bye.",
    "mbc",
    "...",
}
_REPEAT_WORD_RE = re.compile(r"\b(\w+)(?:\s+\1){4,}\b", re.IGNORECASE)


def _filter_hallucination(text: str) -> str:
    """Suppress common Whisper silence/prompt-bleed hallucinations and loops."""
    cleaned = text.strip()
    if not cleaned:
        return ""
    lowered = cleaned.lower()
    if lowered in _HALLUCINATION_EXACT:
        return ""
    # Suppress verbatim echo of initial prompt when Whisper decodes near-silent audio
    if lowered.startswith("at 10:24 am, medic 4 examined the patient"):
        return ""
    cleaned = _REPEAT_WORD_RE.sub(r"\1", cleaned).strip()
    return cleaned


@dataclass(slots=True)
class ASRResult:
    """Result of a single offline ASR inference call."""

    text: str
    latency_ms: float
    audio_duration_s: float
    rtf: float


class OfflineASR:
    """100% offline English ASR using faster-whisper on CPU."""

    def __init__(
        self,
        model_dir: Path,
        compute_type: str = "int8",
        cpu_threads: int = 4,
        num_workers: int = 1,
        beam_size: int = 1,
    ) -> None:
        if not model_dir.exists() or not (model_dir / "model.bin").exists():
            raise FileNotFoundError(
                f"Offline Whisper model not found at {model_dir}. "
                "Run `python scripts/download_models.py` first."
            )

        # Enforce strict offline behavior at runtime.
        os.environ.setdefault("HF_HUB_OFFLINE", "1")
        os.environ.setdefault("TRANSFORMERS_OFFLINE", "1")

        from faster_whisper import WhisperModel

        self.beam_size = beam_size
        self._infer_lock = threading.Lock()
        self._model = WhisperModel(
            str(model_dir),
            device="cpu",
            compute_type=compute_type,
            cpu_threads=cpu_threads,
            num_workers=num_workers,
            local_files_only=True,
        )

    def transcribe(
        self,
        audio: np.ndarray,
        sample_rate: int = 16000,
        beam_size: int | None = None,
    ) -> ASRResult:
        """Transcribe a 1D float32 mono audio buffer (16 kHz) offline on CPU."""
        samples = np.asarray(audio, dtype=np.float32).ravel()
        audio_duration_s = samples.size / float(sample_rate)
        if samples.size == 0:
            return ASRResult(text="", latency_ms=0.0, audio_duration_s=0.0, rtf=0.0)

        # Skip Whisper decoding on near-silent noise floor to prevent hallucinations
        rms = float(np.sqrt(np.mean(samples * samples)))
        peak = float(np.max(np.abs(samples)))
        if rms < 0.0025 and peak < 0.015:
            return ASRResult(text="", latency_ms=0.0, audio_duration_s=audio_duration_s, rtf=0.0)

        active_beam = self.beam_size if beam_size is None else beam_size
        t0 = time.perf_counter()
        with self._infer_lock:
            segments, _ = self._model.transcribe(
                samples,
                language="en",
                beam_size=active_beam,
                best_of=1,
                temperature=0.0,
                initial_prompt=_DEFAULT_INITIAL_PROMPT,
                condition_on_previous_text=False,
                vad_filter=False,  # Upstream Silero VAD already segmented speech
                without_timestamps=True,
            )
            raw_text = " ".join(seg.text.strip() for seg in segments if seg.text).strip()
        text = _filter_hallucination(normalize_transcript(raw_text))
        elapsed_s = time.perf_counter() - t0
        rtf = elapsed_s / audio_duration_s if audio_duration_s > 0 else 0.0

        return ASRResult(
            text=text,
            latency_ms=elapsed_s * 1000.0,
            audio_duration_s=audio_duration_s,
            rtf=rtf,
        )
