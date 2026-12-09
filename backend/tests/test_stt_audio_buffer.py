"""Unit tests for AudioRingBuffer and WAV loading."""

import wave
from pathlib import Path

import numpy as np

from stt_engine.audio import AudioRingBuffer, iter_wav_frames, load_wav_mono_float32


def test_ring_buffer_wraparound() -> None:
    buf = AudioRingBuffer(capacity_samples=6)
    buf.write(np.array([1, 2, 3, 4], dtype=np.float32))
    np.testing.assert_allclose(buf.read_all(), [1, 2, 3, 4])

    buf.write(np.array([5, 6, 7, 8], dtype=np.float32))
    np.testing.assert_allclose(buf.read_all(), [3, 4, 5, 6, 7, 8])

    buf.clear()
    assert buf.size == 0
    assert buf.read_all().size == 0


def test_wav_load_and_frame_iteration(tmp_path: Path) -> None:
    wav_path = tmp_path / "sample.wav"
    sr = 16000
    samples = (np.sin(2 * np.pi * 440 * np.arange(1000) / sr) * 10000).astype(np.int16)

    with wave.open(str(wav_path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(samples.tobytes())

    loaded = load_wav_mono_float32(wav_path, target_sr=16000)
    assert loaded.dtype == np.float32
    assert loaded.size == 1000

    frames = list(iter_wav_frames(wav_path, sample_rate=16000, frame_samples=512))
    assert len(frames) == 2
    assert all(f.shape == (512,) for f in frames)
