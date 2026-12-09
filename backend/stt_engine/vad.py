"""Human Voice Activity Detection (Silero VAD ONNX) and speech segmenter."""

from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path
from typing import Literal, Protocol

import numpy as np
import onnxruntime as ort

from stt_engine.audio import AudioRingBuffer


class VADBackend(Protocol):
    """Protocol for frame-level voice activity detectors."""

    def reset(self) -> None: ...

    def speech_probability(self, frame: np.ndarray) -> float: ...


class SileroVAD:
    """Lightweight ONNX Runtime wrapper for Silero VAD (CPU single-thread)."""

    def __init__(self, model_path: Path, sample_rate: int = 16000) -> None:
        if not model_path.exists():
            raise FileNotFoundError(
                f"Silero VAD model not found at {model_path}. "
                "Run `python scripts/download_models.py` first."
            )
        if sample_rate not in (8000, 16000):
            raise ValueError("Silero VAD supports 8000 Hz or 16000 Hz only.")

        self.sample_rate = sample_rate
        opts = ort.SessionOptions()
        opts.intra_op_num_threads = 1
        opts.inter_op_num_threads = 1
        opts.graph_optimization_level = ort.GraphOptimizationLevel.ORT_ENABLE_ALL

        self._session = ort.InferenceSession(
            str(model_path),
            sess_options=opts,
            providers=["CPUExecutionProvider"],
        )
        input_names = {inp.name for inp in self._session.get_inputs()}
        self._is_v6 = "h" in input_names and "c" in input_names and "sr" not in input_names
        self._is_v5 = "state" in input_names
        self._context_samples = 64 if sample_rate == 16000 else 32
        self.reset()

    def reset(self) -> None:
        """Reset recurrent hidden state and context buffer."""
        if self._is_v6:
            self._h = np.zeros((1, 1, 128), dtype=np.float32)
            self._c = np.zeros((1, 1, 128), dtype=np.float32)
            self._context = np.zeros((1, self._context_samples), dtype=np.float32)
        elif self._is_v5:
            self._state = np.zeros((2, 1, 128), dtype=np.float32)
            self._context = np.zeros((1, self._context_samples), dtype=np.float32)
        else:
            self._h = np.zeros((2, 1, 64), dtype=np.float32)
            self._c = np.zeros((2, 1, 64), dtype=np.float32)

    def speech_probability(self, frame: np.ndarray) -> float:
        """Return probability [0.0, 1.0] that the 512-sample frame contains human speech."""
        x = np.asarray(frame, dtype=np.float32).reshape(1, -1)

        if self._is_v6:
            x_with_ctx = np.concatenate((self._context, x), axis=1)
            out, new_h, new_c = self._session.run(
                None,
                {"input": x_with_ctx, "h": self._h, "c": self._c},
            )
            self._h = new_h
            self._c = new_c
            self._context = x_with_ctx[:, -self._context_samples :]
            return float(np.asarray(out).reshape(-1)[0])

        sr = np.array(self.sample_rate, dtype=np.int64)

        if self._is_v5:
            x_with_ctx = np.concatenate((self._context, x), axis=1)
            out, new_state = self._session.run(
                None,
                {"input": x_with_ctx, "state": self._state, "sr": sr},
            )
            self._state = new_state
            self._context = x_with_ctx[:, -self._context_samples :]
            return float(out[0, 0])

        out, new_h, new_c = self._session.run(
            None,
            {"input": x, "sr": sr, "h": self._h, "c": self._c},
        )
        self._h = new_h
        self._c = new_c
        return float(out[0, 0])


@dataclass(slots=True)
class SegmentEvent:
    """Speech segmentation event emitted by SpeechSegmenter."""

    kind: Literal["speech_start", "speech_active", "speech_end"]
    audio: np.ndarray
    duration_ms: float


class SpeechSegmenter:
    """Stateful VAD segmenter with pre-roll ring buffer and silence hangover."""

    def __init__(
        self,
        vad: VADBackend,
        sample_rate: int = 16000,
        frame_samples: int = 512,
        threshold: float = 0.50,
        neg_threshold: float = 0.35,
        pre_roll_ms: int = 320,
        silence_hangover_ms: int = 450,
        min_speech_ms: int = 160,
        max_speech_ms: int = 15000,
    ) -> None:
        self._vad = vad
        self.sample_rate = sample_rate
        self.frame_samples = frame_samples
        self.frame_ms = (frame_samples / float(sample_rate)) * 1000.0
        self.threshold = threshold
        self.neg_threshold = neg_threshold

        pre_roll_samples = max(frame_samples, int(round(pre_roll_ms * sample_rate / 1000.0)))
        self._pre_roll = AudioRingBuffer(pre_roll_samples)

        self._hangover_frames = max(1, int(round(silence_hangover_ms / self.frame_ms)))
        self._min_speech_frames = max(1, int(round(min_speech_ms / self.frame_ms)))
        self._max_speech_frames = max(1, int(round(max_speech_ms / self.frame_ms)))

        self._speaking = False
        self._speech_frames: list[np.ndarray] = []
        self._active_voice_frames = 0
        self._silence_frames = 0

    @property
    def is_speaking(self) -> bool:
        return self._speaking

    def reset(self) -> None:
        self._vad.reset()
        self._pre_roll.clear()
        self._speaking = False
        self._speech_frames.clear()
        self._active_voice_frames = 0
        self._silence_frames = 0

    def _finalize_segment(self) -> SegmentEvent | None:
        audio = np.concatenate(self._speech_frames)
        voice_frames = self._active_voice_frames
        self._speaking = False
        self._speech_frames.clear()
        self._active_voice_frames = 0
        self._silence_frames = 0

        if voice_frames < self._min_speech_frames:
            return None

        return SegmentEvent(
            kind="speech_end",
            audio=audio,
            duration_ms=audio.size / float(self.sample_rate) * 1000.0,
        )

    def process_frame(self, frame: np.ndarray) -> SegmentEvent | None:
        """Process one 32 ms frame and return a SegmentEvent if state transitions or active."""
        frame_f32 = np.asarray(frame, dtype=np.float32).ravel()
        prob = self._vad.speech_probability(frame_f32)

        if not self._speaking:
            if prob >= self.threshold:
                self._speaking = True
                self._silence_frames = 0
                self._active_voice_frames = 1
                pre = self._pre_roll.read_all()
                self._pre_roll.clear()
                self._speech_frames = [pre, frame_f32] if pre.size > 0 else [frame_f32]
                audio = np.concatenate(self._speech_frames)
                return SegmentEvent(
                    kind="speech_start",
                    audio=audio,
                    duration_ms=audio.size / float(self.sample_rate) * 1000.0,
                )
            self._pre_roll.write(frame_f32)
            return None

        # Currently inside a speech segment
        self._speech_frames.append(frame_f32)
        if prob >= self.neg_threshold:
            self._active_voice_frames += 1
            self._silence_frames = 0
        else:
            self._silence_frames += 1

        reached_hangover = self._silence_frames >= self._hangover_frames
        reached_max = len(self._speech_frames) >= self._max_speech_frames
        if reached_hangover or reached_max:
            return self._finalize_segment()

        audio = np.concatenate(self._speech_frames)
        return SegmentEvent(
            kind="speech_active",
            audio=audio,
            duration_ms=audio.size / float(self.sample_rate) * 1000.0,
        )

    def flush(self) -> SegmentEvent | None:
        """Finalize any in-progress speech segment (e.g., at end of WAV stream)."""
        if not self._speaking or not self._speech_frames:
            return None
        return self._finalize_segment()
