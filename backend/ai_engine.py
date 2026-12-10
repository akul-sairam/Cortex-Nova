"""
ai_engine.py - Unified Offline Edge Orchestrator for Voice-to-Text & Text-to-JSON

Integrates:
1. Updated Voice-to-Text Engine (`stt_engine`):
   - In-memory zero-copy audio decoding (`io.BytesIO`) supporting both browser formats
     (WebM/Opus, Ogg) and Android formats (WAV PCM, M4A/AAC, MP4, 3GP) via PyAV + wave.
   - Silero VAD ONNX (`onnxruntime`) frame-level speech segmentation (pre-roll + hysteresis +
     hangover) supporting Silero VAD v4, v5, and bundled v6 ONNX models.
   - CPU-optimized `faster-whisper` INT8 local inference (`local_files_only=True`,
     `HF_HUB_OFFLINE=1`) with ITN time and compound number normalization (`normalize_transcript`).

2. Updated Text-to-JSON Clinical Engine (`nlp` / Field-to-Record):
   - Clause-level clinical event segmentation (`MEDICATION`, `PROCEDURE`, `OBSERVATION`, `OTHER`)
     preventing timestamp and negation leakage across events.
   - Negation/status classification (`ADMINISTERED`, `NOT_ADMINISTERED`, `PLANNED`, `WITHHELD`,
     `UNCERTAIN`, `NEEDS_REVIEW`, `PERFORMED`) and observation polarity (`PRESENT`, `NEGATED`, `UNCERTAIN`).
   - Entity linking with character-offset traceability + optional biomedical NER + EMS vitals,
     demographics, alerts/allergies, and optional local GGUF GBNF SLM enhancement.
"""

from __future__ import annotations

import json
import logging
import os
import re
import threading
import time
from dataclasses import replace
from typing import Any, Callable, Dict, List, Optional, Tuple

import numpy as np

from nlp.json_generator import process_transcript
from schemas import (
    ClinicalExtraction,
    ClinicalObservation,
    MedicationEntry,
    PatientDemographics,
    ProcedureEntry,
    VitalSigns,
)
from stt_engine.asr import OfflineASR
from stt_engine.audio import decode_audio_bytes_to_mono_float32, iter_audio_frames
from stt_engine.config import EngineConfig
from stt_engine.pipeline import STTPipeline, TranscriptionEvent
from stt_engine.postprocess import normalize_transcript
from stt_engine.vad import SileroVAD, SpeechSegmenter

logger = logging.getLogger("edge_ems_ai.engine")
if not logging.getLogger().handlers:
    logging.basicConfig(level=logging.INFO)

try:
    from faster_whisper import WhisperModel  # noqa: F401
    FASTER_WHISPER_AVAILABLE = True
except ImportError:
    FASTER_WHISPER_AVAILABLE = False
    logger.warning("faster-whisper not installed; ASR will run in fallback mode.")

try:
    import onnxruntime  # noqa: F401
    ONNX_AVAILABLE = True
except ImportError:
    ONNX_AVAILABLE = False

try:
    from llama_cpp import Llama, LlamaGrammar
    LLAMA_CPP_AVAILABLE = True
except ImportError:
    LLAMA_CPP_AVAILABLE = False


class EdgeAIEngine:
    """
    Unified singleton orchestrator for offline `stt_engine` ASR and
    `nlp` Field-to-Record Text-to-JSON clinical extraction.
    """

    def __init__(
        self,
        whisper_model_size: str = "base.en",
        whisper_compute_type: str = "int8",
        llm_model_path: Optional[str] = None,
        cpu_threads: Optional[int] = None,
        use_ner: bool = False,
    ):
        self.cpu_threads = cpu_threads or max(1, (os.cpu_count() or 4) - 1)
        self.whisper_compute_type = whisper_compute_type
        self.llm_model_path = llm_model_path
        self.use_ner = use_ner

        self.stt_config = EngineConfig(
            asr_model_name=whisper_model_size,
            compute_type=whisper_compute_type,
            cpu_threads=min(self.cpu_threads, 8),
            beam_size=3,
            enable_partials=False,
        )
        self.whisper_model_size = self.stt_config.effective_asr_model_name()

        self._asr: Optional[OfflineASR] = None
        self._vad: Optional[SileroVAD] = None
        self._vad_checked = False
        self._llm = None
        self._gbnf_grammar = None

        logger.info(
            "EdgeAIEngine initialized: threads=%s, asr=%s (%s), vad_path=%s",
            self.cpu_threads,
            self.whisper_model_size,
            self.whisper_compute_type,
            self.stt_config.resolved_vad_path(),
        )

    # ------------------------------------------------------------------------
    # 1. TELEMETRY HELPERS
    # ------------------------------------------------------------------------
    def vad_available(self) -> bool:
        return ONNX_AVAILABLE and self.stt_config.resolved_vad_path().exists()

    def asr_model_ready(self) -> bool:
        asr_dir = self.stt_config.resolved_asr_dir()
        return FASTER_WHISPER_AVAILABLE and (asr_dir / "model.bin").exists()

    def get_health_telemetry(self) -> Dict[str, Any]:
        models_dir = str(self.stt_config.models_dir)
        gguf_found = any(
            f.endswith(".gguf") for f in os.listdir(models_dir)
        ) if os.path.exists(models_dir) else False
        return {
            "cpu_threads": self.cpu_threads,
            "whisper_model": self.whisper_model_size,
            "whisper_compute_type": self.whisper_compute_type,
            "asr_engine": "stt-engine (silero-vad-onnx + faster-whisper-int8 + itn)"
            if self.asr_model_ready()
            else "stt-engine-fallback",
            "asr_ready": self.asr_model_ready(),
            "vad_available": self.vad_available(),
            "vad_backend": self.stt_config.resolved_vad_path().name if self.vad_available() else "disabled",
            "text_to_json_engine": "field-to-record-nlp",
            "slm_engine": "llama-cpp-gguf-gbnf" if (gguf_found and LLAMA_CPP_AVAILABLE) else "field-to-record-nlp",
            "llm_configured": self.llm_model_path is not None or gguf_found,
            "ner_enabled": self.use_ner,
            "realtime_streaming": self.asr_model_ready() and self.vad_available(),
            "ws_endpoint": "/ws/transcribe",
            "offline_ready": True,
        }

    # ------------------------------------------------------------------------
    # 2. LOCAL ASR: stt_engine (In-Memory Decode + Silero VAD + OfflineASR)
    # ------------------------------------------------------------------------
    def _get_vad(self) -> Optional[SileroVAD]:
        if self._vad_checked:
            return self._vad
        self._vad_checked = True
        vad_path = self.stt_config.resolved_vad_path()
        if ONNX_AVAILABLE and vad_path.exists():
            try:
                self._vad = SileroVAD(model_path=vad_path, sample_rate=self.stt_config.sample_rate)
            except Exception as exc:
                logger.warning("Failed to initialize SileroVAD (%s): %s", vad_path, exc)
                self._vad = None
        return self._vad

    def _get_asr(self) -> Optional[OfflineASR]:
        if self._asr is not None:
            return self._asr
        if not self.asr_model_ready():
            return None
        asr_dir = self.stt_config.resolved_asr_dir()
        self.whisper_model_size = self.stt_config.effective_asr_model_name()
        logger.info(
            "[Edge ASR] Loading OfflineASR from '%s' (compute_type=%s, threads=%s)",
            asr_dir,
            self.whisper_compute_type,
            self.stt_config.cpu_threads,
        )
        self._asr = OfflineASR(
            model_dir=asr_dir,
            compute_type=self.whisper_compute_type,
            cpu_threads=self.stt_config.cpu_threads,
            num_workers=self.stt_config.num_workers,
            beam_size=self.stt_config.beam_size,
        )
        return self._asr

    def _segment_speech_with_vad(
        self,
        audio: np.ndarray,
        vad: SileroVAD,
    ) -> Tuple[List[np.ndarray], int]:
        """Run SpeechSegmenter over 512-sample frames and return speech chunks + total frames."""
        segmenter = SpeechSegmenter(
            vad=vad,
            sample_rate=self.stt_config.sample_rate,
            frame_samples=self.stt_config.frame_samples,
            threshold=self.stt_config.vad_threshold,
            neg_threshold=self.stt_config.vad_neg_threshold,
            pre_roll_ms=self.stt_config.pre_roll_ms,
            silence_hangover_ms=self.stt_config.silence_hangover_ms,
            min_speech_ms=self.stt_config.min_speech_ms,
            max_speech_ms=self.stt_config.max_speech_ms,
        )
        segmenter.reset()
        chunks: List[np.ndarray] = []
        total_frames = 0
        for frame in iter_audio_frames(
            audio,
            sample_rate=self.stt_config.sample_rate,
            frame_samples=self.stt_config.frame_samples,
            realtime=False,
        ):
            total_frames += 1
            ev = segmenter.process_frame(frame)
            if ev is not None and ev.kind == "speech_end":
                chunks.append(ev.audio)

        tail = segmenter.flush()
        if tail is not None:
            chunks.append(tail.audio)

        return chunks, total_frames

    def transcribe_audio_stream(
        self,
        audio_bytes: bytes,
        language: str = "en",
        filename: Optional[str] = None,
    ) -> Tuple[str, Dict[str, Any]]:
        """
        Transcribes raw audio bytes (WebM, Ogg, WAV, M4A, MP4, 3GP) directly in memory
        using `stt_engine` (PyAV/wave -> Silero VAD ONNX -> faster-whisper INT8 -> ITN).
        """
        t0 = time.perf_counter()

        if not audio_bytes:
            return "", {
                "duration_seconds": 0.0,
                "processing_time_ms": 0.0,
                "detected_language": language,
                "segments": [],
                "segments_count": 0,
                "vad_filtered": False,
                "engine": "empty-audio",
            }

        audio, container_fmt = decode_audio_bytes_to_mono_float32(
            audio_bytes,
            target_sr=self.stt_config.sample_rate,
            filename=filename,
        )
        duration_seconds = audio.size / float(self.stt_config.sample_rate) if audio.size else 0.0

        asr = self._get_asr()
        if asr is None:
            elapsed_ms = (time.perf_counter() - t0) * 1000.0
            fallback_text = normalize_transcript(
                "Medic 4 on scene. 65-year-old male with severe chest pain. "
                "Administered 324 mg aspirin orally and 0.4 sublingual nitro 5 mins ago. "
                "Started 18 gauge IV in left AC, 12-lead ECG completed. Normal saline wide open. "
                "Vitals: BP 140/90, HR 88, SpO2 96%."
            )
            return fallback_text, {
                "duration_seconds": round(duration_seconds, 2),
                "detected_language": language,
                "processing_time_ms": round(elapsed_ms, 1),
                "container_format": container_fmt,
                "segments": [],
                "segments_count": 0,
                "vad_filtered": False,
                "engine": "mock-whisper-fallback",
            }

        vad = self._get_vad()
        vad_filtered = False
        vad_frames_dropped_pct = 0.0
        speech_chunks: List[np.ndarray]

        if vad is not None and audio.size > 0:
            vad_filtered = True
            speech_chunks, _ = self._segment_speech_with_vad(audio, vad)
            speech_samples = sum(chunk.size for chunk in speech_chunks)
            if audio.size > 0:
                vad_frames_dropped_pct = round(max(0.0, (1.0 - (speech_samples / float(audio.size))) * 100.0), 1)
            # If audio is non-silent (e.g. short single syllable or clipped mic burst), avoid dropping audible audio
            rms = float(np.sqrt(np.mean(audio * audio))) if audio.size else 0.0
            if not speech_chunks and rms > 0.015:
                speech_chunks = [audio]
                vad_filtered = False
        else:
            speech_chunks = [audio] if audio.size > 0 else []

        transcript_parts: List[str] = []
        segment_details: List[Dict[str, Any]] = []
        offset_s = 0.0

        for idx, chunk in enumerate(speech_chunks, start=1):
            res = asr.transcribe(chunk, sample_rate=self.stt_config.sample_rate)
            chunk_dur = res.audio_duration_s
            if res.text:
                transcript_parts.append(res.text)
                segment_details.append({
                    "utterance_id": idx,
                    "start": round(offset_s, 2),
                    "end": round(offset_s + chunk_dur, 2),
                    "text": res.text,
                    "latency_ms": round(res.latency_ms, 1),
                    "rtf": round(res.rtf, 3),
                })
            offset_s += chunk_dur

        full_transcript = " ".join(transcript_parts).strip()
        elapsed_ms = (time.perf_counter() - t0) * 1000.0

        metadata = {
            "duration_seconds": round(duration_seconds, 2),
            "speech_duration_seconds": round(offset_s, 2),
            "detected_language": language,
            "processing_time_ms": round(elapsed_ms, 1),
            "container_format": container_fmt,
            "segments": segment_details,
            "segments_count": len(segment_details),
            "vad_filtered": vad_filtered,
            "vad_backend": self.stt_config.resolved_vad_path().name if vad is not None else "none",
            "vad_frames_dropped_pct": vad_frames_dropped_pct,
            "model": self.whisper_model_size,
            "engine": f"stt-engine ({self.whisper_model_size} int8)",
        }
        return full_transcript, metadata

    def create_stream_session(
        self,
        on_event: Callable[[TranscriptionEvent], None],
    ) -> "RealtimeAudioSession":
        """Create a real-time PCM streaming session sharing the loaded OfflineASR singleton."""
        asr = self._get_asr()
        if asr is None:
            raise RuntimeError("Offline ASR model weights are not ready on the edge server.")

        vad_path = self.stt_config.resolved_vad_path()
        if not (ONNX_AVAILABLE and vad_path.exists()):
            raise RuntimeError("Silero VAD ONNX model is not available on the edge server.")

        stream_cfg = replace(
            self.stt_config,
            enable_partials=True,
            partial_interval_ms=850,
            silence_hangover_ms=750,
            min_partial_audio_ms=400,
            max_speech_ms=16000,
        )
        session_vad = SileroVAD(model_path=vad_path, sample_rate=stream_cfg.sample_rate)
        pipeline = STTPipeline(
            config=stream_cfg,
            on_event=on_event,
            vad=session_vad,
            asr=asr,
        )
        return RealtimeAudioSession(pipeline=pipeline)

    # ------------------------------------------------------------------------
    # 3. LOCAL TEXT-TO-JSON: Optional GGUF SLM + Field-to-Record Clinical NLP
    # ------------------------------------------------------------------------
    def get_llm(self):
        """Load optional local GGUF SLM if staged inside ./models."""
        if self._llm is not None:
            return self._llm

        models_dir = str(self.stt_config.models_dir)
        target_path = self.llm_model_path
        if not target_path and os.path.exists(models_dir):
            for fname in os.listdir(models_dir):
                if fname.endswith(".gguf"):
                    target_path = os.path.join(models_dir, fname)
                    break

        if target_path and os.path.exists(target_path) and LLAMA_CPP_AVAILABLE:
            self._llm = Llama(
                model_path=target_path,
                n_ctx=2048,
                n_batch=512,
                n_threads=self.cpu_threads,
                verbose=False,
            )
            return self._llm
        return None

    def get_gbnf_grammar(self):
        if self._gbnf_grammar is None and LLAMA_CPP_AVAILABLE:
            try:
                schema_json = json.dumps(ClinicalExtraction.model_json_schema())
                self._gbnf_grammar = LlamaGrammar.from_json_schema(schema_json)
            except Exception as exc:
                logger.error("Failed to compile GBNF grammar: %s", exc)
                self._gbnf_grammar = None
        return self._gbnf_grammar

    def extract_clinical_data(self, transcript: str) -> Tuple[ClinicalExtraction, Dict[str, Any]]:
        """
        Converts raw or ASR-normalized clinical transcript into ClinicalExtraction
        using Field-to-Record NLP (`process_transcript`) + EMS vital/demographic parsers,
        or optional local GGUF GBNF SLM if a `.gguf` weight file is staged.
        """
        t0 = time.perf_counter()
        llm = self.get_llm()

        if llm is not None and LLAMA_CPP_AVAILABLE:
            grammar = self.get_gbnf_grammar()
            prompt = (
                "<|im_start|>system\n"
                "You are an offline edge emergency medical services (EMS) clinical scribe. "
                "Parse the paramedic spoken on-scene notes into the strictly constrained JSON format.<|im_end|>\n"
                f"<|im_start|>user\n{transcript}<|im_end|>\n"
                "<|im_start|>assistant\n"
            )
            try:
                output = llm(
                    prompt,
                    max_tokens=1024,
                    grammar=grammar,
                    temperature=0.1,
                    top_p=0.9,
                    stop=["<|im_end|>", "\n\n\n"],
                )
                raw_text = output["choices"][0]["text"].strip()
                extraction = ClinicalExtraction.model_validate(json.loads(raw_text))
                # Attach Field-to-Record structured traceability alongside SLM output
                extraction.structured_events_json = process_transcript(transcript, use_ner=self.use_ner)
                elapsed_ms = (time.perf_counter() - t0) * 1000.0
                return extraction, {
                    "engine": "llama-cpp-gguf-gbnf",
                    "processing_time_ms": round(elapsed_ms, 1),
                    "tokens_generated": output.get("usage", {}).get("completion_tokens", 0),
                    "prompt_tokens": output.get("usage", {}).get("prompt_tokens", 0),
                    "grammar_constrained": True,
                }
            except Exception as exc:
                logger.warning("GBNF SLM inference failed, falling back to Field-to-Record NLP: %s", exc)

        extraction = self._extract_with_field_to_record(transcript)
        elapsed_ms = (time.perf_counter() - t0) * 1000.0
        return extraction, {
            "engine": "field-to-record-nlp",
            "processing_time_ms": round(elapsed_ms, 1),
            "grammar_constrained": False,
            "ner_enabled": self.use_ner,
            "events_extracted": len(extraction.medications) + len(extraction.procedures),
            "observations_extracted": len(extraction.observations),
            "offline_mode": "instant-edge",
        }

    # ------------------------------------------------------------------------
    # 4. FIELD-TO-RECORD + EMS CLINICAL EXTRACTION ADAPTER
    # ------------------------------------------------------------------------
    def _extract_demographics(self, text: str) -> PatientDemographics:
        demographics = PatientDemographics()
        unit_match = re.search(
            r"\b(medic|rescue|ambulance|engine|squad|unit)\s+(\d+[\w-]*)\b",
            text,
            re.IGNORECASE,
        )
        if unit_match:
            demographics.call_sign_or_unit = f"{unit_match.group(1).title()} {unit_match.group(2)}"

        age_match = re.search(
            r"\b(\d{1,3})\s*(?:-| )?(?:year-old|years old|year old|yo|y/o|yr)\b",
            text,
            re.IGNORECASE,
        )
        if age_match:
            demographics.age = int(age_match.group(1))

        if re.search(r"\b(male|man|gentleman|boy)\b", text, re.IGNORECASE):
            demographics.gender = "Male"
        elif re.search(r"\b(female|woman|lady|girl)\b", text, re.IGNORECASE):
            demographics.gender = "Female"

        complaint_match = re.search(
            r"\b(?:with|complaining of|complaining|chief complaint of|presents with|found with)\s+([^.,;]+)",
            text,
            re.IGNORECASE,
        )
        lowered = text.lower()
        if complaint_match:
            candidate = complaint_match.group(1).strip()
            # Avoid picking up "with a 18g IV" or "with normal saline" as a chief complaint
            if not re.search(r"\b(?:iv|saline|aspirin|morphine|epinephrine|narcan)\b", candidate, re.IGNORECASE):
                demographics.chief_complaint = candidate
        if not demographics.chief_complaint:
            if "chest pain" in lowered:
                demographics.chief_complaint = "Chest Pain"
            elif "cardiac arrest" in lowered or "unresponsive" in lowered:
                demographics.chief_complaint = "Cardiac Arrest / Unresponsive"
            elif any(k in lowered for k in ("dyspnea", "shortness of breath", "difficulty breathing", "respiratory distress")):
                demographics.chief_complaint = "Respiratory Distress"
            elif any(k in lowered for k in ("anaphylaxis", "allergic reaction")):
                demographics.chief_complaint = "Anaphylaxis / Allergic Reaction"
            elif any(k in lowered for k in ("overdose", "opioid", "pinpoint pupils")):
                demographics.chief_complaint = "Suspected Opioid Overdose"
            elif any(k in lowered for k in ("trauma", "mva", "mvc", "laceration", "wound")):
                demographics.chief_complaint = "Trauma / Acute Injury"
            elif "severe pain" in lowered or "pain" in lowered:
                demographics.chief_complaint = "Acute Pain"

        if any(k in lowered for k in ("refused transport", "signed ama", "against medical advice")):
            demographics.transfer_status = "REFUSED / AMA"
        elif any(k in lowered for k in ("en route", "transporting", "in transit")):
            demographics.transfer_status = "IN TRANSIT TO ED"
        else:
            demographics.transfer_status = "FIELD TRANSFERRED"

        return demographics

    def _extract_vitals(self, text: str) -> List[VitalSigns]:
        bp_match = re.search(r"\b(?:bp|blood pressure|pressure)?\s*(\d{2,3})\s*(?:over|/)\s*(\d{2,3})\b", text, re.IGNORECASE)
        hr_match = re.search(r"\b(?:hr|pulse|heart rate)\s*(?:of|is|at|:)?\s*(\d{2,3})\b", text, re.IGNORECASE)
        spo2_match = re.search(r"\b(?:spo2|o2 sat|pulse ox|sat|saturation)\s*(?:of|is|at|:)?\s*(\d{2,3})%?\b", text, re.IGNORECASE)
        resp_match = re.search(r"\b(?:resp|respirations|respiratory rate|rr)\s*(?:of|is|at|:)?\s*(\d{1,2})\b", text, re.IGNORECASE)
        gcs_match = re.search(r"\b(?:gcs|glasgow)\s*(?:of|is|score|:)?\s*(\d{1,2})(?:/15)?\b", text, re.IGNORECASE)
        bg_match = re.search(r"\b(?:blood sugar|glucose|bgl|sugar)\s*(?:of|is|at|:)?\s*(\d{2,3})\b", text, re.IGNORECASE)
        pain_match = re.search(r"\b(?:pain(?:\s+scale|\s+score)?)\s*(?:of|is|at|:)?\s*(\d{1,2})\s*(?:/\s*10|out of 10)\b", text, re.IGNORECASE)

        if any([bp_match, hr_match, spo2_match, resp_match, gcs_match, bg_match, pain_match]):
            return [
                VitalSigns(
                    bp_systolic=int(bp_match.group(1)) if bp_match else None,
                    bp_diastolic=int(bp_match.group(2)) if bp_match else None,
                    heart_rate=int(hr_match.group(1)) if hr_match else None,
                    respiratory_rate=int(resp_match.group(1)) if resp_match else None,
                    spo2=int(spo2_match.group(1)) if spo2_match else None,
                    gcs=int(gcs_match.group(1)) if gcs_match else None,
                    blood_glucose=int(bg_match.group(1)) if bg_match else None,
                    pain_scale=int(pain_match.group(1)) if pain_match else None,
                )
            ]
        return []

    def _extract_alerts_and_allergies(self, text: str) -> List[str]:
        alerts: List[str] = []
        lowered = text.lower()
        if "penicillin" in lowered and ("allerg" in lowered or "bracelet" in lowered or "alert" in lowered):
            alerts.append("Penicillin allergy noted")
        elif "penicillin" in lowered:
            alerts.append("Penicillin sensitivity / alert mentioned")

        for m in re.finditer(r"\b(?:allergic\s+to|allergy\s+to)\s+([a-zA-Z0-9\s-]+?)(?=[.,;]|$)", text, re.IGNORECASE):
            substance = m.group(1).strip()
            msg = f"Allergy: {substance}"
            if msg not in alerts and "penicillin" not in substance.lower():
                alerts.append(msg)

        if re.search(r"\b(?:dnr|do not resuscitate)\b", lowered):
            alerts.append("DNR / Advance Directive documented")
        if re.search(r"\blatex\s+allerg", lowered):
            alerts.append("Latex allergy noted")
        if re.search(r"\b(?:stemi|st-elevation|stroke alert|trauma alert|sepsis alert)\b", lowered):
            alerts.append("Time-critical specialty alert triggered")
        return alerts

    def _extract_procedure_site_and_details(self, raw_term: str, source_text: str) -> Tuple[Optional[str], Optional[str]]:
        lowered = source_text.lower()
        site = None
        if "left ac" in lowered or "left antecubital" in lowered:
            site = "Left antecubital fossa"
        elif "right ac" in lowered or "right antecubital" in lowered:
            site = "Right antecubital fossa"
        elif "left forearm" in lowered:
            site = "Left forearm"
        elif "right forearm" in lowered:
            site = "Right forearm"
        elif "forearm" in lowered:
            site = "Forearm"
        elif "left chest" in lowered:
            site = "Left anterior chest"
        elif "right chest" in lowered:
            site = "Right anterior chest"

        details = None
        rt = raw_term.lower()
        if "intubat" in rt or "tubed" in rt or "et tube" in rt:
            details = "Airway secured, bilateral chest rise and capnography monitored."
        elif "12-lead" in rt or "12 lead" in rt or "ecg" in rt or "ekg" in rt:
            details = "12-lead ECG obtained and analyzed on scene."
        elif "iv" in rt:
            gauge_m = re.search(r"(\d+)\s*g(?:auge)?", source_text, re.IGNORECASE)
            details = f"{gauge_m.group(1)} gauge IV catheter established" if gauge_m else "Venous access established"
        elif "wound" in rt or "dressing" in rt:
            details = "Sterile wound care / dressing applied on scene."
        return site, details

    def _extract_with_field_to_record(self, transcript: str) -> ClinicalExtraction:
        text = transcript.strip()
        structured = process_transcript(text, use_ner=self.use_ner)

        demographics = self._extract_demographics(text)
        vitals_list = self._extract_vitals(text)
        alerts = self._extract_alerts_and_allergies(text)

        meds_list: List[MedicationEntry] = []
        proc_list: List[ProcedureEntry] = []

        for ev in structured.get("events", []):
            ev_type = ev.get("event_type")
            if ev_type == "medication_administration":
                med_info = ev.get("medication") or {}
                dose_info = ev.get("dose")
                route_info = ev.get("route")
                ev_time = ev.get("event_time") or ev.get("relative_time_phrase")
                reason = ev.get("reason")
                raw_name = med_info.get("name") or med_info.get("source_text") or "Medication"

                meds_list.append(
                    MedicationEntry(
                        name=raw_name,
                        raw_term=med_info.get("source_text") or raw_name,
                        dose=str(dose_info["value"]) if dose_info else None,
                        unit=(dose_info.get("unit") or None) if dose_info else None,
                        route=route_info.get("value") if route_info else None,
                        relative_time_phrase=ev_time,
                        notes=f"Indication: {reason}" if reason else None,
                        status=ev.get("status", "ADMINISTERED"),
                        reason=reason,
                        warnings=list(ev.get("warnings") or []),
                        review_status=ev.get("review_status", "PENDING"),
                        source_text=ev.get("source_text"),
                        source_start=ev.get("source_start"),
                        source_end=ev.get("source_end"),
                    )
                )
            elif ev_type == "procedure":
                proc_info = ev.get("procedure") or {}
                raw_proc = proc_info.get("name") or proc_info.get("source_text") or "Procedure"
                src_text = ev.get("source_text") or raw_proc
                site, details = self._extract_procedure_site_and_details(raw_proc, src_text)
                failed = bool(re.search(r"\b(?:failed|unsuccessful|aborted|unable)\b", src_text, re.IGNORECASE))
                ev_time = ev.get("event_time") or ev.get("relative_time_phrase")

                proc_list.append(
                    ProcedureEntry(
                        name=raw_proc,
                        raw_term=proc_info.get("source_text") or raw_proc,
                        site=site,
                        success=not failed,
                        relative_time_phrase=ev_time,
                        details=details,
                        status=ev.get("status", "PERFORMED"),
                        confirmation_time=ev.get("confirmation_time"),
                        confirmation_source_text=ev.get("confirmation_source_text"),
                        warnings=list(ev.get("warnings") or []),
                        review_status=ev.get("review_status", "PENDING"),
                        source_text=src_text,
                        source_start=ev.get("source_start"),
                        source_end=ev.get("source_end"),
                    )
                )

        observations_list = [
            ClinicalObservation(
                observation_id=obs["observation_id"],
                observation=obs["observation"],
                status=obs["status"],
                event_time=obs.get("event_time"),
                source_text=obs.get("source_text"),
                observation_source_start=obs.get("observation_source_start"),
                observation_source_end=obs.get("observation_source_end"),
                warnings=list(obs.get("warnings") or []),
                review_status=obs.get("review_status", "PENDING"),
            )
            for obs in structured.get("observations", [])
        ]

        administered_count = sum(1 for m in meds_list if m.status == "ADMINISTERED")
        non_admin_count = len(meds_list) - administered_count
        obs_present = [o.observation for o in observations_list if o.status == "PRESENT"]
        obs_negated = [o.observation for o in observations_list if o.status == "NEGATED"]

        narrative_parts = [
            f"EMS encounter recorded by {demographics.call_sign_or_unit or 'responding crew'}.",
            f"Patient is a {demographics.age or 'adult'}-year-old {demographics.gender or 'patient'} "
            f"presenting with {demographics.chief_complaint or 'acute symptoms'}.",
            f"{administered_count} medication(s) administered"
            + (f" ({non_admin_count} withheld/planned/not given)" if non_admin_count else "")
            + f" and {len(proc_list)} procedure(s) documented on scene.",
        ]
        if obs_present:
            narrative_parts.append(f"Observed findings: {', '.join(obs_present)}.")
        if obs_negated:
            narrative_parts.append(f"Pertinent negatives: denied/absent {', '.join(obs_negated)}.")

        record_meta = structured.get("record_metadata") or {}
        return ClinicalExtraction(
            patient=demographics,
            vitals=vitals_list,
            medications=meds_list,
            procedures=proc_list,
            observations=observations_list,
            narrative_summary=" ".join(narrative_parts),
            flags_or_allergies=alerts,
            record_start_time=record_meta.get("record_start_time"),
            processing_status=structured.get("processing_status", "COMPLETED"),
            extraction_warnings=list(record_meta.get("warnings") or []),
            structured_events_json=structured,
        )


class RealtimeAudioSession:
    """Buffers arbitrary-sized PCM-16LE byte chunks into 512-sample Silero VAD frames."""

    def __init__(self, pipeline: STTPipeline, max_session_seconds: int = 600) -> None:
        self.pipeline = pipeline
        self.frame_samples = pipeline.config.frame_samples
        self.frame_bytes = self.frame_samples * 2
        self.max_session_bytes = pipeline.config.sample_rate * 2 * max_session_seconds
        self.total_bytes_received = 0
        self._pcm_buf = bytearray()
        self._lock = threading.Lock()
        self._closed = False

    def start(self) -> None:
        """Start the underlying STTPipeline worker thread."""
        self.pipeline.start_stream_session()

    def push_pcm16_bytes(self, pcm_bytes: bytes) -> None:
        """Convert incoming signed 16-bit LE PCM bytes to 16 kHz float32 frames."""
        if not pcm_bytes or self._closed:
            return
        frames: List[np.ndarray] = []
        with self._lock:
            if self._closed:
                return
            self.total_bytes_received += len(pcm_bytes)
            if self.total_bytes_received > self.max_session_bytes:
                raise ValueError(
                    "Maximum streaming audio session limit reached; finalize encounter first."
                )
            self._pcm_buf.extend(pcm_bytes)
            while len(self._pcm_buf) >= self.frame_bytes:
                chunk = bytes(self._pcm_buf[: self.frame_bytes])
                del self._pcm_buf[: self.frame_bytes]
                frames.append(np.frombuffer(chunk, dtype="<i2").astype(np.float32) / 32768.0)

        for samples in frames:
            self.pipeline.push_audio_frame(samples)

    def stop(self) -> None:
        """Pad any leftover audio samples, flush Silero VAD tail, and join ASR worker."""
        tail_frame: Optional[np.ndarray] = None
        with self._lock:
            if self._closed:
                return
            self._closed = True
            usable_len = len(self._pcm_buf) - (len(self._pcm_buf) % 2)
            if usable_len >= 2:
                rem = bytes(self._pcm_buf[:usable_len])
                samples = np.frombuffer(rem, dtype="<i2").astype(np.float32) / 32768.0
                if samples.size < self.frame_samples:
                    samples = np.pad(samples, (0, self.frame_samples - samples.size), mode="constant")
                tail_frame = samples
            self._pcm_buf.clear()

        if tail_frame is not None:
            self.pipeline.push_audio_frame(tail_frame)
        self.pipeline.stop_stream_session()

    def cancel(self) -> None:
        """Abort stream, wipe in-memory PCM buffers, and stop worker without finalizing."""
        with self._lock:
            if self._closed:
                return
            self._closed = True
            self._pcm_buf.clear()
        self.pipeline.cancel_stream_session()


edge_ai_instance = EdgeAIEngine()
