#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

export HF_HUB_OFFLINE=1
export TRANSFORMERS_OFFLINE=1

HOST="${EDGE_HOST:-127.0.0.1}"
PORT="${EDGE_PORT:-8000}"

if command -v adb >/dev/null 2>&1; then
  if adb get-state >/dev/null 2>&1; then
    adb reverse "tcp:${PORT}" "tcp:${PORT}" >/dev/null 2>&1 || true
  fi
fi

exec "${ROOT_DIR}/.venv/bin/python" -m uvicorn edge_server.app:app --host "$HOST" --port "$PORT"
