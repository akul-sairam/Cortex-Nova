"""Tests for the local HTTP + WebSocket server used by the ReactJS frontend."""

import base64
import io
import json
import os
import socket
import threading
import urllib.request
import wave

import numpy as np
import pytest

from stt_engine.config import EngineConfig
from stt_engine.server import create_server


def _models_present(cfg: EngineConfig) -> bool:
    return cfg.resolved_vad_path().exists() and (cfg.resolved_asr_dir() / "model.bin").exists()


def test_server_health_wav_and_websocket() -> None:
    cfg = EngineConfig()
    if not _models_present(cfg):
        pytest.skip("Offline models not downloaded; run scripts/download_models.py first.")

    server = create_server(host="127.0.0.1", port=0, config=cfg)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()

    try:
        # 1. Health check
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=5) as resp:
            assert resp.status == 200
            data = json.loads(resp.read().decode("utf-8"))
            assert data["status"] == "ok"
            assert data["offline"] is True

        # 2. WAV upload endpoint
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(16000)
            wf.writeframes(np.zeros(16000, dtype=np.int16).tobytes())

        req = urllib.request.Request(
            f"http://127.0.0.1:{port}/api/transcribe-wav",
            data=buf.getvalue(),
            headers={"Content-Type": "audio/wav"},
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=10) as resp:
            assert resp.status == 200
            payload = json.loads(resp.read().decode("utf-8"))
            assert payload["events"] == []

        # 3. WebSocket handshake check
        ws_key = base64.b64encode(os.urandom(16)).decode("ascii")
        with socket.create_connection(("127.0.0.1", port), timeout=5) as sock:
            handshake = (
                f"GET /ws HTTP/1.1\r\n"
                f"Host: 127.0.0.1:{port}\r\n"
                f"Upgrade: websocket\r\n"
                f"Connection: Upgrade\r\n"
                f"Sec-WebSocket-Key: {ws_key}\r\n"
                f"Sec-WebSocket-Version: 13\r\n\r\n"
            )
            sock.sendall(handshake.encode("ascii"))
            raw = sock.recv(1024)
            assert b"101 Switching Protocols" in raw
    finally:
        server.shutdown()
        server.server_close()
