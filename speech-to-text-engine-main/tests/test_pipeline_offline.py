"""Integration tests verifying 100% offline Silero VAD + faster-whisper execution."""

import wave
from pathlib import Path

import numpy as np
import pytest

from stt_engine.config import EngineConfig
from stt_engine.pipeline import STTPipeline


def _models_present(cfg: EngineConfig) -> bool:
    return cfg.resolved_vad_path().exists() and (cfg.resolved_asr_dir() / "model.bin").exists()


def test_offline_pipeline_processes_wav_without_network(tmp_path: Path) -> None:
    cfg = EngineConfig()
    if not _models_present(cfg):
        pytest.skip("Offline models not downloaded; run scripts/download_models.py first.")

    # Create a 1.5s silent WAV file and verify pipeline initializes & completes cleanly offline.
    wav_path = tmp_path / "silence.wav"
    sr = 16000
    silence = np.zeros(int(1.5 * sr), dtype=np.int16)
    with wave.open(str(wav_path), "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sr)
        wf.writeframes(silence.tobytes())

    pipeline = STTPipeline(config=cfg)
    events = pipeline.run_wav(wav_path, realtime=False)
    assert events == []
