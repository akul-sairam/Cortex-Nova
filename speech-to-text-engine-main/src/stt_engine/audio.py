"""Audio capture, ring buffer, and WAV file streaming utilities."""

from __future__ import annotations

import io
import queue
import time
import wave
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import numpy as np


class AudioRingBuffer:
    """Fixed-capacity 1D float32 ring buffer for pre-roll audio."""

    def __init__(self, capacity_samples: int) -> None:
        if capacity_samples <= 0:
            raise ValueError("capacity_samples must be positive")
        self._capacity = capacity_samples
        self._buf = np.zeros(capacity_samples, dtype=np.float32)
        self._write_pos = 0
        self._size = 0

    @property
    def capacity(self) -> int:
        return self._capacity

    @property
    def size(self) -> int:
        return self._size

    def write(self, samples: np.ndarray) -> None:
        """Append 1D float32 samples, overwriting oldest data if full."""
        data = np.asarray(samples, dtype=np.float32).ravel()
        n = data.size
        if n == 0:
            return
        if n >= self._capacity:
            self._buf[:] = data[-self._capacity :]
            self._write_pos = 0
            self._size = self._capacity
            return

        end_space = self._capacity - self._write_pos
        if n <= end_space:
            self._buf[self._write_pos : self._write_pos + n] = data
        else:
            self._buf[self._write_pos :] = data[:end_space]
            self._buf[: n - end_space] = data[end_space:]

        self._write_pos = (self._write_pos + n) % self._capacity
        self._size = min(self._capacity, self._size + n)

    def read_all(self) -> np.ndarray:
        """Return buffered samples in chronological order."""
        if self._size == 0:
            return np.empty(0, dtype=np.float32)
        if self._size < self._capacity:
            return self._buf[: self._size].copy()
        return np.concatenate(
            (self._buf[self._write_pos :], self._buf[: self._write_pos])
        )

    def clear(self) -> None:
        self._buf.fill(0.0)
        self._write_pos = 0
        self._size = 0


def list_input_devices() -> list[dict[str, Any]]:
    """Return available audio input devices via sounddevice."""
    try:
        import sounddevice as sd

        devices = sd.query_devices()
    except OSError:
        return []

    result: list[dict[str, Any]] = []
    for idx, dev in enumerate(devices):
        if dev.get("max_input_channels", 0) > 0:
            result.append(
                {
                    "index": idx,
                    "name": dev["name"],
                    "channels": dev["max_input_channels"],
                    "default_samplerate": dev["default_samplerate"],
                }
            )
    return result


class MicrophoneStream:
    """Live microphone capture yielding fixed-size 16 kHz mono float32 frames.

    Uses sounddevice (PortAudio) when available, and automatically falls back
    to parecord / pw-record / arecord on Linux if PortAudio is not installed.
    """

    def __init__(
        self,
        sample_rate: int = 16000,
        frame_samples: int = 512,
        device: int | str | None = None,
        max_queue_frames: int = 256,
    ) -> None:
        self.sample_rate = sample_rate
        self.frame_samples = frame_samples
        self.device = device
        self._queue: queue.Queue[np.ndarray] = queue.Queue(maxsize=max_queue_frames)
        self._stream: Any = None
        self._proc: Any = None
        self._reader_thread: Any = None
        self._running = False

    def _enqueue_frame(self, mono: np.ndarray) -> None:
        try:
            self._queue.put_nowait(mono)
        except queue.Full:
            try:
                self._queue.get_nowait()
            except queue.Empty:
                pass
            try:
                self._queue.put_nowait(mono)
            except queue.Full:
                pass

    def _audio_callback(
        self,
        indata: np.ndarray,
        frames: int,
        time_info: Any,
        status: Any,
    ) -> None:
        del frames, time_info, status
        mono = indata[:, 0].copy() if indata.ndim > 1 else indata.copy()
        self._enqueue_frame(mono)

    def _start_subprocess_fallback(self) -> None:
        import shutil
        import subprocess
        import threading

        cmd: list[str] | None = None
        if shutil.which("parecord"):
            cmd = [
                "parecord",
                "--raw",
                f"--rate={self.sample_rate}",
                "--channels=1",
                "--format=s16le",
                "--latency-msec=32",
            ]
        elif shutil.which("pw-record"):
            cmd = [
                "pw-record",
                f"--rate={self.sample_rate}",
                "--channels=1",
                "--format=s16",
                "-",
            ]
        elif shutil.which("arecord"):
            cmd = [
                "arecord",
                "-q",
                "-f",
                "S16_LE",
                "-r",
                str(self.sample_rate),
                "-c",
                "1",
                "-t",
                "raw",
                "-",
            ]

        if cmd is None:
            raise RuntimeError(
                "PortAudio library not found and no fallback recorder (parecord/pw-record/arecord) is available."
            )

        self._proc = subprocess.Popen(
            cmd,
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
        )
        frame_bytes = self.frame_samples * 2  # int16 mono

        def _read_loop() -> None:
            assert self._proc is not None and self._proc.stdout is not None
            while self._running:
                raw = self._proc.stdout.read(frame_bytes)
                if not raw or len(raw) < frame_bytes:
                    break
                samples = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
                self._enqueue_frame(samples)

        self._reader_thread = threading.Thread(target=_read_loop, daemon=True)
        self._reader_thread.start()

    def start(self) -> None:
        if self._running:
            return
        self._running = True
        try:
            import sounddevice as sd

            self._stream = sd.InputStream(
                samplerate=self.sample_rate,
                channels=1,
                dtype="float32",
                blocksize=self.frame_samples,
                device=self.device,
                callback=self._audio_callback,
            )
            self._stream.start()
        except OSError:
            self._stream = None
            self._start_subprocess_fallback()

    def stop(self) -> None:
        self._running = False
        if self._stream is not None:
            try:
                self._stream.stop()
                self._stream.close()
            finally:
                self._stream = None
        if self._proc is not None:
            try:
                self._proc.terminate()
                self._proc.wait(timeout=2.0)
            except Exception:
                self._proc.kill()
            finally:
                self._proc = None
        if self._reader_thread is not None:
            self._reader_thread.join(timeout=2.0)
            self._reader_thread = None

    def read_frame(self, timeout: float = 0.1) -> np.ndarray | None:
        """Read the next frame, or None on timeout."""
        try:
            return self._queue.get(timeout=timeout)
        except queue.Empty:
            return None

    def __enter__(self) -> MicrophoneStream:
        self.start()
        return self

    def __exit__(self, exc_type: Any, exc_val: Any, exc_tb: Any) -> None:
        self.stop()


def _pcm_bytes_to_float32(raw: bytes, sampwidth: int, channels: int) -> np.ndarray:
    """Convert raw PCM bytes into 1D mono float32 samples normalized to [-1, 1]."""
    if sampwidth == 2:
        audio = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    elif sampwidth == 4:
        audio = np.frombuffer(raw, dtype=np.int32).astype(np.float32) / 2147483648.0
    elif sampwidth == 1:
        audio = (np.frombuffer(raw, dtype=np.uint8).astype(np.float32) - 128.0) / 128.0
    else:
        raise ValueError(f"Unsupported WAV sample width: {sampwidth} bytes")

    if channels > 1:
        audio = audio.reshape(-1, channels).mean(axis=1)
    return audio.astype(np.float32, copy=False)


def _resample_mono_float32(audio: np.ndarray, src_sr: int, target_sr: int) -> np.ndarray:
    """Resample 1D float32 mono audio to target_sr using linear interpolation."""
    if src_sr == target_sr or audio.size == 0:
        return audio.astype(np.float32, copy=False)
    duration = audio.size / float(src_sr)
    target_len = int(round(duration * target_sr))
    if target_len <= 0:
        return np.empty(0, dtype=np.float32)
    x_old = np.linspace(0.0, 1.0, num=audio.size, endpoint=False)
    x_new = np.linspace(0.0, 1.0, num=target_len, endpoint=False)
    return np.interp(x_new, x_old, audio).astype(np.float32)


def _decode_wave_stream(stream: Any, target_sr: int) -> np.ndarray:
    with wave.open(stream, "rb") as wf:
        channels = wf.getnchannels()
        sampwidth = wf.getsampwidth()
        src_sr = wf.getframerate()
        n_frames = wf.getnframes()
        raw = wf.readframes(n_frames)
    audio = _pcm_bytes_to_float32(raw, sampwidth, channels)
    return _resample_mono_float32(audio, src_sr, target_sr)


def load_wav_mono_float32(path: Path, target_sr: int = 16000) -> np.ndarray:
    """Load a PCM WAV file as 1D float32 mono audio at target_sr."""
    return _decode_wave_stream(str(path), target_sr)


def decode_audio_bytes_to_mono_float32(
    data: bytes,
    filename: str = "",
    target_sr: int = 16000,
) -> np.ndarray:
    """Decode in-memory WAV or compressed audio (.mp4/.m4a/.aac/.ogg/.webm) to 16 kHz mono float32."""
    del filename  # Magic bytes / PyAV container probing handles format detection safely.
    if not data:
        raise ValueError("Audio payload is empty")

    if len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WAVE":
        try:
            return _decode_wave_stream(io.BytesIO(data), target_sr)
        except (wave.Error, ValueError):
            # Fall through to PyAV for 24-bit PCM, IEEE float32, or extended WAV chunks.
            pass

    try:
        import av
    except ImportError as exc:
        raise RuntimeError(
            "PyAV (`av`) is required to decode non-WAV audio containers (.mp4/.m4a/.ogg)."
        ) from exc

    chunks: list[np.ndarray] = []
    resampler = av.AudioResampler(format="flt", layout="mono", rate=target_sr)
    with av.open(io.BytesIO(data), mode="r") as container:
        audio_streams = [s for s in container.streams if s.type == "audio"]
        if not audio_streams:
            raise ValueError("No audio stream found in uploaded file")
        stream = audio_streams[0]
        for packet in container.demux(stream):
            for frame in packet.decode():
                for out_frame in resampler.resample(frame):
                    arr = out_frame.to_ndarray()
                    chunks.append(arr.reshape(-1).astype(np.float32, copy=False))
        for out_frame in resampler.resample(None):
            arr = out_frame.to_ndarray()
            chunks.append(arr.reshape(-1).astype(np.float32, copy=False))

    if not chunks:
        return np.empty(0, dtype=np.float32)
    return np.clip(np.concatenate(chunks), -1.0, 1.0).astype(np.float32, copy=False)


def iter_audio_frames(
    audio: np.ndarray,
    sample_rate: int = 16000,
    frame_samples: int = 512,
    realtime: bool = False,
) -> Iterator[np.ndarray]:
    """Yield padded frame_samples-sized float32 chunks from a 1D mono array."""
    samples = np.asarray(audio, dtype=np.float32).ravel()
    frame_duration = frame_samples / float(sample_rate)
    for start in range(0, samples.size, frame_samples):
        chunk = samples[start : start + frame_samples]
        if chunk.size < frame_samples:
            chunk = np.pad(chunk, (0, frame_samples - chunk.size), mode="constant")
        yield chunk
        if realtime:
            time.sleep(frame_duration)


def iter_wav_frames(
    path: Path,
    sample_rate: int = 16000,
    frame_samples: int = 512,
    realtime: bool = False,
) -> Iterator[np.ndarray]:
    """Yield padded frame_samples-sized float32 chunks from a WAV file."""
    audio = load_wav_mono_float32(path, target_sr=sample_rate)
    yield from iter_audio_frames(
        audio,
        sample_rate=sample_rate,
        frame_samples=frame_samples,
        realtime=realtime,
    )
