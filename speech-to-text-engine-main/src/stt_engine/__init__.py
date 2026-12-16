"""Offline, low-latency, CPU-optimized English speech-to-text engine."""

from stt_engine.asr import ASRResult, OfflineASR
from stt_engine.config import EngineConfig
from stt_engine.pipeline import STTPipeline, TranscriptionEvent
from stt_engine.postprocess import normalize_transcript
from stt_engine.server import create_server
from stt_engine.vad import SegmentEvent, SileroVAD, SpeechSegmenter

__all__ = [
    "ASRResult",
    "EngineConfig",
    "OfflineASR",
    "STTPipeline",
    "SegmentEvent",
    "SileroVAD",
    "SpeechSegmenter",
    "TranscriptionEvent",
    "create_server",
    "normalize_transcript",
]
__version__ = "0.1.0"
