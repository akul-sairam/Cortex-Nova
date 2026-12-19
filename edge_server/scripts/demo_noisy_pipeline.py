#!/usr/bin/env python3
"""CLI demo: chaotic/noisy WAV -> denoise + Silero VAD + speaker diarization -> ASR -> brand-to-generic JSON.

Usage:
  .\\.venv\\Scripts\\python.exe edge_server\\scripts\\demo_noisy_pipeline.py --input noisy.wav [--enroll paramedic.wav]
"""

from __future__ import annotations

import argparse
import json
import sys
import wave
from pathlib import Path

import numpy as np

ROOT_DIR = Path(__file__).resolve().parents[2]
STT_SRC = ROOT_DIR / "speech-to-text-engine-main" / "src"
NLP_ROOT = ROOT_DIR / "Field-to-Record-main"
for _p in (str(ROOT_DIR), str(STT_SRC), str(NLP_ROOT)):
    if _p not in sys.path:
        sys.path.insert(0, _p)

from edge_server.pdf_mapper import build_pdf_document  # noqa: E402
from nlp.json_generator import process_transcript  # noqa: E402
from stt_engine.audio import decode_audio_bytes_to_mono_float32  # noqa: E402
from stt_engine.config import EngineConfig  # noqa: E402
from stt_engine.isolation import diarize_and_isolate  # noqa: E402
from stt_engine.pipeline import STTPipeline  # noqa: E402
from stt_engine.vad import SileroVAD  # noqa: E402


def _write_pcm16_wav(path: Path, samples: np.ndarray, sample_rate: int = 16000) -> None:
    clipped = np.clip(samples, -1.0, 1.0)
    pcm = (clipped * 32767.0).astype("<i2")
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(pcm.tobytes())


def _print_turns(turns: list[dict[str, object]]) -> None:
    if not turns:
        print("  (no speech turns detected)")
        return
    for t in turns:
        tag = "KEEP" if t["kept"] else "DROP"
        print(
            f"  [{tag}] {t['start_s']:5.2f}s - {t['end_s']:5.2f}s  "
            f"{t['speaker']:10s} ({t['role']:14s})  "
            f"sim={t['similarity']:.2f}  rms={t['rms']:.4f}  reason={t['reason']}"
        )


def _print_meds(raw_extraction: dict[str, object]) -> None:
    events = raw_extraction.get("events") or []
    meds = [e for e in events if e.get("event_type") == "medication_administration"]
    if not meds:
        print("  (no medications extracted)")
        return
    for ev in meds:
        med = ev.get("medication") or {}
        dose = ev.get("dose") or {}
        route = ev.get("route") or {}
        dose_str = f"{dose['value']} {dose.get('unit', '')}".strip() if dose.get("value") is not None else "unspecified"
        spoken = med.get("spoken_phrase") or med.get("brand_name") or med.get("source_text")
        norm_type = med.get("normalization_type") or "EXACT_GENERIC"
        warnings = ", ".join(ev.get("warnings") or [])
        print(
            f"  - {str(med.get('name', '')).title():20s} | {dose_str:10s} | "
            f"{str(route.get('value') or 'unspecified'):12s} | spoken=\"{spoken}\" ({norm_type})"
            + (f"  [flags: {warnings}]" if warnings else "")
        )


def main() -> int:
    parser = argparse.ArgumentParser(description="Run noisy emergency audio through edge isolation + ASR + extraction.")
    parser.add_argument("--input", required=True, help="Path to noisy WAV/MP4/M4A audio file")
    parser.add_argument("--enroll", default=None, help="Optional 5s clean paramedic voiceprint WAV")
    parser.add_argument("--model", default="base.en", help="Whisper edge model name (default: base.en)")
    parser.add_argument("--out-dir", default=None, help="Output directory (defaults to input parent)")
    parser.add_argument("--no-asr", action="store_true", help="Skip Whisper transcription (DSP/diarization only)")
    args = parser.parse_args()

    in_path = Path(args.input).resolve()
    if not in_path.is_file():
        print(f"Input file not found: {in_path}", file=sys.stderr)
        return 1

    out_dir = Path(args.out_dir).resolve() if args.out_dir else in_path.parent
    out_dir.mkdir(parents=True, exist_ok=True)

    raw_audio = decode_audio_bytes_to_mono_float32(in_path.read_bytes(), in_path.name, 16000)
    enroll_audio = None
    if args.enroll:
        ep = Path(args.enroll).resolve()
        enroll_audio = decode_audio_bytes_to_mono_float32(ep.read_bytes(), ep.name, 16000)

    cfg = EngineConfig(asr_model_name=args.model)
    vad = SileroVAD(cfg.resolved_vad_path(), sample_rate=16000) if cfg.resolved_vad_path().is_file() else None
    iso = diarize_and_isolate(raw_audio, vad=vad, enroll_audio=enroll_audio, sample_rate=16000)
    meta = iso.to_metadata()

    isolated_wav = out_dir / f"{in_path.stem}_isolated.wav"
    _write_pcm16_wav(isolated_wav, iso.cleaned_audio if iso.cleaned_audio.size > 0 else iso.denoised_full_audio, 16000)

    print("=== NOISE ISOLATION & DIARIZATION ===")
    print(f"Mode:            {meta['mode']}")
    print(f"Duration:        {meta['raw_duration_s']} s (kept {meta['kept_speech_s']} s, dropped {meta['discarded_speech_s']} s)")
    print(f"SNR estimate:    {meta['snr_before_db']} dB -> {meta['snr_after_db']} dB (gain +{meta['noise_reduction_db']} dB)")
    print(f"Saved cleaned:   {isolated_wav}")
    print("Turns:")
    _print_turns(meta["turns"])  # type: ignore[arg-type]

    raw_text = ""
    iso_text = ""
    if not args.no_asr:
        pipeline = STTPipeline(config=cfg)
        raw_events = pipeline.run_audio_samples(raw_audio, fallback_full_if_non_silent=True)
        iso_events = pipeline.run_audio_samples(
            iso.cleaned_audio if iso.cleaned_audio.size >= 400 else iso.denoised_full_audio,
            fallback_full_if_non_silent=True,
        )
        raw_text = " ".join(ev.text.strip() for ev in raw_events if ev.type == "final" and ev.text.strip()).strip()
        iso_text = " ".join(ev.text.strip() for ev in iso_events if ev.type == "final" and ev.text.strip()).strip()
        print("\n=== TRANSCRIPT COMPARISON ===")
        print(f"RAW:      {raw_text or '(empty)'}")
        print(f"ISOLATED: {iso_text or '(empty)'}")

    extracted = process_transcript(iso_text, use_ner=False) if iso_text else {"events": [], "observations": [], "vitals": []}
    pdf_doc = build_pdf_document(
        extracted,
        encounter_id=f"DEMO-{in_path.stem}",
        timestamp="",
        unit="DEMO UNIT",
        clinician="Field Paramedic",
        audit_hash="DEMO-PREVIEW",
        payload_hash="DEMO-PREVIEW",
        previous_hash="GENESIS",
    )

    if iso_text:
        print("\n=== BRAND -> GENERIC MEDICATION NORMALIZATION ===")
        _print_meds(extracted)

    report_path = out_dir / f"{in_path.stem}_report.json"
    report_path.write_text(
        json.dumps(
            {
                "input": str(in_path),
                "isolated_wav": str(isolated_wav),
                "diarization": meta,
                "raw_transcript": raw_text,
                "isolated_transcript": iso_text,
                "extraction": extracted,
                "pdf_preview": pdf_doc,
            },
            indent=2,
        ),
        encoding="utf-8",
    )
    print(f"\nSaved report:    {report_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
