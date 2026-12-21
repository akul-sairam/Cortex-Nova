# Offline Low-Latency Speech-to-Text Engine

A **100% offline**, **low-latency**, **CPU-optimized** English speech-to-text module built for low-end x86_64 devices and designed to integrate into downstream NLP/AI pipelines.

## Features
- **100% Offline Runtime**: Models are stored locally in `./models/` and loaded with `local_files_only=True` and `HF_HUB_OFFLINE=1`.
- **Human Voice Detection**: **Silero VAD (ONNX)** via `onnxruntime` (~0.26 ms per 32 ms frame) with a 320 ms pre-roll ring buffer and 550 ms silence hangover.
- **CPU-Optimized ASR**: **`faster-whisper` (`base.en`, `int8`)** using `beam_size=1` for interim partials and `beam_size=3` for accurate finals (~376 MB peak RAM).
- **Time & Number Normalization**: Built-in post-processing (`normalize_transcript`) standardizing spoken times (`10:24 AM`, `4:00 PM`) and compound numbers.
- **Dual Integration Modes**: Import directly as a Python module (`stt_engine`) or run as a local HTTP + WebSocket service (`./run.sh`).

## Quick Start

```bash
# 1. Start the local HTTP + WebSocket service (127.0.0.1:8765)
./run.sh

# 2. Or use the CLI directly
.venv/bin/python -m stt_engine.cli --file path/to/audio.wav
```

## API & Routes Documentation
See [API_ROUTES.md](API_ROUTES.md) for the complete HTTP, WebSocket, and Python module integration specification.

## Testing & Benchmarking

```bash
.venv/bin/pytest -v
.venv/bin/python scripts/benchmark.py
```
