"""Unit tests for SpeechSegmenter state machine with a deterministic mock VAD."""

import numpy as np

from stt_engine.vad import SpeechSegmenter


class _ScriptedVAD:
    def __init__(self, probs: list[float]) -> None:
        self._probs = iter(probs)

    def reset(self) -> None:
        pass

    def speech_probability(self, frame: np.ndarray) -> float:
        del frame
        return next(self._probs, 0.0)


def test_segmenter_preroll_and_hangover() -> None:
    # 3 silent frames, 6 speech frames, 4 silent frames (hangover=96ms -> 3 frames)
    probs = [0.1, 0.1, 0.1] + [0.9] * 6 + [0.1] * 4
    seg = SpeechSegmenter(
        vad=_ScriptedVAD(probs),
        sample_rate=16000,
        frame_samples=512,  # 32 ms
        threshold=0.5,
        neg_threshold=0.35,
        pre_roll_ms=64,  # 2 frames
        silence_hangover_ms=96,  # 3 frames
        min_speech_ms=96,  # 3 frames
        max_speech_ms=5000,
    )

    frame = np.ones(512, dtype=np.float32)
    events = [seg.process_frame(frame) for _ in probs]

    assert events[0] is None
    assert events[1] is None
    assert events[2] is None
    assert events[3] is not None and events[3].kind == "speech_start"
    # Pre-roll (2 frames) + 1st speech frame = 3 * 512 samples
    assert events[3].audio.size == 3 * 512

    # Hangover ends at index 3 + 6 + 3 - 1 = 11
    end_events = [e for e in events if e is not None and e.kind == "speech_end"]
    assert len(end_events) == 1
    assert not seg.is_speaking


def test_segmenter_discards_micro_clicks() -> None:
    # Only 1 speech frame (< min_speech_ms=160ms), then silence
    probs = [0.8, 0.0, 0.0, 0.0]
    seg = SpeechSegmenter(
        vad=_ScriptedVAD(probs),
        sample_rate=16000,
        frame_samples=512,
        silence_hangover_ms=96,
        min_speech_ms=160,
    )
    frame = np.ones(512, dtype=np.float32)
    events = [seg.process_frame(frame) for _ in probs]
    assert not any(e is not None and e.kind == "speech_end" for e in events)
