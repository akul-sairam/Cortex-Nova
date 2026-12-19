"""Threaded streaming STT pipeline: Audio -> Silero VAD -> Offline ASR -> Callbacks."""

from __future__ import annotations

import math
import queue
import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

import numpy as np

from stt_engine.asr import OfflineASR
from stt_engine.audio import MicrophoneStream, iter_audio_frames, iter_wav_frames
from stt_engine.config import EngineConfig
from stt_engine.vad import SileroVAD, SpeechSegmenter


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


def _butterworth_highpass(
    samples: np.ndarray,
    sample_rate: int = 16000,
    cutoff_hz: float = 85.0,
) -> np.ndarray:
    """2nd-order Butterworth high-pass filter (-12 dB/oct) to suppress rumble/wind."""
    if samples.size < 3 or cutoff_hz <= 0.0 or cutoff_hz >= sample_rate * 0.45:
        return samples
    omega = 2.0 * math.pi * cutoff_hz / float(sample_rate)
    cos_w = math.cos(omega)
    sin_w = math.sin(omega)
    alpha = sin_w / math.sqrt(2.0)
    norm = 1.0 + alpha
    b0 = ((1.0 + cos_w) * 0.5) / norm
    b1 = -(1.0 + cos_w) / norm
    b2 = b0
    a1 = (-2.0 * cos_w) / norm
    a2 = (1.0 - alpha) / norm

    out = np.empty(samples.size, dtype=np.float32)
    x1 = x2 = y1 = y2 = 0.0
    for i in range(samples.size):
        x0 = float(samples[i])
        y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
        out[i] = y0
        x2 = x1
        x1 = x0
        y2 = y1
        y1 = y0
    return out


def _normalize_quiet_segment(samples: np.ndarray, min_rms: float = 0.004) -> np.ndarray:
    """Robust 99.8th-percentile quiet-mic boost (click-immune, noise-floor gated)."""
    if samples.size < 400:
        return samples
    rms = float(np.sqrt(np.mean(np.square(samples))))
    if rms < min_rms:
        return samples
    abs_vals = np.abs(samples)
    peak = float(np.max(abs_vals))
    if peak <= 0.0 or peak >= 0.35:
        return samples
    robust_amp = float(np.percentile(abs_vals, 99.8))
    ref = max(robust_amp, peak * 0.5)
    if ref <= 0.0 or ref >= 0.35:
        return samples
    gain = min(8.0, 0.70 / ref)
    if gain <= 1.05:
        return samples
    return np.clip(samples * gain, -0.99, 0.99).astype(np.float32, copy=False)


class STTPipeline:
    """Orchestrates low-latency offline speech-to-text on CPU."""

    def __init__(
        self,
        config: EngineConfig | None = None,
        on_event: Callable[[TranscriptionEvent], None] | None = None,
    ) -> None:
        self.config = config or EngineConfig()
        self.on_event = on_event

        self.vad = SileroVAD(
            model_path=self.config.resolved_vad_path(),
            sample_rate=self.config.sample_rate,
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
        self.asr = OfflineASR(
            model_dir=self.config.resolved_asr_dir(),
            compute_type=self.config.compute_type,
            cpu_threads=self.config.cpu_threads,
            num_workers=self.config.num_workers,
            beam_size=self.config.beam_size,
        )

        self._job_queue: queue.Queue[_ASRJob | None] = queue.Queue(maxsize=16)
        self._utterance_id = 0
        self._last_partial_time = 0.0
        self._last_partial_text = ""
        self._partial_lock = threading.Lock()
        self._stream_worker: threading.Thread | None = None
        self._worker_errors: list[Exception] = []

    def _get_partial_lock(self) -> threading.Lock:
        lock = getattr(self, "_partial_lock", None)
        if lock is None:
            lock = threading.Lock()
            self._partial_lock = lock
        return lock

    def _enqueue_job(self, job: _ASRJob) -> None:
        """Enqueue an ASR job, dropping stale partial jobs if CPU is behind."""
        if not job.is_final and self._job_queue.full():
            return
        if job.is_final and self._job_queue.full():
            # Drain non-final jobs to make room for the final utterance.
            kept: list[_ASRJob | None] = []
            while not self._job_queue.empty():
                try:
                    item = self._job_queue.get_nowait()
                    self._job_queue.task_done()
                    if item is None or item.is_final:
                        kept.append(item)
                except queue.Empty:
                    break
            for item in kept:
                try:
                    self._job_queue.put_nowait(item)
                except queue.Full:
                    break
        if job.is_final:
            self._job_queue.put(job)
        else:
            try:
                self._job_queue.put_nowait(job)
            except queue.Full:
                pass

    def _asr_worker(self, collected: list[TranscriptionEvent] | None = None) -> None:
        while True:
            job = self._job_queue.get()
            if job is None:
                self._job_queue.task_done()
                break
            try:
                # Skip stale partial if another job is already waiting for same utterance.
                if not job.is_final and not self._job_queue.empty():
                    continue

                # Use beam_size=1 for fast interim partials, full beam_size for accurate finals.
                seg_audio = _normalize_quiet_segment(job.audio) if job.is_final else job.audio
                result = self.asr.transcribe(
                    seg_audio,
                    sample_rate=self.config.sample_rate,
                    beam_size=None if job.is_final else 1,
                )
                if not result.text:
                    continue

                if not job.is_final:
                    with self._get_partial_lock():
                        if result.text == self._last_partial_text:
                            continue
                        self._last_partial_text = result.text

                event = TranscriptionEvent(
                    type="final" if job.is_final else "partial",
                    text=result.text,
                    utterance_id=job.utterance_id,
                    latency_ms=result.latency_ms,
                    audio_duration_s=result.audio_duration_s,
                    rtf=result.rtf,
                )
                if collected is not None:
                    collected.append(event)
                if self.on_event is not None:
                    self.on_event(event)
            except Exception as exc:
                self._worker_errors.append(exc)
            finally:
                self._job_queue.task_done()

    def _stop_asr_worker(self, worker: threading.Thread) -> None:
        if worker.is_alive():
            self._job_queue.put(None)
            worker.join()

        if not self._job_queue.empty():
            while True:
                try:
                    self._job_queue.get_nowait()
                    self._job_queue.task_done()
                except queue.Empty:
                    break
            raise RuntimeError("ASR worker stopped before completing queued transcription jobs")

        if self._worker_errors:
            error = self._worker_errors.pop(0)
            self._worker_errors.clear()
            raise RuntimeError(f"ASR worker failed: {error}") from error

    def _handle_frame(self, frame: np.ndarray) -> None:
        seg_event = self.segmenter.process_frame(frame, include_active_audio=False)
        if seg_event is None:
            return

        if seg_event.kind == "speech_start":
            self._utterance_id += 1
            self._last_partial_time = time.monotonic()
            with self._get_partial_lock():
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
                        audio=self.segmenter.active_audio(),
                    )
                )
            return

        if seg_event.kind == "speech_end":
            with self._get_partial_lock():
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
        self._worker_errors.clear()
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
            self._stop_asr_worker(worker)

    def run_wav(self, wav_path: Path, realtime: bool = False) -> list[TranscriptionEvent]:
        """Process a WAV file through the full VAD + ASR pipeline."""
        events: list[TranscriptionEvent] = []
        self.segmenter.reset()
        self._worker_errors.clear()
        worker = threading.Thread(target=self._asr_worker, args=(events,), daemon=True)
        worker.start()

        try:
            for frame in iter_wav_frames(
                wav_path,
                sample_rate=self.config.sample_rate,
                frame_samples=self.config.frame_samples,
                realtime=realtime,
            ):
                self._handle_frame(frame)

            self._flush_tail()
        finally:
            self._stop_asr_worker(worker)

        return events

    def run_audio_samples(
        self,
        audio: np.ndarray,
        realtime: bool = False,
        fallback_full_if_non_silent: bool = False,
    ) -> list[TranscriptionEvent]:
        """Process an in-memory 16 kHz mono float32 array directly without extra worker threads."""
        samples = np.asarray(audio, dtype=np.float32).ravel()
        if samples.size == 0:
            return []

        # Remove DC bias and suppress low-frequency rumble before silence/VAD gating.
        mean_val = float(np.mean(samples))
        if abs(mean_val) > 1e-6:
            samples = (samples - mean_val).astype(np.float32, copy=False)
        samples = _butterworth_highpass(samples, sample_rate=self.config.sample_rate, cutoff_hz=85.0)

        rms = float(np.sqrt(np.mean(np.square(samples))))
        peak = float(np.max(np.abs(samples)))
        # Reject dead silence / mic floor static before Silero VAD or Whisper can hallucinate.
        if rms < 0.002 or peak < 0.015:
            return []

        # Robust percentile quiet-mic normalization so a single mic click doesn't block boosting.
        samples = _normalize_quiet_segment(samples, min_rms=0.002)

        events: list[TranscriptionEvent] = []
        self.segmenter.reset()
        utterance_id = 0

        for frame in iter_audio_frames(
            samples,
            sample_rate=self.config.sample_rate,
            frame_samples=self.config.frame_samples,
            realtime=realtime,
        ):
            seg_event = self.segmenter.process_frame(frame, include_active_audio=False)
            if seg_event is None:
                continue
            if seg_event.kind == "speech_start":
                utterance_id += 1
            elif seg_event.kind == "speech_end":
                res = self.asr.transcribe(seg_event.audio, sample_rate=self.config.sample_rate)
                if res.text:
                    ev = TranscriptionEvent(
                        type="final",
                        text=res.text,
                        utterance_id=utterance_id,
                        latency_ms=res.latency_ms,
                        audio_duration_s=res.audio_duration_s,
                        rtf=res.rtf,
                    )
                    events.append(ev)
                    if self.on_event is not None:
                        self.on_event(ev)

        tail = self.segmenter.flush()
        if tail is not None:
            res = self.asr.transcribe(tail.audio, sample_rate=self.config.sample_rate)
            if res.text:
                ev = TranscriptionEvent(
                    type="final",
                    text=res.text,
                    utterance_id=utterance_id,
                    latency_ms=res.latency_ms,
                    audio_duration_s=res.audio_duration_s,
                    rtf=res.rtf,
                )
                events.append(ev)
                if self.on_event is not None:
                    self.on_event(ev)

        finals = [e for e in events if e.type == "final" and e.text]
        if not finals and fallback_full_if_non_silent:
            utterance_id += 1
            res = self.asr.transcribe(samples, sample_rate=self.config.sample_rate)
            if res.text:
                ev = TranscriptionEvent(
                    type="final",
                    text=res.text,
                    utterance_id=utterance_id,
                    latency_ms=res.latency_ms,
                    audio_duration_s=res.audio_duration_s,
                    rtf=res.rtf,
                )
                events.append(ev)
                if self.on_event is not None:
                    self.on_event(ev)

        return events

    def start_stream_session(self) -> None:
        """Start an external-frame streaming session (e.g., from WebSocket audio)."""
        if self._stream_worker is not None and self._stream_worker.is_alive():
            return
        while not self._job_queue.empty():
            try:
                self._job_queue.get_nowait()
                self._job_queue.task_done()
            except queue.Empty:
                break
        self._utterance_id = 0
        self._last_partial_time = 0.0
        with self._get_partial_lock():
            self._last_partial_text = ""
        self._worker_errors.clear()
        self.segmenter.reset()
        self._stream_worker = threading.Thread(target=self._asr_worker, daemon=True)
        self._stream_worker.start()

    def push_audio_frame(self, frame: np.ndarray) -> None:
        """Push a 512-sample 16 kHz float32 mono frame into the active stream session."""
        self._handle_frame(frame)

    def stop_stream_session(self) -> None:
        """Flush any active utterance and stop the external-frame worker."""
        self._flush_tail()
        worker = self._stream_worker
        if worker is not None:
            try:
                self._stop_asr_worker(worker)
            finally:
                self._stream_worker = None
                self.segmenter.reset()
        while not self._job_queue.empty():
            try:
                self._job_queue.get_nowait()
                self._job_queue.task_done()
            except queue.Empty:
                break
