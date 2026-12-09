"""
download_models.py - Offline Model Staging Utility for MedicScribe EMS

Stages:
1. Silero VAD ONNX -> ./models/silero_vad.onnx
2. faster-whisper CTranslate2 INT8 (tiny.en / base.en / small.en) -> ./models/faster-whisper-<name>
3. Optional Qwen2.5-1.5B-Instruct-Q4_K_M.gguf (~1.0 GB) for GBNF constrained decoding
"""

import argparse
import os
import sys
import urllib.request
from pathlib import Path

MODELS_DIR = Path(__file__).resolve().parent
SILERO_VAD_URL = (
    "https://github.com/snakers4/silero-vad/raw/master/src/silero_vad/data/silero_vad.onnx"
)
WHISPER_REPOS = {
    "tiny.en": "Systran/faster-whisper-tiny.en",
    "base.en": "Systran/faster-whisper-base.en",
    "small.en": "Systran/faster-whisper-small.en",
}
QWEN_GGUF_URL = "https://huggingface.co/Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/qwen2.5-1.5b-instruct-q4_k_m.gguf"
QWEN_TARGET_PATH = MODELS_DIR / "qwen2.5-1.5b-instruct-q4_k_m.gguf"


def download_progress(block_num, block_size, total_size):
    downloaded = block_num * block_size
    if total_size > 0:
        percent = min(100.0, (downloaded / total_size) * 100)
        mb_down = downloaded / (1024 * 1024)
        mb_total = total_size / (1024 * 1024)
        sys.stdout.write(f"\rDownloading: {percent:.1f}% ({mb_down:.1f}/{mb_total:.1f} MB)")
        sys.stdout.flush()


def download_silero_vad(models_dir: Path = MODELS_DIR, force: bool = False) -> Path:
    target = models_dir / "silero_vad.onnx"
    if target.exists() and not force:
        print(f"[OK] Silero VAD ONNX already staged: {target}")
        return target
    print(f"Downloading Silero VAD ONNX -> {target}...")
    tmp_path = target.with_suffix(".onnx.tmp")
    urllib.request.urlretrieve(SILERO_VAD_URL, tmp_path)
    tmp_path.replace(target)
    print(f"[OK] Saved Silero VAD ({target.stat().st_size / 1024:.1f} KB)")
    return target


def prefetch_whisper(model_name: str = "base.en", models_dir: Path = MODELS_DIR, force: bool = False):
    if model_name not in WHISPER_REPOS:
        raise ValueError(f"Unsupported model '{model_name}'. Choose from: {list(WHISPER_REPOS)}")
    target_dir = models_dir / f"faster-whisper-{model_name}"
    if (target_dir / "model.bin").exists() and not force:
        print(f"[OK] faster-whisper {model_name} already staged at {target_dir}")
        return target_dir
    try:
        from huggingface_hub import snapshot_download
        print(f"Staging {WHISPER_REPOS[model_name]} -> {target_dir}...")
        snapshot_download(
            repo_id=WHISPER_REPOS[model_name],
            local_dir=str(target_dir),
            force_download=force,
        )
        print(f"[OK] Whisper {model_name} cached successfully!")
    except Exception as e:
        print(f"[Notice] Whisper {model_name} download deferred: {e}")
    return target_dir


def download_gguf():
    if QWEN_TARGET_PATH.exists():
        print(f"[OK] GGUF model already present at: {QWEN_TARGET_PATH}")
        return
    print(f"Downloading Qwen2.5-1.5B-Instruct-Q4_K_M.gguf to {MODELS_DIR}...")
    try:
        urllib.request.urlretrieve(QWEN_GGUF_URL, QWEN_TARGET_PATH, download_progress)
        print("\n[OK] Model download complete!")
    except Exception as e:
        print(f"\n[Warning] Could not complete automatic download: {e}")
        print("EdgeAIEngine runs offline using Field-to-Record NLP without a GGUF file.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Stage offline MedicScribe EMS models.")
    parser.add_argument("--whisper-model", choices=list(WHISPER_REPOS.keys()), default="base.en")
    parser.add_argument("--download-llm", action="store_true", help="Also download 1GB Qwen2.5 GGUF SLM")
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()

    os.makedirs(MODELS_DIR, exist_ok=True)
    try:
        download_silero_vad(MODELS_DIR, force=args.force)
    except Exception as err:
        print(f"[Notice] Silero VAD download skipped (bundled v6 ONNX remains available): {err}")
    prefetch_whisper(args.whisper_model, MODELS_DIR, force=args.force)
    if args.download_llm:
        download_gguf()
    else:
        print("Tip: Run `python download_models.py --download-llm` to also stage Qwen2.5 GGUF SLM.")
