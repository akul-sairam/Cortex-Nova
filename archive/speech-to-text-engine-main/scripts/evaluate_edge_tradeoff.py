#!/usr/bin/env python3
"""Measure edge model sizes, VAD/denoiser overhead, ASR RTF, and optional WER/brand-dose accuracy.

Usage:
  .\\.venv\\Scripts\\python.exe speech-to-text-engine-main\\scripts\\evaluate_edge_tradeoff.py [--manifest eval.json]
"""

from __future__ import annotations

import argparse
import json
import sys
import time
import tracemalloc
from pathlib import Path

import numpy as np

ROOT_DIR = Path(__file__).resolve().parents[2]
STT_SRC = ROOT_DIR / "speech-to-text-engine-main" / "src"
NLP_ROOT = ROOT_DIR / "Field-to-Record-main"
for _p in (str(STT_SRC), str(NLP_ROOT)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from nlp.json_generator import process_transcript  # noqa: E402
from stt_engine.asr import OfflineASR  # noqa: E402
from stt_engine.audio import decode_audio_bytes_to_mono_float32  # noqa: E402
from stt_engine.config import EngineConfig  # noqa: E402
from stt_engine.isolation import denoise_spectral_gate, estimate_snr_db  # noqa: E402
from stt_engine.vad import SileroVAD  # noqa: E402


def _word_error_rate(ref: str, hyp: str) -> float:
    r = ref.lower().split()
    h = hyp.lower().split()
    if not r:
        return 0.0 if not h else 1.0
    dp = [[0] * (len(h) + 1) for _ in range(len(r) + 1)]
    for i in range(len(r) + 1):
        dp[i][0] = i
    for j in range(len(h) + 1):
        dp[0][j] = j
    for i in range(1, len(r) + 1):
        for j in range(1, len(h) + 1):
            cost = 0 if r[i - 1] == h[j - 1] else 1
            dp[i][j] = min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost)
    return dp[-1][-1] / float(len(r))


def _size_mb(path: Path) -> float:
    return path.stat().st_size / (1024.0 * 1024.0) if path.is_file() else 0.0


def main() -> int:
    parser = argparse.ArgumentParser(description="Edge size / latency / accuracy tradeoff evaluator.")
    parser.add_argument("--model", default="base.en", help="Edge Whisper model (default: base.en)")
    parser.add_argument("--manifest", default=None, help="Optional JSON eval manifest [{wav, reference, expected_generics, expected_doses}]")
    args = parser.parse_args()

    cfg = EngineConfig(asr_model_name=args.model)
    android_medasr = ROOT_DIR / "field-to-record-android-main" / "android" / "app" / "src" / "main" / "assets" / "medasr" / "medasr_int8.onnx"
    android_apk = ROOT_DIR / "field-to-record-android-main" / "android" / "app" / "build" / "outputs" / "apk" / "debug" / "app-debug.apk"
    edge_model = cfg.resolved_asr_dir() / "model.bin"
    vad_model = cfg.resolved_vad_path()

    print("=== ASSET FOOTPRINT ===")
    print(f"Android MedASR INT8:    {_size_mb(android_medasr):.2f} MB")
    print(f"Android debug APK:      {_size_mb(android_apk):.2f} MB")
    print(f"Edge Whisper ({args.model}): {_size_mb(edge_model):.2f} MB")
    print(f"Edge Silero VAD v5:     {_size_mb(vad_model):.2f} MB")
    print("Android extra ML added: 0.00 MB (DSP only; diarization runs on edge server)")

    rng = np.random.default_rng(1)
    t = np.arange(16000 * 3, dtype=np.float32) / 16000.0
    synth = (0.12 * np.sin(2.0 * np.pi * 440.0 * t) * (np.sin(2.0 * np.pi * 1.5 * t) > 0) + 0.03 * rng.standard_normal(t.size)).astype(np.float32)

    t0 = time.perf_counter()
    cleaned = denoise_spectral_gate(synth)
    denoise_ms = (time.perf_counter() - t0) * 1000.0
    print("\n=== DSP & VAD OVERHEAD (3.0s audio) ===")
    print(f"Spectral denoise time:  {denoise_ms:.1f} ms (SNR {estimate_snr_db(synth):.1f} -> {estimate_snr_db(cleaned):.1f} dB)")

    if vad_model.is_file():
        vad = SileroVAD(vad_model, sample_rate=16000)
        frame = np.zeros(512, dtype=np.float32)
        t0 = time.perf_counter()
        for _ in range(100):
            vad.speech_probability(frame)
        print(f"Silero VAD latency:     {(time.perf_counter() - t0) * 1000.0 / 100.0:.3f} ms / 32 ms frame")

    if edge_model.is_file():
        tracemalloc.start()
        asr = OfflineASR(cfg.resolved_asr_dir(), compute_type=cfg.compute_type, cpu_threads=cfg.cpu_threads, beam_size=cfg.beam_size)
        asr.transcribe(synth[:8000])
        res = asr.transcribe(synth)
        _, peak_bytes = tracemalloc.get_traced_memory()
        tracemalloc.stop()
        print(f"Edge ASR latency:       {res.latency_ms:.1f} ms (RTF={res.rtf:.3f}, py peak={peak_bytes / 1048576:.1f} MB)")

        if args.manifest:
            items = json.loads(Path(args.manifest).read_text(encoding="utf-8"))
            wers, gen_hits, gen_tot, dose_hits, dose_tot = [], 0, 0, 0, 0
            for item in items:
                wav = Path(item["wav"])
                audio = decode_audio_bytes_to_mono_float32(wav.read_bytes(), wav.name, 16000)
                hyp = asr.transcribe(audio).text
                wers.append(_word_error_rate(item["reference"], hyp))
                ext = process_transcript(hyp, use_ner=False)
                meds = [e for e in ext["events"] if e.get("event_type") == "medication_administration"]
                got_generics = {str(e["medication"]["name"]).lower() for e in meds}
                for exp_g in item.get("expected_generics") or []:
                    gen_tot += 1
                    if exp_g.lower() in got_generics:
                        gen_hits += 1
                got_doses = {(str(e["medication"]["name"]).lower(), (e.get("dose") or {}).get("value")) for e in meds}
                for exp_g, exp_v in item.get("expected_doses") or []:
                    dose_tot += 1
                    if (exp_g.lower(), exp_v) in got_doses:
                        dose_hits += 1
            print("\n=== EVAL MANIFEST ACCURACY ===")
            print(f"Mean WER:               {sum(wers) / max(1, len(wers)):.3f}")
            print(f"Generic recall:         {gen_hits}/{gen_tot}")
            print(f"Exact dose match:       {dose_hits}/{dose_tot}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
