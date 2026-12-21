"""Command-line interface for the offline speech-to-text engine."""

from __future__ import annotations

import argparse
import shutil
import sys
import threading
from pathlib import Path

from stt_engine.audio import list_input_devices
from stt_engine.config import EngineConfig
from stt_engine.pipeline import STTPipeline, TranscriptionEvent


class LiveTerminalPrinter:
    """Renders partial updates in-place and prints finalized utterances cleanly."""

    def __init__(self, show_stats: bool = True) -> None:
        self.show_stats = show_stats
        self._has_partial = False
        self._lock = threading.Lock()

    def _clear_partial_line(self) -> None:
        if self._has_partial:
            cols = shutil.get_terminal_size((80, 20)).columns
            sys.stdout.write("\r" + " " * max(cols - 1, 1) + "\r")
            self._has_partial = False

    def __call__(self, event: TranscriptionEvent) -> None:
        with self._lock:
            if event.type == "partial":
                cols = shutil.get_terminal_size((80, 20)).columns
                line = f"[...] {event.text}"
                if len(line) >= cols:
                    line = line[: max(cols - 4, 1)] + "..."
                sys.stdout.write("\r" + line.ljust(max(cols - 1, 1)))
                sys.stdout.flush()
                self._has_partial = True
            else:
                self._clear_partial_line()
                if self.show_stats:
                    print(
                        f"[{event.latency_ms:.0f} ms | RTF {event.rtf:.2f}] {event.text}",
                        flush=True,
                    )
                else:
                    print(event.text, flush=True)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="stt-engine",
        description="100% offline, low-latency, CPU-optimized English Speech-to-Text engine.",
    )
    parser.add_argument(
        "--list-devices",
        action="store_true",
        help="List available audio input devices and exit.",
    )
    parser.add_argument(
        "--file",
        type=Path,
        default=None,
        help="Transcribe an offline WAV file instead of live microphone.",
    )
    parser.add_argument(
        "--realtime",
        action="store_true",
        help="Simulate real-time pacing when using --file.",
    )
    parser.add_argument(
        "--model",
        default="tiny.en",
        help="Local Whisper model name (default: tiny.en).",
    )
    parser.add_argument(
        "--models-dir",
        type=Path,
        default=None,
        help="Directory containing local models (default: ./models).",
    )
    parser.add_argument(
        "--device",
        default=None,
        help="Input audio device index or name substring.",
    )
    parser.add_argument(
        "--threads",
        type=int,
        default=4,
        help="CPU threads for CTranslate2 inference (default: 4).",
    )
    parser.add_argument(
        "--no-partials",
        action="store_true",
        help="Disable interim partial transcriptions; emit final utterances only.",
    )
    parser.add_argument(
        "--no-stats",
        action="store_true",
        help="Hide latency and RTF metrics in output.",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)

    if args.list_devices:
        devices = list_input_devices()
        if not devices:
            print("No audio input devices found.")
            return 1
        for dev in devices:
            print(
                f"[{dev['index']}] {dev['name']} "
                f"(ch={dev['channels']}, sr={dev['default_samplerate']:.0f})"
            )
        return 0

    device: int | str | None = args.device
    if isinstance(device, str) and device.isdigit():
        device = int(device)

    config = EngineConfig(
        asr_model_name=args.model,
        cpu_threads=args.threads,
        device=device,
        enable_partials=not args.no_partials,
    )
    if args.models_dir is not None:
        config.models_dir = args.models_dir

    printer = LiveTerminalPrinter(show_stats=not args.no_stats)
    pipeline = STTPipeline(config=config, on_event=printer)

    if args.file is not None:
        if not args.file.exists():
            print(f"Error: WAV file not found: {args.file}", file=sys.stderr)
            return 1
        pipeline.run_wav(args.file, realtime=args.realtime)
        return 0

    stop_event = threading.Event()
    print("Listening (100% offline, CPU mode)... Press Ctrl+C to stop.", flush=True)
    try:
        pipeline.run_microphone(stop_event=stop_event)
    except KeyboardInterrupt:
        stop_event.set()
        print("\nStopped.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
