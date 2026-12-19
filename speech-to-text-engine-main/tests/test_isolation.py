"""Unit tests for lightweight spectral denoising, siren rejection, and speaker diarization."""

from __future__ import annotations

import numpy as np

from stt_engine.isolation import (
    AcousticSpeakerEmbedder,
    cosine_similarity,
    denoise_spectral_gate,
    diarize_and_isolate,
    estimate_snr_db,
    is_siren_or_tone,
)


def _burst_signal(freq: float, dur_s: float = 1.2, sr: int = 16000) -> np.ndarray:
    t = np.arange(int(dur_s * sr), dtype=np.float32) / float(sr)
    # Multi-harmonic speech-like burst modulated at ~4 Hz syllable rate.
    wave = (
        0.5 * np.sin(2.0 * np.pi * freq * t)
        + 0.3 * np.sin(2.0 * np.pi * (freq * 2.0) * t)
        + 0.2 * np.sin(2.0 * np.pi * (freq * 3.0) * t)
        + 0.12 * np.sin(2.0 * np.pi * (freq * 4.5) * t)
    )
    env = 0.5 + 0.5 * np.sin(2.0 * np.pi * 3.5 * t)
    return (0.28 * wave * env).astype(np.float32)


def test_spectral_denoiser_improves_snr() -> None:
    rng = np.random.default_rng(123)
    silence = np.zeros(16000, dtype=np.float32)
    speech = _burst_signal(320.0, dur_s=2.0)
    clean = np.concatenate([silence, speech, silence])
    noisy = clean + (0.04 * rng.standard_normal(clean.size)).astype(np.float32)

    cleaned = denoise_spectral_gate(noisy)
    assert estimate_snr_db(cleaned) > estimate_snr_db(noisy) + 1.5


def test_siren_gate_rejects_narrowband_sweep_and_passes_harmonics() -> None:
    t = np.arange(16000 * 2, dtype=np.float32) / 16000.0
    inst_freq = 1050.0 + 350.0 * np.sin(2.0 * np.pi * 0.45 * t)
    siren = (0.4 * np.sin(2.0 * np.pi * np.cumsum(inst_freq) / 16000.0)).astype(np.float32)
    assert is_siren_or_tone(siren) is True

    # Wideband vocal harmonics + broadband fricative component
    rng = np.random.default_rng(7)
    speech_like = _burst_signal(180.0, dur_s=2.0) + (0.03 * rng.standard_normal(32000)).astype(np.float32)
    assert is_siren_or_tone(speech_like) is False


def test_acoustic_embedder_separates_distinct_speakers_and_retains_audit_turns() -> None:
    embedder = AcousticSpeakerEmbedder()
    spk_a = _burst_signal(140.0, dur_s=1.8)
    spk_a_2 = _burst_signal(148.0, dur_s=1.8)
    spk_b = _burst_signal(620.0, dur_s=1.8)

    emb_a = embedder.embed(spk_a)
    emb_a2 = embedder.embed(spk_a_2)
    emb_b = embedder.embed(spk_b)
    assert cosine_similarity(emb_a, emb_a2) > cosine_similarity(emb_a, emb_b)

    gap = np.zeros(9600, dtype=np.float32)
    mix = np.concatenate([spk_a, gap, spk_b, gap, spk_a_2])
    iso = diarize_and_isolate(mix, vad=None, enroll_audio=spk_a, embedder=embedder, enable_siren_gate=False)
    assert iso.mode == "enrolled"
    assert any(t.kept and t.role == "PARAMEDIC" for t in iso.turns)
    assert any((not t.kept) and t.role == "BACKGROUND" for t in iso.turns)
    assert iso.kept_speech_s > 0.0
    assert iso.discarded_speech_s > 0.0
