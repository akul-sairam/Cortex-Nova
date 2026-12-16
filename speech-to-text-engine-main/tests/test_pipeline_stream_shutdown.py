"""Tests for lossless shutdown of streaming ASR jobs."""

import queue
import threading
from types import SimpleNamespace

import numpy as np

from stt_engine.config import EngineConfig
from stt_engine.pipeline import STTPipeline, _ASRJob, TranscriptionEvent


class _EmptySegmenter:
    def flush(self):
        return None

    def reset(self):
        pass


class _SlowASR:
    def __init__(self) -> None:
        self.started = threading.Event()
        self.release = threading.Event()

    def transcribe(self, audio, sample_rate: int, beam_size=None):
        del audio, sample_rate, beam_size
        self.started.set()
        if not self.release.wait(timeout=2):
            raise TimeoutError("test ASR was not released")
        return SimpleNamespace(
            text="Final transcript",
            latency_ms=20.0,
            audio_duration_s=1.0,
            rtf=0.02,
        )


def _pipeline(asr: _SlowASR, on_event) -> STTPipeline:
    pipeline = STTPipeline.__new__(STTPipeline)
    pipeline.config = EngineConfig()
    pipeline.on_event = on_event
    pipeline.asr = asr
    pipeline.segmenter = _EmptySegmenter()
    pipeline._job_queue = queue.Queue(maxsize=2)
    pipeline._utterance_id = 0
    pipeline._last_partial_time = 0.0
    pipeline._last_partial_text = ""
    pipeline._stream_worker = None
    pipeline._worker_errors = []
    return pipeline


def test_stream_stop_waits_for_final_asr_job() -> None:
    asr = _SlowASR()
    events: list[TranscriptionEvent] = []
    pipeline = _pipeline(asr, events.append)
    pipeline.start_stream_session()
    pipeline._enqueue_job(
        _ASRJob(utterance_id=1, is_final=True, audio=np.ones(512, dtype=np.float32))
    )

    stopped = threading.Event()
    stop_thread = threading.Thread(
        target=lambda: (pipeline.stop_stream_session(), stopped.set()),
        daemon=True,
    )
    stop_thread.start()
    assert asr.started.wait(timeout=1)
    assert not stopped.wait(timeout=0.05)

    asr.release.set()
    assert stopped.wait(timeout=2)
    assert [event.text for event in events] == ["Final transcript"]
    assert pipeline._stream_worker is None


def test_final_job_replaces_queued_partials_without_leaking_queue_tasks() -> None:
    pipeline = _pipeline(_SlowASR(), None)
    pipeline._job_queue.put_nowait(
        _ASRJob(utterance_id=1, is_final=False, audio=np.ones(512, dtype=np.float32))
    )
    pipeline._job_queue.put_nowait(
        _ASRJob(utterance_id=1, is_final=False, audio=np.ones(512, dtype=np.float32))
    )

    pipeline._enqueue_job(
        _ASRJob(utterance_id=1, is_final=True, audio=np.ones(512, dtype=np.float32))
    )

    assert pipeline._job_queue.qsize() == 1
    assert pipeline._job_queue.unfinished_tasks == 1
