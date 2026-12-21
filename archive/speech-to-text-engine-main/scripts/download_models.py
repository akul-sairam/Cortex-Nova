#!/usr/bin/env python3
"""One-time offline model downloader for stt-engine.

Downloads:
1. Silero VAD ONNX model -> ./models/silero_vad.onnx
2. faster-whisper CTranslate2 model (tiny.en or base.en) -> ./models/faster-whisper-<name>
"""

from __future__ import annotations

import argparse
import sys
import urllib.request
from pathlib import Path

from huggingface_hub import snapshot_download

SILERO_VAD_URL = (
    "https://github.com/snakers4/silero-vad/raw/master/src/silero_vad/data/silero_vad.onnx"
)

WHISPER_REPOS = {
    "tiny.en": "Systran/faster-whisper-tiny.en",
    "base.en": "Systran/faster-whisper-base.en",
    "small.en": "Systran/faster-whisper-small.en",
    "medium.en": "Systran/faster-whisper-medium.en",
    "distil-large-v3": "Systran/faster-distil-whisper-large-v3",
    "large-v3-turbo": "mobiuslabsgmbh/faster-whisper-large-v3-turbo",
}


def download_silero_vad(models_dir: Path, force: bool = False) -> Path:
    """Download the Silero VAD ONNX model if not already present."""
    target = models_dir / "silero_vad.onnx"
    if target.exists() and not force:
        print(f"[ok] Silero VAD already exists: {target}")
        return target

    print(f"[downloading] Silero VAD -> {target}")
    tmp_path = target.with_suffix(".onnx.tmp")
    urllib.request.urlretrieve(SILERO_VAD_URL, tmp_path)
    tmp_path.replace(target)
    print(f"[ok] Saved Silero VAD ({target.stat().st_size / 1024:.1f} KB)")
    return target


def download_whisper_model(models_dir: Path, model_name: str, force: bool = False) -> Path:
    """Download a CTranslate2-converted faster-whisper English model."""
    if model_name not in WHISPER_REPOS:
        raise ValueError(f"Unsupported model '{model_name}'. Choose from: {list(WHISPER_REPOS)}")

    repo_id = WHISPER_REPOS[model_name]
    target_dir = models_dir / f"faster-whisper-{model_name}"
    if (target_dir / "model.bin").exists() and not force:
        print(f"[ok] Whisper model already exists: {target_dir}")
        return target_dir

    print(f"[downloading] {repo_id} -> {target_dir}")
    snapshot_download(
        repo_id=repo_id,
        local_dir=str(target_dir),
        force_download=force,
    )
    print(f"[ok] Saved Whisper model: {target_dir}")
    return target_dir


def main() -> int:
    parser = argparse.ArgumentParser(description="Download offline models for stt-engine.")
    parser.add_argument(
        "--models-dir",
        type=Path,
        default=Path(__file__).resolve().parent.parent / "models",
        help="Target directory for local model files (default: ./models)",
    )
    parser.add_argument(
        "--model",
        choices=list(WHISPER_REPOS.keys()),
        default="tiny.en",
        help="Whisper English model size to download (default: tiny.en)",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Re-download models even if they already exist locally.",
    )
    args = parser.parse_args()

    args.models_dir.mkdir(parents=True, exist_ok=True)
    download_silero_vad(args.models_dir, force=args.force)
    download_whisper_model(args.models_dir, args.model, force=args.force)
    print("\nAll models downloaded. Runtime is now 100% offline.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
