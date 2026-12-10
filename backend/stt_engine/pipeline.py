"""Threaded streaming STT pipeline: Audio -> Silero VAD -> Offline ASR -> Callbacks."""

from __future__ import annotations

import threading
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

import numpy as np

from stt_engine.asr import OfflineASR
from stt_engine.audio import (
    MicrophoneStream,
    decode_audio_bytes_to_mono_float32,
    iter_audio_frames,
    iter_wav_frames,
    load_wav_mono_float32,
)
from stt_engine.config import EngineConfig
from stt_engine.vad import SileroVAD, SpeechSegmenter, VADBackend


@dataclass(slots=True)
class TranscriptionEvent:
    """Real-time partial or final transcription event."""

    type: Literal["partial", "final"]
    text: str
    utterance_id: int
    latency_ms: float
    audio_duration_s: float
    rtf: float


@dataclass(slots=True)
class _ASRJob:
    utterance_id: int
    is_final: bool
    audio: np.ndarray


class STTPipeline:
    """Orchestrates low-latency offline speech-to-text on CPU."""

    def __init__(
        self,
        config: EngineConfig | None = None,
        on_event: Callable[[TranscriptionEvent], None] | None = None,
        vad: VADBackend | None = None,
        asr: OfflineASR | None = None,
    ) -> None:
        self.config = config or EngineConfig()
        self.on_event = on_event

        self.vad: VADBackend = (
            vad
            if vad is not None
            else SileroVAD(
                model_path=self.config.resolved_vad_path(),
                sample_rate=self.config.sample_rate,
            )
        )
        self.segmenter = SpeechSegmenter(
            vad=self.vad,
            sample_rate=self.config.sample_rate,
            frame_samples=self.config.frame_samples,
            threshold=self.config.vad_threshold,
            neg_threshold=self.config.vad_neg_threshold,
            pre_roll_ms=self.config.pre_roll_ms,
            silence_hangover_ms=self.config.silence_hangover_ms,
            min_speech_ms=self.config.min_speech_ms,
            max_speech_ms=self.config.max_speech_ms,
        )
        self.asr = (
            asr
            if asr is not None
            else OfflineASR(
                model_dir=self.config.resolved_asr_dir(),
                compute_type=self.config.compute_type,
                cpu_threads=self.config.cpu_threads,
                num_workers=self.config.num_workers,
                beam_size=self.config.beam_size,
            )
        )

        self._cond = threading.Condition()
        self._pending_partial: _ASRJob | None = None
        self._final_queue: deque[_ASRJob] = deque()
        self._stop_requested = False
        self._cancelled = False
        self.coalesced_partials = 0

        self._utterance_id = 0
        self._last_partial_time = 0.0
        self._last_partial_text = ""
        self._prev_partial_words: dict[int, list[str]] = {}
        self._stable_prefix_words: dict[int, list[str]] = {}
        self._stream_worker: threading.Thread | None = None

    def _reset_scheduler(self) -> None:
        with self._cond:
            self._pending_partial = None
            self._final_queue.clear()
            self._stop_requested = False
            self._cancelled = False
        self.coalesced_partials = 0
        self._utterance_id = 0
        self._last_partial_time = 0.0
        self._last_partial_text = ""
        self._prev_partial_words.clear()
        self._stable_prefix_words.clear()

    def _stabilize_partial(self, utterance_id: int, raw_text: str) -> str:
        """Apply conservative local-agreement stabilization so partial prefixes don't flicker."""
        words = raw_text.split()
        if not words:
            return ""
        prev_words = self._prev_partial_words.get(utterance_id, [])
        lcp = 0
        for a, b in zip(prev_words, words):
            if a.lower() == b.lower():
                lcp += 1
            else:
                break

        locked = self._stable_prefix_words.get(utterance_id, [])
        if lcp > len(locked):
            locked = words[:lcp]
            self._stable_prefix_words[utterance_id] = locked

        self._prev_partial_words[utterance_id] = words
        if locked and len(words) >= len(locked):
            merged = locked + words[len(locked) :]
            return " ".join(merged)
        return raw_text

    def _enqueue_job(self, job: _ASRJob) -> None:
        """Coalesce partial jobs to keep only the latest buffer while queuing all finals."""
        with self._cond:
            if self._cancelled:
                return
            if job.is_final:
                if (
                    self._pending_partial is not None
                    and self._pending_partial.utterance_id <= job.utterance_id
                ):
                    self._pending_partial = None
                self._final_queue.append(job)
            else:
                if self._pending_partial is not None:
                    self.coalesced_partials += 1
                self._pending_partial = job
            self._cond.notify()

    def _next_job(self) -> _ASRJob | None:
        with self._cond:
            while not self._cancelled:
                if self._final_queue:
                    return self._final_queue.popleft()
                if self._stop_requested:
                    # Drop stale partials once stop completes unless no final was produced
                    self._pending_partial = None
                    return None
                if self._pending_partial is not None:
                    job = self._pending_partial
                    self._pending_partial = None
                    return job
                self._cond.wait(timeout=0.1)
            return None

    def _asr_worker(self, collected: list[TranscriptionEvent] | None = None) -> None:
        while True:
            job = self._next_job()
            if job is None:
                break
            if self._cancelled:
                break

            # Use beam_size=1 for fast interim partials, full beam_size for accurate finals.
            result = self.asr.transcribe(
                job.audio,
                sample_rate=self.config.sample_rate,
                beam_size=None if job.is_final else 1,
            )
            if self._cancelled or not result.text:
                continue

            emitted_text = result.text
            if not job.is_final:
                emitted_text = self._stabilize_partial(job.utterance_id, result.text)
                if emitted_text == self._last_partial_text:
                    continue
                self._last_partial_text = emitted_text
            else:
                self._prev_partial_words.pop(job.utterance_id, None)
                self._stable_prefix_words.pop(job.utterance_id, None)

            event = TranscriptionEvent(
                type="final" if job.is_final else "partial",
                text=emitted_text,
                utterance_id=job.utterance_id,
                latency_ms=result.latency_ms,
                audio_duration_s=result.audio_duration_s,
                rtf=result.rtf,
            )
            if collected is not None:
                collected.append(event)
            if self.on_event is not None:
                self.on_event(event)

    def _handle_frame(self, frame: np.ndarray) -> None:
        seg_event = self.segmenter.process_frame(frame)
        if seg_event is None:
            return

        if seg_event.kind == "speech_start":
            self._utterance_id += 1
            self._last_partial_time = time.monotonic()
            self._last_partial_text = ""
            return

        if seg_event.kind == "speech_active":
            if not self.config.enable_partials:
                return
            now = time.monotonic()
            elapsed_ms = (now - self._last_partial_time) * 1000.0
            if (
                elapsed_ms >= self.config.partial_interval_ms
                and seg_event.duration_ms >= self.config.min_partial_audio_ms
            ):
                self._last_partial_time = now
                self._enqueue_job(
                    _ASRJob(
                        utterance_id=self._utterance_id,
                        is_final=False,
                        audio=seg_event.audio,
                    )
                )
            return

        if seg_event.kind == "speech_end":
            self._last_partial_text = ""
            self._enqueue_job(
                _ASRJob(
                    utterance_id=self._utterance_id,
                    is_final=True,
                    audio=seg_event.audio,
                )
            )

    def _flush_tail(self) -> None:
        tail = self.segmenter.flush()
        if tail is not None:
            self._enqueue_job(
                _ASRJob(
                    utterance_id=self._utterance_id,
                    is_final=True,
                    audio=tail.audio,
                )
            )

    def run_microphone(self, stop_event: threading.Event | None = None) -> None:
        """Capture live microphone audio and emit transcription events until stopped."""
        stop = stop_event or threading.Event()
        self.segmenter.reset()
        self._reset_scheduler()
        worker = threading.Thread(target=self._asr_worker, daemon=True)
        worker.start()

        mic = MicrophoneStream(
            sample_rate=self.config.sample_rate,
            frame_samples=self.config.frame_samples,
            device=self.config.device,
        )
        try:
            with mic:
                while not stop.is_set():
                    frame = mic.read_frame(timeout=0.1)
                    if frame is not None:
                        self._handle_frame(frame)
        finally:
            self._flush_tail()
            with self._cond:
                self._stop_requested = True
                self._cond.notify_all()
            worker.join(timeout=10.0)

    def run_audio_array(
        self,
        audio: np.ndarray,
        realtime: bool = False,
        finals_only: bool = True,
    ) -> list[TranscriptionEvent]:
        """Process an in-memory 1D float32 mono audio buffer through VAD + ASR."""
        events: list[TranscriptionEvent] = []
        self.segmenter.reset()
        self._reset_scheduler()
        prev_partials = self.config.enable_partials
        if finals_only:
            self.config.enable_partials = False
        worker = threading.Thread(target=self._asr_worker, args=(events,), daemon=True)
        worker.start()

        try:
            for frame in iter_audio_frames(
                audio,
                sample_rate=self.config.sample_rate,
                frame_samples=self.config.frame_samples,
                realtime=realtime,
            ):
                self._handle_frame(frame)

            self._flush_tail()
        finally:
            with self._cond:
                self._stop_requested = True
                self._cond.notify_all()
            worker.join(timeout=30.0)
            self.config.enable_partials = prev_partials

        return events

    def run_audio_bytes(
        self,
        audio_bytes: bytes,
        filename: str | None = None,
    ) -> tuple[list[TranscriptionEvent], dict[str, Any]]:
        """Decode and transcribe in-memory audio bytes (WAV/WebM/Ogg/M4A/MP4/3GP) without disk I/O."""
        audio, container_fmt = decode_audio_bytes_to_mono_float32(
            audio_bytes,
            target_sr=self.config.sample_rate,
            filename=filename,
        )
        duration_s = audio.size / float(self.config.sample_rate) if audio.size else 0.0
        events = self.run_audio_array(audio, realtime=False, finals_only=True)
        return events, {
            "audio_duration_s": duration_s,
            "container_format": container_fmt,
            "total_samples": int(audio.size),
        }

    def run_wav(self, wav_path: Path, realtime: bool = False) -> list[TranscriptionEvent]:
        """Process a WAV file through the full VAD + ASR pipeline."""
        audio = load_wav_mono_float32(wav_path, target_sr=self.config.sample_rate)
        return self.run_audio_array(audio, realtime=realtime, finals_only=False)

    def start_stream_session(self) -> None:
        """Start an external-frame streaming session (e.g., from WebSocket audio)."""
        if self._stream_worker is not None and self._stream_worker.is_alive():
            return
        self.segmenter.reset()
        self._reset_scheduler()
        self._stream_worker = threading.Thread(target=self._asr_worker, daemon=True)
        self._stream_worker.start()

    def push_audio_frame(self, frame: np.ndarray) -> None:
        """Push a 512-sample 16 kHz float32 mono frame into the active stream session."""
        self._handle_frame(frame)

    def stop_stream_session(self) -> None:
        """Flush any active utterance and stop the external-frame worker cleanly."""
        self._flush_tail()
        with self._cond:
            self._stop_requested = True
            self._cond.notify_all()
        if self._stream_worker is not None:
            self._stream_worker.join(timeout=10.0)
            self._stream_worker = None
        self.segmenter.reset()

    def cancel_stream_session(self) -> None:
        """Cancel immediately, discard pending audio/partials, and stop worker without flushing."""
        with self._cond:
            self._cancelled = True
            self._pending_partial = None
            self._final_queue.clear()
            self._cond.notify_all()
        if self._stream_worker is not None:
            self._stream_worker.join(timeout=10.0)
            self._stream_worker = None
        self.segmenter.reset()
