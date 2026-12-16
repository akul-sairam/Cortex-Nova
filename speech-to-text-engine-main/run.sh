#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_HOST="${STT_HOST:-127.0.0.1}"
BACKEND_PORT="${STT_PORT:-8765}"
MODEL_NAME="${STT_MODEL:-base.en}"
CPU_THREADS="${STT_THREADS:-4}"

if [[ ! -x "$ROOT_DIR/.venv/bin/python" ]]; then
  echo "Error: Virtual environment not found at $ROOT_DIR/.venv"
  exit 1
fi

if [[ ! -d "$ROOT_DIR/models/faster-whisper-${MODEL_NAME}" || ! -f "$ROOT_DIR/models/silero_vad.onnx" ]]; then
  echo "Downloading offline models (${MODEL_NAME})..."
  "$ROOT_DIR/.venv/bin/python" "$ROOT_DIR/scripts/download_models.py" --model "$MODEL_NAME"
fi

echo "Starting offline STT service on http://${BACKEND_HOST}:${BACKEND_PORT} (ws://${BACKEND_HOST}:${BACKEND_PORT}/ws)..."
exec "$ROOT_DIR/.venv/bin/python" -m stt_engine.server \
  --host "$BACKEND_HOST" \
  --port "$BACKEND_PORT" \
  --model "$MODEL_NAME" \
  --threads "$CPU_THREADS"
