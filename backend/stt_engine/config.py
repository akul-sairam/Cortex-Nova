"""Configuration dataclasses for the offline speech-to-text engine."""

from __future__ import annotations

from dataclasses import dataclass, field
from pathlib import Path


def default_models_dir() -> Path:
    """Return the default ./models directory relative to the repository root."""
    return Path(__file__).resolve().parent.parent.parent / "models"


def _find_hf_snapshot_dir(models_dir: Path, model_name: str) -> Path | None:
    """Locate a pre-cached Hugging Face faster-whisper snapshot directory if present."""
    repo_cache = models_dir / f"models--Systran--faster-whisper-{model_name}"
    snapshots_dir = repo_cache / "snapshots"
    if not snapshots_dir.exists():
        return None

    refs_main = repo_cache / "refs" / "main"
    if refs_main.exists():
        rev = refs_main.read_text(encoding="utf-8").strip()
        candidate = snapshots_dir / rev
        if (candidate / "model.bin").exists():
            return candidate

    for candidate in sorted(snapshots_dir.iterdir()):
        if candidate.is_dir() and (candidate / "model.bin").exists():
            return candidate
    return None


@dataclass(slots=True)
class EngineConfig:
    """Runtime configuration for audio capture, VAD, and offline ASR.

    Defaults are tuned for low-end x86_64/ARM CPUs (4-8 GB RAM) with low latency.
    """

    # Audio settings (Silero VAD & Whisper both expect 16 kHz mono)
    sample_rate: int = 16000
    channels: int = 1
    frame_samples: int = 512  # 32 ms at 16 kHz (required by Silero VAD v5/v6)
    device: int | str | None = None  # None = system default input device

    # VAD & Speech Segmenter settings
    vad_model_path: Path | None = None
    vad_threshold: float = 0.50
    vad_neg_threshold: float = 0.35  # Hysteresis lower bound to reduce chatter
    pre_roll_ms: int = 320  # Ring buffer before speech onset (~10 frames)
    silence_hangover_ms: int = 550  # Silence duration before finalizing utterance
    min_speech_ms: int = 160  # Ignore micro-clicks shorter than this
    max_speech_ms: int = 15000  # Force-finalize long monologues to bound latency

    # Offline ASR settings
    asr_model_name: str = "base.en"
    asr_model_dir: Path | None = None
    compute_type: str = "int8"
    cpu_threads: int = 4
    num_workers: int = 1
    beam_size: int = 3  # Beam search for accurate finals (partials use beam_size=1)

    # Streaming partial emission settings
    enable_partials: bool = True
    partial_interval_ms: int = 600  # Emit interim transcript every ~600 ms while speaking
    min_partial_audio_ms: int = 350  # Don't run partial ASR on tiny <350 ms clips

    # Paths
    models_dir: Path = field(default_factory=default_models_dir)

    def resolved_vad_path(self) -> Path:
        if self.vad_model_path is not None:
            return Path(self.vad_model_path)

        for candidate in (
            self.models_dir / "silero_vad.onnx",
            self.models_dir / "silero_vad_v6.onnx",
        ):
            if candidate.exists():
                return candidate

        try:
            import faster_whisper

            bundled = Path(faster_whisper.__file__).resolve().parent / "assets" / "silero_vad_v6.onnx"
            if bundled.exists():
                return bundled
        except ImportError:
            pass

        return self.models_dir / "silero_vad.onnx"

    def resolved_asr_dir(self) -> Path:
        if self.asr_model_dir is not None:
            return Path(self.asr_model_dir)

        flat_dir = self.models_dir / f"faster-whisper-{self.asr_model_name}"
        if (flat_dir / "model.bin").exists():
            return flat_dir

        hf_snapshot = _find_hf_snapshot_dir(self.models_dir, self.asr_model_name)
        if hf_snapshot is not None:
            return hf_snapshot

        # Fall back to any cached English Whisper size (e.g., tiny.en already staged)
        for fallback_name in ("base.en", "tiny.en", "small.en"):
            if fallback_name == self.asr_model_name:
                continue
            fb_flat = self.models_dir / f"faster-whisper-{fallback_name}"
            if (fb_flat / "model.bin").exists():
                return fb_flat
            fb_hf = _find_hf_snapshot_dir(self.models_dir, fallback_name)
            if fb_hf is not None:
                return fb_hf

        return flat_dir

    def effective_asr_model_name(self) -> str:
        """Return the effective locally staged Whisper model size name."""
        resolved = self.resolved_asr_dir()
        path_str = str(resolved).lower()
        for candidate in ("small.en", "base.en", "tiny.en"):
            if candidate in path_str:
                return candidate
        return self.asr_model_name
