# STT Engine — API Routes & Integration Guide (For AI Agents & Downstream Pipelines)

This document defines the HTTP/WebSocket routes and Python module interfaces exposed by `stt-engine`, a **100% offline, CPU-optimized, low-latency English Speech-to-Text engine** (`Silero VAD ONNX` + `faster-whisper base.en int8` + time/number post-processing).

---

## 1. Starting the Service

```bash
# Default: 127.0.0.1:8765, model=base.en, threads=4
./run.sh

# Or directly via Python module with custom options:
.venv/bin/python -m stt_engine.server --host 127.0.0.1 --port 8765 --model base.en --threads 4
```

**Environment Variables (for `./run.sh`):**
- `STT_HOST` (default: `127.0.0.1`)
- `STT_PORT` (default: `8765`)
- `STT_MODEL` (default: `base.en`, options: `tiny.en`, `base.en`, `small.en`)
- `STT_THREADS` (default: `4`)

---

## 2. HTTP Routes

### `GET /api/health`
- **Purpose:** Verify the service is alive, offline-ready, and inspect active model & microphone state.
- **Request:** No body.
- **Response (`200 OK`, `application/json`):**
  ```json
  {
    "status": "ok",
    "offline": true,
    "model": "base.en",
    "mic_active": false
  }
  ```

---

### `POST /api/transcribe-wav`
- **Purpose:** Transcribe a complete `.wav` audio file offline through Silero VAD + Whisper + ITN normalization.
- **Headers:** `Content-Type: audio/wav`
- **Request Body:** Raw binary bytes of a `.wav` file (mono or stereo; automatically downmixed and resampled to 16 kHz float32).
- **Response (`200 OK`, `application/json`):**
  ```json
  {
    "events": [
      {
        "type": "final",
        "text": "At 10:24 AM, the patient arrived.",
        "utterance_id": 1,
        "latency_ms": 612.4,
        "audio_duration_s": 2.4,
        "rtf": 0.255
      }
    ]
  }
  ```
- **Error Response (`400 Bad Request`):**
  ```json
  {
    "error": "Empty WAV body"
  }
  ```

---

## 3. WebSocket Route

### `WS /ws`
- **Purpose:** Bidirectional real-time streaming interface for live audio capture and partial/final transcript events.
- **On Connect:** Server immediately sends current status:
  ```json
  { "kind": "status", "mic_active": false }
  ```

#### Client → Server Messages

1. **Text Control Frames (`opcode 0x1`, JSON):**
   - Start external/client audio stream session (client will send binary PCM frames):
     ```json
     { "action": "start_browser_mic" }
     ```
   - Stop external/client audio stream session and flush any active speech segment:
     ```json
     { "action": "stop_browser_mic" }
     ```
   - Start server-side local microphone capture (`sounddevice` with `parecord`/`pw-record`/`arecord` fallback):
     ```json
     { "action": "start_mic" }
     ```
   - Stop server-side local microphone capture:
     ```json
     { "action": "stop_mic" }
     ```

2. **Binary Audio Frames (`opcode 0x2`):**
   - Used after sending `{"action": "start_browser_mic"}`.
   - **Format:** Raw **16 kHz, 16-bit signed little-endian (`s16le`), mono PCM** bytes.
   - Server buffers incoming bytes into 512-sample (32 ms) frames and runs Silero VAD + Whisper automatically.

#### Server → Client Messages (JSON Text Frames)

1. **Transcript Event (`kind: "transcript"`):**
   - `type: "partial"` — Low-latency interim hypothesis while speech is ongoing (`beam_size=1`).
   - `type: "final"` — Finalized, post-processed utterance emitted after VAD silence hangover (`beam_size=3`).
   ```json
   {
     "kind": "transcript",
     "type": "final",
     "text": "At 4:00 PM, the report was ready.",
     "utterance_id": 2,
     "latency_ms": 845.2,
     "audio_duration_s": 2.88,
     "rtf": 0.293
   }
   ```
2. **Status Event (`kind: "status"`):**
   ```json
   { "kind": "status", "mic_active": true }
   ```
3. **Error Event (`kind: "error"`):**
   ```json
   { "kind": "error", "message": "Description of error" }
   ```

---

## 4. Python Module Integration (In-Process)

Other Python services or agent pipelines can import `stt_engine` directly without running the HTTP/WebSocket server:

```python
from pathlib import Path
from stt_engine import EngineConfig, STTPipeline, TranscriptionEvent

def handle_transcript(event: TranscriptionEvent) -> None:
    if event.type == "final":
        # Pass finalized text to downstream NLP / LLM / command router
        print(f"[Utterance #{event.utterance_id}] {event.text} ({event.latency_ms:.0f} ms)")

config = EngineConfig(
    asr_model_name="base.en",
    cpu_threads=4,
    enable_partials=True,
)
pipeline = STTPipeline(config=config, on_event=handle_transcript)

# Option A: Live microphone stream (blocking until stop_event is set)
pipeline.run_microphone()

# Option B: Offline WAV file
events = pipeline.run_wav(Path("sample.wav"))

# Option C: Push external 512-sample float32 16 kHz frames
pipeline.start_stream_session()
# pipeline.push_audio_frame(frame_512_float32)
pipeline.stop_stream_session()
```
