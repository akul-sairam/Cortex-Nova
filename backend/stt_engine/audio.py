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


def _resample_mono_float32(audio: np.ndarray, src_sr: int, target_sr: int) -> np.ndarray:
    """Resample 1D float32 mono audio from src_sr to target_sr."""
    if src_sr == target_sr or audio.size == 0:
        return audio.astype(np.float32, copy=False)
    duration = audio.size / float(src_sr)
    target_len = max(1, int(round(duration * target_sr)))
    x_old = np.linspace(0.0, 1.0, num=audio.size, endpoint=False)
    x_new = np.linspace(0.0, 1.0, num=target_len, endpoint=False)
    return np.interp(x_new, x_old, audio).astype(np.float32)


def _decode_wav_stream(stream: Any, target_sr: int = 16000) -> np.ndarray:
    """Decode a PCM WAV file path or in-memory stream as 1D float32 mono audio."""
    with wave.open(stream, "rb") as wf:
        channels = wf.getnchannels()
        sampwidth = wf.getsampwidth()
        src_sr = wf.getframerate()
        n_frames = wf.getnframes()
        raw = wf.readframes(n_frames)

    if sampwidth == 2:
        audio = np.frombuffer(raw, dtype=np.int16).astype(np.float32) / 32768.0
    elif sampwidth == 4:
        audio = np.frombuffer(raw, dtype=np.int32).astype(np.float32) / 2147483648.0
    elif sampwidth == 3:
        # 24-bit signed little-endian PCM
        raw_u8 = np.frombuffer(raw, dtype=np.uint8).reshape(-1, 3)
        padded = np.zeros((raw_u8.shape[0], 4), dtype=np.uint8)
        padded[:, 1:4] = raw_u8
        samples_i32 = padded.view("<i4").reshape(-1) >> 8
        audio = samples_i32.astype(np.float32) / 8388608.0
    elif sampwidth == 1:
        audio = (np.frombuffer(raw, dtype=np.uint8).astype(np.float32) - 128.0) / 128.0
    else:
        raise ValueError(f"Unsupported WAV sample width: {sampwidth} bytes")

    if channels > 1:
        audio = audio.reshape(-1, channels).mean(axis=1)

    return _resample_mono_float32(audio, src_sr, target_sr)


def load_wav_mono_float32(path: Path, target_sr: int = 16000) -> np.ndarray:
    """Load a PCM WAV file as 1D float32 mono audio at target_sr."""
    return _decode_wav_stream(str(path), target_sr=target_sr)


def decode_audio_bytes_to_mono_float32(
    audio_bytes: bytes,
    target_sr: int = 16000,
    filename: str | None = None,
) -> tuple[np.ndarray, str]:
    """Decode in-memory audio bytes (WAV, WebM, Ogg, M4A, MP4, 3GP, AAC) to 16 kHz float32 mono.

    Uses zero-copy io.BytesIO streams with zero disk writes.
    Returns (mono_float32_samples, detected_container_label).
    """
    if not audio_bytes:
        return np.empty(0, dtype=np.float32), "empty"

    # 1. Fast path for standard RIFF/WAV PCM payloads
    if audio_bytes[:4] == b"RIFF" and audio_bytes[8:12] == b"WAVE":
        try:
            audio = _decode_wav_stream(io.BytesIO(audio_bytes), target_sr=target_sr)
            return audio, "wav"
        except Exception:
            pass  # Fall through to PyAV/soundfile for compressed WAV codecs (e.g. ADPCM/float)

    # 2. Universal container/codec decoding in RAM via PyAV (WebM/Opus, Ogg, M4A/AAC, MP4, 3GP)
    try:
        import av

        container_format = None
        if filename and "." in filename:
            ext = filename.rsplit(".", 1)[-1].lower()
            fmt_aliases = {
                "webm": "webm",
                "ogg": "ogg",
                "opus": "ogg",
                "m4a": "mov",
                "mp4": "mp4",
                "3gp": "3gp",
                "wav": "wav",
                "aac": "aac",
            }
            container_format = fmt_aliases.get(ext)

        def _decode_with_pyav(fmt: str | None) -> tuple[np.ndarray, str]:
            buf = io.BytesIO(audio_bytes)
            with av.open(buf, format=fmt) as container:
                resampler = av.AudioResampler(format="flt", layout="mono", rate=target_sr)
                chunks: list[np.ndarray] = []
                for frame in container.decode(audio=0):
                    for resampled in resampler.resample(frame):
                        arr = resampled.to_ndarray()
                        if arr.ndim > 1:
                            arr = arr.reshape(-1)
                        chunks.append(arr.astype(np.float32, copy=False))
                for flushed in resampler.resample(None):
                    arr = flushed.to_ndarray()
                    if arr.ndim > 1:
                        arr = arr.reshape(-1)
                    chunks.append(arr.astype(np.float32, copy=False))
                fmt_name = container.format.name if container.format else (fmt or "av")
            if not chunks:
                return np.empty(0, dtype=np.float32), fmt_name
            return np.concatenate(chunks).astype(np.float32, copy=False), fmt_name

        try:
            return _decode_with_pyav(None)
        except Exception:
            if container_format:
                return _decode_with_pyav(container_format)
            raise
    except ImportError:
        pass
    except Exception as pyav_err:
        # Try soundfile fallback before raising
        try:
            import soundfile as sf

            data, src_sr = sf.read(io.BytesIO(audio_bytes), dtype="float32", always_2d=False)
            if getattr(data, "ndim", 1) > 1:
                data = data.mean(axis=1)
            return _resample_mono_float32(np.asarray(data, dtype=np.float32), int(src_sr), target_sr), "soundfile"
        except Exception:
            raise ValueError(f"Unsupported or corrupted audio stream: {pyav_err}") from pyav_err

    # 3. Soundfile fallback if PyAV is absent
    import soundfile as sf

    data, src_sr = sf.read(io.BytesIO(audio_bytes), dtype="float32", always_2d=False)
    if getattr(data, "ndim", 1) > 1:
        data = data.mean(axis=1)
    return _resample_mono_float32(np.asarray(data, dtype=np.float32), int(src_sr), target_sr), "soundfile"


def iter_audio_frames(
    audio: np.ndarray,
    sample_rate: int = 16000,
    frame_samples: int = 512,
    realtime: bool = False,
) -> Iterator[np.ndarray]:
    """Yield padded frame_samples-sized float32 chunks from an in-memory 1D audio array."""
    frame_duration = frame_samples / float(sample_rate)
    for start in range(0, audio.size, frame_samples):
        chunk = audio[start : start + frame_samples]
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
