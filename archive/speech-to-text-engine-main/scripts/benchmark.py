#!/usr/bin/env python3
"""CPU latency, Real-Time Factor (RTF), and VAD overhead benchmark."""

from __future__ import annotations

import argparse
import time
from pathlib import Path

import numpy as np

from stt_engine.asr import OfflineASR
from stt_engine.config import EngineConfig
from stt_engine.vad import SileroVAD


def main() -> int:
    parser = argparse.ArgumentParser(description="Benchmark offline VAD + ASR on CPU.")
    parser.add_argument("--model", default="base.en", help="Model name (default: base.en)")
    parser.add_argument("--threads", type=int, default=4, help="CPU threads (default: 4)")
    parser.add_argument(
        "--duration",
        type=float,
        default=3.0,
        help="Synthetic audio duration in seconds (default: 3.0)",
    )
    args = parser.parse_args()

    cfg = EngineConfig(asr_model_name=args.model, cpu_threads=args.threads)
    vad = SileroVAD(cfg.resolved_vad_path(), sample_rate=cfg.sample_rate)
    asr = OfflineASR(
        cfg.resolved_asr_dir(),
        compute_type=cfg.compute_type,
        cpu_threads=cfg.cpu_threads,
        beam_size=cfg.beam_size,
    )

    # 1. Benchmark Silero VAD per-frame latency
    n_frames = 100
    dummy_frame = np.zeros(cfg.frame_samples, dtype=np.float32)
    t0 = time.perf_counter()
    for _ in range(n_frames):
        vad.speech_probability(dummy_frame)
    vad_ms_per_frame = (time.perf_counter() - t0) * 1000.0 / n_frames

    # 2. Benchmark ASR latency on N seconds of audio
    rng = np.random.default_rng(42)
    audio = (rng.standard_normal(int(args.duration * cfg.sample_rate)) * 0.01).astype(
        np.float32
    )
    # Warmup
    asr.transcribe(audio[: cfg.sample_rate], sample_rate=cfg.sample_rate)
    # Timed run
    res = asr.transcribe(audio, sample_rate=cfg.sample_rate)

    print(f"Model:           {args.model} ({cfg.compute_type}, threads={args.threads})")
    print(f"VAD per frame:   {vad_ms_per_frame:.3f} ms / 32 ms frame")
    print(f"ASR audio len:   {res.audio_duration_s:.2f} s")
    print(f"ASR latency:     {res.latency_ms:.1f} ms")
    print(f"ASR RTF:         {res.rtf:.3f} (lower is faster; < 1.0 = faster than real time)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
