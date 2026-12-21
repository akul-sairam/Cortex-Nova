"""Lightweight local HTTP + WebSocket (RFC 6455) server for testing stt-engine from ReactJS.

Uses only Python's standard library so no extra dependencies are required.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import socket
import struct
import sys
import threading
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import numpy as np

from stt_engine.audio import decode_audio_bytes_to_mono_float32
from stt_engine.config import EngineConfig
from stt_engine.pipeline import STTPipeline, TranscriptionEvent

_WS_MAGIC = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"


def _ws_accept_key(key: str) -> str:
    digest = hashlib.sha1((key.strip() + _WS_MAGIC).encode("ascii")).digest()
    return base64.b64encode(digest).decode("ascii")


def _ws_encode_text(text: str) -> bytes:
    payload = text.encode("utf-8")
    length = len(payload)
    if length < 126:
        header = struct.pack("!BB", 0x81, length)
    elif length < 65536:
        header = struct.pack("!BBH", 0x81, 126, length)
    else:
        header = struct.pack("!BBQ", 0x81, 127, length)
    return header + payload


def _recv_exact(sock: socket.socket, n: int) -> bytes | None:
    buf = bytearray()
    while len(buf) < n:
        chunk = sock.recv(n - len(buf))
        if not chunk:
            return None
        buf.extend(chunk)
    return bytes(buf)


_MAX_WS_PAYLOAD_BYTES = 4 * 1024 * 1024
_MAX_UPLOAD_BYTES = 50 * 1024 * 1024


def _ws_read_frame(sock: socket.socket) -> tuple[int, bytes] | None:
    header = _recv_exact(sock, 2)
    if header is None:
        return None
    b1, b2 = header[0], header[1]
    opcode = b1 & 0x0F
    masked = (b2 & 0x80) != 0
    length = b2 & 0x7F
    if length == 126:
        ext = _recv_exact(sock, 2)
        if ext is None:
            return None
        length = struct.unpack("!H", ext)[0]
    elif length == 127:
        ext = _recv_exact(sock, 8)
        if ext is None:
            return None
        length = struct.unpack("!Q", ext)[0]

    if length > _MAX_WS_PAYLOAD_BYTES:
        return None

    mask = _recv_exact(sock, 4) if masked else b""
    if masked and mask is None:
        return None
    payload = _recv_exact(sock, length) if length > 0 else b""
    if payload is None:
        return None

    if masked and mask:
        payload = bytes(b ^ mask[i % 4] for i, b in enumerate(payload))
    return opcode, payload


class _EngineController:
    """Manages a single STTPipeline instance and broadcasts events to WebSocket clients."""

    def __init__(self, config: EngineConfig) -> None:
        self.config = config
        self._lock = threading.Lock()
        self._clients: set[socket.socket] = set()
        self._mic_stop: threading.Event | None = None
        self._mic_thread: threading.Thread | None = None
        self._browser_buf = bytearray()
        self._pipeline = STTPipeline(config=config, on_event=self._on_event)

    def add_client(self, sock: socket.socket) -> None:
        with self._lock:
            self._clients.add(sock)

    def remove_client(self, sock: socket.socket) -> None:
        with self._lock:
            self._clients.discard(sock)

    def _broadcast(self, payload: dict[str, Any]) -> None:
        frame = _ws_encode_text(json.dumps(payload))
        dead: list[socket.socket] = []
        with self._lock:
            clients = list(self._clients)
        for sock in clients:
            try:
                sock.sendall(frame)
            except OSError:
                dead.append(sock)
        if dead:
            with self._lock:
                for sock in dead:
                    self._clients.discard(sock)

    @staticmethod
    def _serialize_event(event: TranscriptionEvent) -> dict[str, Any]:
        return {
            "type": event.type,
            "text": event.text,
            "utterance_id": event.utterance_id,
            "latency_ms": round(event.latency_ms, 1),
            "audio_duration_s": round(event.audio_duration_s, 3),
            "rtf": round(event.rtf, 3),
        }

    def _on_event(self, event: TranscriptionEvent) -> None:
        self._broadcast({"kind": "transcript", **self._serialize_event(event)})

    @property
    def is_mic_running(self) -> bool:
        return self._mic_thread is not None and self._mic_thread.is_alive()

    def start_mic(self) -> bool:
        if self.is_mic_running:
            return False
        stop_ev = threading.Event()
        self._mic_stop = stop_ev

        def _runner() -> None:
            self._broadcast({"kind": "status", "mic_active": True})
            try:
                self._pipeline.run_microphone(stop_event=stop_ev)
            except Exception as exc:  # pragma: no cover - hardware/audio runtime error
                self._broadcast({"kind": "error", "message": str(exc)})
            finally:
                self._broadcast({"kind": "status", "mic_active": False})

        self._mic_thread = threading.Thread(target=_runner, daemon=True)
        self._mic_thread.start()
        return True

    def stop_mic(self) -> bool:
        if not self.is_mic_running or self._mic_stop is None:
            return False
        self._mic_stop.set()
        if self._mic_thread is not None:
            self._mic_thread.join(timeout=5.0)
        return True

    def start_browser_mic(self) -> None:
        self._browser_buf.clear()
        self._pipeline.start_stream_session()
        self._broadcast({"kind": "status", "mic_active": True})

    def push_browser_pcm(self, pcm_s16le: bytes) -> None:
        self._browser_buf.extend(pcm_s16le)
        frame_bytes = self.config.frame_samples * 2
        while len(self._browser_buf) >= frame_bytes:
            chunk = bytes(self._browser_buf[:frame_bytes])
            del self._browser_buf[:frame_bytes]
            samples = np.frombuffer(chunk, dtype=np.int16).astype(np.float32) / 32768.0
            self._pipeline.push_audio_frame(samples)

    def stop_browser_mic(self) -> None:
        self._browser_buf.clear()
        self._pipeline.stop_stream_session()
        self._broadcast({"kind": "status", "mic_active": False})

    def transcribe_wav_bytes(self, wav_bytes: bytes) -> list[dict[str, Any]]:
        samples = decode_audio_bytes_to_mono_float32(
            wav_bytes,
            filename="upload.wav",
            target_sr=self.config.sample_rate,
        )
        events = self._pipeline.run_audio_samples(samples, realtime=False)
        return [self._serialize_event(e) for e in events]


def make_handler(controller: _EngineController) -> type[BaseHTTPRequestHandler]:
    class STTHandler(BaseHTTPRequestHandler):
        protocol_version = "HTTP/1.1"

        def log_message(self, format: str, *args: Any) -> None:
            del format, args

        def _send_cors_headers(self) -> None:
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type")

        def _send_json(self, status: int, data: dict[str, Any]) -> None:
            body = json.dumps(data).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self._send_cors_headers()
            self.end_headers()
            self.wfile.write(body)

        def do_OPTIONS(self) -> None:
            self.send_response(HTTPStatus.NO_CONTENT)
            self._send_cors_headers()
            self.send_header("Content-Length", "0")
            self.end_headers()

        def do_GET(self) -> None:
            if self.path == "/ws":
                self._handle_websocket()
                return
            if self.path == "/api/health":
                self._send_json(
                    HTTPStatus.OK,
                    {
                        "status": "ok",
                        "offline": True,
                        "model": controller.config.asr_model_name,
                        "mic_active": controller.is_mic_running,
                    },
                )
                return
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})

        def do_POST(self) -> None:
            route = self.path.split("?", 1)[0]
            if route == "/api/transcribe-wav":
                try:
                    length = int(self.headers.get("Content-Length", "0"))
                except ValueError:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Invalid Content-Length"})
                    return
                if length <= 0:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Empty WAV body"})
                    return
                if length > _MAX_UPLOAD_BYTES:
                    self._send_json(HTTPStatus.REQUEST_ENTITY_TOO_LARGE, {"error": "Audio payload too large"})
                    return
                wav_bytes = self.rfile.read(length)
                try:
                    events = controller.transcribe_wav_bytes(wav_bytes)
                except Exception as exc:
                    self._send_json(HTTPStatus.BAD_REQUEST, {"error": str(exc)})
                    return
                self._send_json(HTTPStatus.OK, {"events": events})
                return
            self._send_json(HTTPStatus.NOT_FOUND, {"error": "Not found"})

        def _handle_websocket(self) -> None:
            ws_key = self.headers.get("Sec-WebSocket-Key")
            if not ws_key:
                self._send_json(HTTPStatus.BAD_REQUEST, {"error": "Missing Sec-WebSocket-Key"})
                return

            accept = _ws_accept_key(ws_key)
            response = (
                "HTTP/1.1 101 Switching Protocols\r\n"
                "Upgrade: websocket\r\n"
                "Connection: Upgrade\r\n"
                f"Sec-WebSocket-Accept: {accept}\r\n\r\n"
            )
            self.connection.sendall(response.encode("ascii"))
            controller.add_client(self.connection)
            self.connection.sendall(
                _ws_encode_text(
                    json.dumps({"kind": "status", "mic_active": controller.is_mic_running})
                )
            )

            try:
                while True:
                    frame = _ws_read_frame(self.connection)
                    if frame is None:
                        break
                    opcode, payload = frame
                    if opcode == 0x8:  # Close
                        try:
                            self.connection.sendall(struct.pack("!BB", 0x88, 0))
                        except OSError:
                            pass
                        break
                    if opcode == 0x9:  # Ping -> Pong (RFC 6455 control frame max 125 bytes)
                        pong_payload = payload[:125]
                        self.connection.sendall(struct.pack("!BB", 0x8A, len(pong_payload)) + pong_payload)
                        continue
                    if opcode == 0x2:  # Binary PCM int16le 16kHz mono
                        controller.push_browser_pcm(payload)
                        continue
                    if opcode == 0x1:  # Text
                        try:
                            msg = json.loads(payload.decode("utf-8"))
                        except json.JSONDecodeError:
                            continue
                        action = msg.get("action")
                        if action == "start_browser_mic":
                            controller.start_browser_mic()
                        elif action == "stop_browser_mic":
                            controller.stop_browser_mic()
                        elif action == "start_mic":
                            controller.start_mic()
                        elif action == "stop_mic":
                            controller.stop_mic()
            except OSError:
                pass
            finally:
                controller.remove_client(self.connection)

    return STTHandler


def create_server(
    host: str = "127.0.0.1",
    port: int = 8765,
    config: EngineConfig | None = None,
) -> ThreadingHTTPServer:
    controller = _EngineController(config or EngineConfig())
    server = ThreadingHTTPServer((host, port), make_handler(controller))
    server.daemon_threads = True
    return server


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Local HTTP + WebSocket server for stt-engine.")
    parser.add_argument("--host", default="127.0.0.1", help="Bind host (default: 127.0.0.1)")
    parser.add_argument("--port", type=int, default=8765, help="Bind port (default: 8765)")
    parser.add_argument("--model", default="base.en", help="Whisper model name (default: base.en)")
    parser.add_argument("--threads", type=int, default=4, help="CPU threads (default: 4)")
    args = parser.parse_args(argv)

    cfg = EngineConfig(asr_model_name=args.model, cpu_threads=args.threads)
    server = create_server(host=args.host, port=args.port, config=cfg)
    print(f"stt-engine server listening on http://{args.host}:{args.port} (ws://{args.host}:{args.port}/ws)")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down server.")
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
