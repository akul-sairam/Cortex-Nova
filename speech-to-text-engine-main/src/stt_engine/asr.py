"""Offline CPU-optimized ASR wrapper around faster-whisper (CTranslate2 int8)."""

from __future__ import annotations

import os
import time
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from stt_engine.postprocess import normalize_transcript

_DEFAULT_INITIAL_PROMPT: str | None = (
    "EMS handover note: BP, HR, SpO2, RR, GCS, EtCO2, IV, IO, IM, SC, SL, PO, IN, mg, mcg, mg/kg, mcg/min, mL, L/min, "
    "paracetamol, Calpol, Dolo, morphine, hydromorphone, aspirin, ibuprofen, epinephrine, norepinephrine, ephedrine, "
    "naloxone, nitroglycerin, fentanyl, ketamine, midazolam, ondansetron, salbutamol, albuterol, amiodarone, "
    "metoprolol, furosemide, lorazepam, diazepam, tranexamic acid, TXA, lidocaine, atropine, adenosine, "
    "dopamine, dobutamine, hydralazine, hydroxyzine, ceftriaxone, dexamethasone, 12-lead ECG, BVM, intubation, defibrillation."
)
_DEFAULT_HOTWORDS: str = (
    "paracetamol acetaminophen Calpol Dolo Crocin ibuprofen Brufen Advil morphine hydromorphone aspirin Ecosprin Disprin "
    "epinephrine adrenaline norepinephrine Adrenor ephedrine naloxone Narcan nitroglycerin Nitrostat "
    "fentanyl sufentanil ketamine midazolam Midaz ondansetron Zofran Emeset metoprolol metoclopramide "
    "amiodarone salbutamol Asthalin albuterol Ventolin Duolin levosalbutamol ipratropium furosemide Lasix "
    "lorazepam Ativan diazepam Valium tranexamic acid TXA ketorolac ceftriaxone cefepime diphenhydramine Benadryl "
    "lidocaine Loxicard lignocaine bupivacaine atropine adenosine dopamine dobutamine glucagon hydralazine hydroxyzine "
    "dexamethasone Dexona hydrocortisone Primacort etomidate propofol rocuronium succinylcholine haloperidol "
    "clopidogrel Clopitab Plavix enoxaparin labetalol Augmentin amoxicillin clavulanic Combiflam Sorbitrate Avil Pan-D domperidone "
    "normal saline lactated ringers sodium bicarbonate "
    "SpO2 GCS EtCO2 ECG EKG BVM AED CPR ROSC DNR NKDA intubation defibrillation cardioversion "
    "tourniquet suctioning capnography cricothyrotomy supraglottic thoracostomy anaphylaxis dyspnea"
)
_HALLUCINATION_PHRASES = (
    "thank you for watching",
    "thanks for watching",
    "please subscribe",
    "like and subscribe",
    "subtitles by",
)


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

        active_beam = self.beam_size if beam_size is None else beam_size
        t0 = time.perf_counter()
        segments, _ = self._model.transcribe(
            samples,
            language="en",
            beam_size=active_beam,
            best_of=1,
            temperature=0.0,
            initial_prompt=_DEFAULT_INITIAL_PROMPT,
            hotwords=_DEFAULT_HOTWORDS,
            condition_on_previous_text=False,
            no_speech_threshold=0.6,
            log_prob_threshold=-1.0,
            compression_ratio_threshold=2.4,
            vad_filter=False,  # Upstream Silero VAD already segmented speech
            without_timestamps=True,
        )
        raw_parts: list[str] = []
        for seg in segments:
            text_part = (seg.text or "").strip()
            if not text_part:
                continue
            no_speech = getattr(seg, "no_speech_prob", 0.0)
            avg_logprob = getattr(seg, "avg_logprob", 0.0)
            low_part = text_part.lower()
            if any(phrase in low_part for phrase in _HALLUCINATION_PHRASES) and no_speech > 0.35:
                continue
            if no_speech > 0.65 and avg_logprob < -1.0:
                continue
            raw_parts.append(text_part)
        raw_text = " ".join(raw_parts).strip()
        text = normalize_transcript(raw_text)
        elapsed_s = time.perf_counter() - t0
        rtf = elapsed_s / audio_duration_s if audio_duration_s > 0 else 0.0

        return ASRResult(
            text=text,
            latency_ms=elapsed_s * 1000.0,
            audio_duration_s=audio_duration_s,
            rtf=rtf,
        )
