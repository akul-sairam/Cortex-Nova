#!/usr/bin/env bash
set -euo pipefail

# Resolve project root directory
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$SCRIPT_DIR/backend"

if [ ! -f "$BACKEND_DIR/main.py" ]; then
    echo "ERROR: Backend entry point not found at $BACKEND_DIR/main.py" >&2
    exit 1
fi

echo "=================================================="
echo " Starting MedicScribe EMS - Offline Edge Backend"
echo "=================================================="

if [ -x "$SCRIPT_DIR/.venv/Scripts/python.exe" ]; then
    PYTHON_BIN="$SCRIPT_DIR/.venv/Scripts/python.exe"
elif [ -x "$SCRIPT_DIR/.venv/bin/python" ]; then
    PYTHON_BIN="$SCRIPT_DIR/.venv/bin/python"
elif command -v python3 &> /dev/null; then
    PYTHON_BIN="python3"
else
    PYTHON_BIN="python"
fi

echo "Backend API : http://0.0.0.0:8000"
echo "Swagger Docs: http://127.0.0.1:8000/docs"
echo "Android USB : adb reverse tcp:8000 tcp:8000 (http://127.0.0.1:8000)"
echo "Android Emu : http://10.0.2.2:8000"
echo "Press Ctrl+C to stop the backend server."
echo ""

cd "$BACKEND_DIR"
exec "$PYTHON_BIN" main.py
