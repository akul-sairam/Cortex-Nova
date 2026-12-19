#!/usr/bin/env python3
"""Create reproducible noisy emergency demo WAVs (16 kHz mono PCM16) for CLI or Android IMPORT DEMO WAV.

Usage:
  .\\.venv\\Scripts\\python.exe edge_server\\scripts\\mix_demo_audio.py --speech clean.wav --out demo_5db.wav --snr 5 --siren
"""

from __future__ import annotations

import argparse
import sys
import wave
from pathlib import Path

import numpy as np

ROOT_DIR = Path(__file__).resolve().parents[2]
STT_SRC = ROOT_DIR / "speech-to-text-engine-main" / "src"
if str(STT_SRC) not in sys.path:
    sys.path.insert(0, str(STT_SRC))

from stt_engine.audio import decode_audio_bytes_to_mono_float32  # noqa: E402


def _make_crowd_babble(length: int, rng: np.random.Generator) -> np.ndarray:
    """Synthesize low-mid band-limited crowd rumble/babble (300-2200 Hz modulated)."""
    white = rng.standard_normal(length).astype(np.float32)
    spec = np.fft.rfft(white)
    freqs = np.fft.rfftfreq(length, d=1.0 / 16000.0)
    band = ((freqs >= 200.0) & (freqs <= 2400.0)).astype(np.float32)
    babble = np.fft.irfft(spec * band, n=length).astype(np.float32)
    t = np.arange(length, dtype=np.float32) / 16000.0
    env = 0.65 + 0.35 * np.sin(2.0 * np.pi * 1.7 * t) * np.cos(2.0 * np.pi * 0.6 * t)
    return babble * env


def _make_siren(length: int) -> np.ndarray:
    """Synthesize a wailing ambulance siren sweeping 700-1450 Hz."""
    t = np.arange(length, dtype=np.float32) / 16000.0
    inst_freq = 1075.0 + 375.0 * np.sin(2.0 * np.pi * 0.45 * t)
    phase = 2.0 * np.pi * np.cumsum(inst_freq) / 16000.0
    return np.sin(phase).astype(np.float32)


def _scale_to_snr(speech: np.ndarray, noise: np.ndarray, snr_db: float) -> np.ndarray:
    sp_rms = float(np.sqrt(np.mean(speech * speech))) + 1e-8
    n_rms = float(np.sqrt(np.mean(noise * noise))) + 1e-8
    target_n_rms = sp_rms / (10.0 ** (snr_db / 20.0))
    return noise * (target_n_rms / n_rms)


def main() -> int:
    parser = argparse.ArgumentParser(description="Mix clean paramedic audio with crowd/siren/bystander noise.")
    parser.add_argument("--speech", required=True, help="Clean paramedic dictation WAV")
    parser.add_argument("--bystander", default=None, help="Optional competing bystander shouting WAV")
    parser.add_argument("--out", required=True, help="Output 16 kHz mono PCM16 WAV path")
    parser.add_argument("--snr", type=float, default=5.0, help="Target speech-to-noise ratio in dB (default: 5)")
    parser.add_argument("--siren", action="store_true", help="Include ambulance siren sweep")
    parser.add_argument("--seed", type=int, default=7, help="RNG seed for reproducibility")
    args = parser.parse_args()

    sp_path = Path(args.speech).resolve()
    speech = decode_audio_bytes_to_mono_float32(sp_path.read_bytes(), sp_path.name, 16000)
    if speech.size == 0:
        print("Speech WAV is empty", file=sys.stderr)
        return 1

    rng = np.random.default_rng(args.seed)
    noise = _make_crowd_babble(speech.size, rng)
    if args.siren:
        noise = noise + 0.55 * _make_siren(speech.size) * (np.std(noise) + 1e-6)
    if args.bystander:
        by_path = Path(args.bystander).resolve()
        by_audio = decode_audio_bytes_to_mono_float32(by_path.read_bytes(), by_path.name, 16000)
        if by_audio.size > 0:
            tiled = np.resize(by_audio, speech.size)
            noise = noise + _scale_to_snr(noise, tiled, 0.0)

    mixed = speech + _scale_to_snr(speech, noise, args.snr)
    peak = float(np.max(np.abs(mixed)))
    if peak > 0.98:
        mixed = mixed * (0.98 / peak)

    out_path = Path(args.out).resolve()
    out_path.parent.mkdir(parents=True, exist_ok=True)
    pcm = (np.clip(mixed, -1.0, 1.0) * 32767.0).astype("<i2")
    with wave.open(str(out_path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(16000)
        wf.writeframes(pcm.tobytes())

    print(f"Wrote {out_path} ({mixed.size / 16000.0:.2f}s, SNR={args.snr} dB, siren={args.siren})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
