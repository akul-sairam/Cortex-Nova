"""Lightweight offline noise removal, siren rejection, and speaker diarization.

Runs purely on NumPy (+ optional SileroVAD already shipped with the edge server).
No PyTorch/pyannote dependency, and the speaker embedder protocol stays pluggable
for future compact ONNX embedders (e.g. CAM++ / ECAPA-TDNN INT8).
"""

from __future__ import annotations

import math
from dataclasses import dataclass, field
from typing import Protocol

import numpy as np

from stt_engine.vad import VADBackend


class SpeakerEmbedder(Protocol):
    """Protocol for compact speaker embedding extractors."""

    def embed(self, samples: np.ndarray, sample_rate: int = 16000) -> np.ndarray: ...


@dataclass(slots=True)
class DiarizedTurn:
    """Single detected speech turn with keep/filter audit metadata."""

    speaker: str
    role: str
    start_s: float
    end_s: float
    similarity: float
    rms: float
    kept: bool
    reason: str
    audio: np.ndarray = field(repr=False)


@dataclass(slots=True)
class IsolationResult:
    """Output of denoising + VAD + target-speaker isolation."""

    cleaned_audio: np.ndarray = field(repr=False)
    denoised_full_audio: np.ndarray = field(repr=False)
    turns: list[DiarizedTurn]
    mode: str
    raw_duration_s: float
    kept_speech_s: float
    discarded_speech_s: float
    snr_before_db: float
    snr_after_db: float
    noise_reduction_db: float

    def to_metadata(self) -> dict[str, object]:
        return {
            "mode": self.mode,
            "raw_duration_s": round(self.raw_duration_s, 3),
            "kept_speech_s": round(self.kept_speech_s, 3),
            "discarded_speech_s": round(self.discarded_speech_s, 3),
            "snr_before_db": round(self.snr_before_db, 2),
            "snr_after_db": round(self.snr_after_db, 2),
            "noise_reduction_db": round(self.noise_reduction_db, 2),
            "turns": [
                {
                    "speaker": t.speaker,
                    "role": t.role,
                    "start_s": round(t.start_s, 3),
                    "end_s": round(t.end_s, 3),
                    "similarity": round(t.similarity, 3),
                    "rms": round(t.rms, 5),
                    "kept": t.kept,
                    "reason": t.reason,
                }
                for t in self.turns
            ],
        }


def butterworth_highpass(
    samples: np.ndarray,
    sample_rate: int = 16000,
    cutoff_hz: float = 85.0,
) -> np.ndarray:
    """2nd-order Butterworth high-pass filter (-12 dB/oct) for rumble/wind removal."""
    arr = np.asarray(samples, dtype=np.float32).ravel()
    if arr.size < 3 or cutoff_hz <= 0.0 or cutoff_hz >= sample_rate * 0.45:
        return arr
    omega = 2.0 * math.pi * cutoff_hz / float(sample_rate)
    cos_w = math.cos(omega)
    sin_w = math.sin(omega)
    alpha = sin_w / math.sqrt(2.0)
    norm = 1.0 + alpha
    b0 = ((1.0 + cos_w) * 0.5) / norm
    b1 = -(1.0 + cos_w) / norm
    b2 = b0
    a1 = (-2.0 * cos_w) / norm
    a2 = (1.0 - alpha) / norm

    out = np.empty(arr.size, dtype=np.float32)
    x1 = x2 = y1 = y2 = 0.0
    for i in range(arr.size):
        x0 = float(arr[i])
        y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
        out[i] = y0
        x2 = x1
        x1 = x0
        y2 = y1
        y1 = y0
    return out


def estimate_snr_db(samples: np.ndarray, frame_size: int = 512, hop: int = 256) -> float:
    """Estimate SNR (dB) comparing 90th-percentile active frame RMS vs 15th-percentile floor."""
    arr = np.asarray(samples, dtype=np.float32).ravel()
    if arr.size < frame_size:
        return 0.0
    n_frames = (arr.size - frame_size) // hop + 1
    energies = np.empty(n_frames, dtype=np.float64)
    for i in range(n_frames):
        seg = arr[i * hop : i * hop + frame_size]
        energies[i] = float(np.mean(seg * seg)) + 1e-12
    noise_floor = float(np.percentile(energies, 15))
    speech_level = float(np.percentile(energies, 90))
    return float(10.0 * math.log10(max(speech_level, noise_floor) / max(noise_floor, 1e-12)))


def denoise_spectral_gate(
    samples: np.ndarray,
    sample_rate: int = 16000,
    n_fft: int = 512,
    hop: int = 160,
    min_gain: float = 0.18,
    oversubtraction: float = 1.6,
) -> np.ndarray:
    """Adaptive Wiener-lite spectral gating with soft floor to preserve drug consonants.

    Never zeroes bins completely (min_gain >= 0.18) so unvoiced plosives/fricatives
    (p, t, k, f, s) and Whisper mel spectrograms stay natural.
    """
    arr = np.asarray(samples, dtype=np.float32).ravel()
    if arr.size < n_fft:
        return arr

    # Pad tail so overlap-add covers entire utterance cleanly.
    n_frames = int(math.ceil((arr.size - n_fft) / hop)) + 1
    padded_len = (n_frames - 1) * hop + n_fft
    padded = np.zeros(padded_len, dtype=np.float32)
    padded[: arr.size] = arr

    window = np.hanning(n_fft).astype(np.float32)
    spectra = np.empty((n_frames, n_fft // 2 + 1), dtype=np.complex64)
    frame_energy = np.empty(n_frames, dtype=np.float64)
    for i in range(n_frames):
        frame = padded[i * hop : i * hop + n_fft] * window
        spec = np.fft.rfft(frame)
        spectra[i] = spec
        frame_energy[i] = float(np.mean(np.abs(spec) ** 2))

    # Track noise spectrum from lowest-energy 15% of frames (steady hum/crowd/AC).
    noise_cutoff = np.percentile(frame_energy, 15)
    noise_mask = frame_energy <= noise_cutoff
    if not np.any(noise_mask):
        noise_mask = np.zeros(n_frames, dtype=bool)
        noise_mask[int(np.argmin(frame_energy))] = True

    power = np.abs(spectra) ** 2
    noise_psd = np.median(power[noise_mask], axis=0) + 1e-10

    # Wiener-lite gain with temporal smoothing to reduce musical noise.
    prev_gain = np.ones(n_fft // 2 + 1, dtype=np.float32)
    out = np.zeros(padded_len, dtype=np.float32)
    norm = np.zeros(padded_len, dtype=np.float32)
    win_sq = window * window

    for i in range(n_frames):
        snr_post = np.maximum(power[i] / noise_psd - oversubtraction, 0.0)
        gain = snr_post / (snr_post + 1.0)
        gain = np.clip(gain, min_gain, 1.0).astype(np.float32)
        smoothed = 0.65 * gain + 0.35 * prev_gain
        prev_gain = smoothed

        cleaned_frame = np.fft.irfft(spectra[i] * smoothed, n=n_fft).astype(np.float32) * window
        start = i * hop
        out[start : start + n_fft] += cleaned_frame
        norm[start : start + n_fft] += win_sq

    valid = norm > 1e-6
    out[valid] /= norm[valid]
    return np.clip(out[: arr.size], -1.0, 1.0).astype(np.float32, copy=False)


def is_siren_or_tone(samples: np.ndarray, sample_rate: int = 16000) -> bool:
    """Detect narrow-band sirens, alarms, or sustained tones lacking speech formants."""
    arr = np.asarray(samples, dtype=np.float32).ravel()
    if arr.size < 512:
        return False
    win = np.hanning(min(arr.size, 2048)).astype(np.float32)
    n_fft = win.size
    hop = max(1, n_fft // 2)
    n_frames = max(1, (arr.size - n_fft) // hop + 1)
    freqs = np.fft.rfftfreq(n_fft, d=1.0 / float(sample_rate))
    vocal_band = (freqs >= 300.0) & (freqs <= 3400.0)
    wide_band = (freqs >= 200.0) & (freqs <= 4500.0)

    tonal_frames = 0
    low_vocal_frames = 0
    for i in range(n_frames):
        start = i * hop
        seg = arr[start : start + n_fft]
        if seg.size < n_fft:
            break
        mag2 = np.abs(np.fft.rfft(seg * win)) ** 2 + 1e-12
        total = float(np.sum(mag2))
        vocal_ratio = float(np.sum(mag2[vocal_band])) / total
        band = mag2[wide_band]
        band_total = float(np.sum(band)) + 1e-12
        # Narrowband sirens concentrate >68% of band energy in just a few adjacent FFT bins,
        # whereas human speech spreads energy across multiple harmonics/formants.
        top_k = min(8, band.size)
        narrowband_ratio = float(np.sum(np.partition(band, -top_k)[-top_k:])) / band_total
        if narrowband_ratio > 0.72:
            tonal_frames += 1
        if vocal_ratio < 0.35:
            low_vocal_frames += 1
    checked = max(1, min(n_frames, (arr.size - n_fft) // hop + 1))
    return (tonal_frames / checked) > 0.60 or (low_vocal_frames / checked) > 0.75


def cosine_similarity(a: np.ndarray, b: np.ndarray) -> float:
    na = float(np.linalg.norm(a))
    nb = float(np.linalg.norm(b))
    if na < 1e-9 or nb < 1e-9:
        return 0.0
    return float(np.dot(a, b) / (na * nb))


class AcousticSpeakerEmbedder:
    """Zero-extra-model 42-D acoustic speaker signature (filterbank + spectral stats).

    Captures pitch-band energy tilt, vocal-tract formant distribution, and spectral
    shape without PyTorch or external weights. Swappable via SpeakerEmbedder protocol.
    """

    def __init__(self, n_bands: int = 16, sample_rate: int = 16000) -> None:
        self.n_bands = n_bands
        self.sample_rate = sample_rate
        self._edges = self._build_mel_edges(n_bands, 80.0, min(7600.0, sample_rate * 0.48))

    @staticmethod
    def _build_mel_edges(n_bands: int, f_low: float, f_high: float) -> np.ndarray:
        mel_low = 2595.0 * math.log10(1.0 + f_low / 700.0)
        mel_high = 2595.0 * math.log10(1.0 + f_high / 700.0)
        mels = np.linspace(mel_low, mel_high, n_bands + 2)
        return 700.0 * (10.0 ** (mels / 2595.0) - 1.0)

    def embed(self, samples: np.ndarray, sample_rate: int = 16000) -> np.ndarray:
        arr = np.asarray(samples, dtype=np.float32).ravel()
        n_fft = 512
        hop = 160
        if arr.size < n_fft:
            return np.zeros(self.n_bands * 2 + 6, dtype=np.float32)

        win = np.hanning(n_fft).astype(np.float32)
        freqs = np.fft.rfftfreq(n_fft, d=1.0 / float(sample_rate))
        n_frames = (arr.size - n_fft) // hop + 1

        # Keep only voiced/higher-energy frames so silence does not dilute voiceprint.
        energies = np.array(
            [float(np.mean(arr[i * hop : i * hop + n_fft] ** 2)) for i in range(n_frames)],
            dtype=np.float64,
        )
        thresh = max(float(np.percentile(energies, 35)), 1e-6)
        selected = [i for i in range(n_frames) if energies[i] >= thresh]
        if not selected:
            selected = list(range(n_frames))

        band_logs = np.empty((len(selected), self.n_bands), dtype=np.float64)
        centroids = np.empty(len(selected), dtype=np.float64)
        bandwidths = np.empty(len(selected), dtype=np.float64)
        zcrs = np.empty(len(selected), dtype=np.float64)

        band_masks = [
            (freqs >= self._edges[b]) & (freqs <= self._edges[b + 2])
            for b in range(self.n_bands)
        ]

        for row, i in enumerate(selected):
            seg = arr[i * hop : i * hop + n_fft]
            mag = np.abs(np.fft.rfft(seg * win)) + 1e-8
            power = mag * mag
            p_sum = float(np.sum(power)) + 1e-12
            centroid = float(np.sum(freqs * power) / p_sum)
            bw = math.sqrt(float(np.sum(((freqs - centroid) ** 2) * power) / p_sum))
            centroids[row] = centroid / 4000.0
            bandwidths[row] = bw / 4000.0
            zcrs[row] = float(np.mean(np.abs(np.diff(np.signbit(seg)))))
            for b, mask in enumerate(band_masks):
                val = float(np.mean(power[mask])) if np.any(mask) else 1e-8
                band_logs[row, b] = math.log(val + 1e-8)

        # Frame-level CMVN makes the signature invariant to mic distance / overall volume.
        band_mean = np.mean(band_logs, axis=0)
        band_mean = band_mean - float(np.mean(band_mean))
        band_std = np.std(band_logs, axis=0)
        stats = np.array([
            float(np.mean(centroids)), float(np.std(centroids)),
            float(np.mean(bandwidths)), float(np.std(bandwidths)),
            float(np.mean(zcrs)), float(np.std(zcrs)),
        ], dtype=np.float64)

        vec = np.concatenate([band_mean, band_std, stats]).astype(np.float32)
        norm = float(np.linalg.norm(vec))
        return vec / norm if norm > 1e-9 else vec


def _segment_speech_islands(
    samples: np.ndarray,
    sample_rate: int,
    vad: VADBackend | None,
    frame_samples: int = 512,
    onset: float = 0.48,
    release: float = 0.32,
    hangover_ms: int = 420,
    min_ms: int = 200,
    max_window_s: float = 2.0,
) -> list[tuple[int, int]]:
    """Find speech islands via Silero VAD (or adaptive RMS fallback), splitting long spans."""
    n_frames = samples.size // frame_samples
    if n_frames == 0:
        return [(0, samples.size)] if samples.size > 0 else []

    if vad is not None:
        vad.reset()
        probs = np.array(
            [vad.speech_probability(samples[i * frame_samples : (i + 1) * frame_samples]) for i in range(n_frames)],
            dtype=np.float32,
        )
    else:
        rms = np.array(
            [
                float(np.sqrt(np.mean(samples[i * frame_samples : (i + 1) * frame_samples] ** 2)))
                for i in range(n_frames)
            ],
            dtype=np.float32,
        )
        floor = float(np.percentile(rms, 20))
        peak = max(float(np.percentile(rms, 95)), floor + 1e-5)
        probs = np.clip((rms - floor) / (peak - floor), 0.0, 1.0)
        onset = 0.25
        release = 0.14

    frame_ms = frame_samples / float(sample_rate) * 1000.0
    hangover_frames = max(1, int(round(hangover_ms / frame_ms)))
    min_frames = max(1, int(round(min_ms / frame_ms)))
    pre_frames = max(1, int(round(180.0 / frame_ms)))

    islands: list[tuple[int, int]] = []
    speaking = False
    start_f = 0
    silence_f = 0
    for i, p in enumerate(probs):
        if not speaking:
            if p >= onset:
                speaking = True
                start_f = max(0, i - pre_frames)
                silence_f = 0
        else:
            if p >= release:
                silence_f = 0
            else:
                silence_f += 1
                if silence_f >= hangover_frames:
                    end_f = min(n_frames, i + 1)
                    if end_f - start_f >= min_frames:
                        islands.append((start_f * frame_samples, end_f * frame_samples))
                    speaking = False
                    silence_f = 0
    if speaking and n_frames - start_f >= min_frames:
        islands.append((start_f * frame_samples, samples.size))

    # Split long continuous spans into ~2.0s windows so speaker changes are separated.
    max_samples = int(max_window_s * sample_rate)
    split_spans: list[tuple[int, int]] = []
    for s, e in islands:
        if e - s <= int(max_samples * 1.25):
            split_spans.append((s, e))
        else:
            cursor = s
            while cursor < e:
                chunk_end = min(e, cursor + max_samples)
                if chunk_end - cursor >= int(0.45 * sample_rate) or not split_spans:
                    split_spans.append((cursor, chunk_end))
                cursor = chunk_end
    return split_spans


def diarize_and_isolate(
    samples: np.ndarray,
    vad: VADBackend | None = None,
    enroll_audio: np.ndarray | None = None,
    embedder: SpeakerEmbedder | None = None,
    sample_rate: int = 16000,
    enroll_onset_sim: float = 0.72,
    enroll_hold_sim: float = 0.60,
    cluster_sim_threshold: float = 0.76,
    enable_denoise: bool = True,
    enable_siren_gate: bool = True,
) -> IsolationResult:
    """Run HPF -> spectral denoise -> VAD -> siren gate -> target-speaker isolation.

    Always retains rejected turns in `result.turns` for safety audit review.
    """
    raw = np.asarray(samples, dtype=np.float32).ravel()
    raw_duration_s = raw.size / float(sample_rate) if sample_rate > 0 else 0.0
    if raw.size == 0:
        return IsolationResult(raw, raw, [], "empty", 0.0, 0.0, 0.0, 0.0, 0.0, 0.0)

    mean_val = float(np.mean(raw))
    centered = (raw - mean_val).astype(np.float32) if abs(mean_val) > 1e-6 else raw
    filtered = butterworth_highpass(centered, sample_rate=sample_rate, cutoff_hz=85.0)
    snr_before = estimate_snr_db(filtered)

    denoised = denoise_spectral_gate(filtered, sample_rate=sample_rate) if enable_denoise else filtered
    snr_after = estimate_snr_db(denoised)
    noise_reduction_db = max(0.0, snr_after - snr_before)

    spans = _segment_speech_islands(denoised, sample_rate=sample_rate, vad=vad)
    if not spans:
        return IsolationResult(
            cleaned_audio=np.empty(0, dtype=np.float32),
            denoised_full_audio=denoised,
            turns=[],
            mode="no_speech",
            raw_duration_s=raw_duration_s,
            kept_speech_s=0.0,
            discarded_speech_s=0.0,
            snr_before_db=snr_before,
            snr_after_db=snr_after,
            noise_reduction_db=noise_reduction_db,
        )

    active_embedder = embedder or AcousticSpeakerEmbedder(sample_rate=sample_rate)
    span_items = []
    for s, e in spans:
        seg = denoised[s:e]
        rms = float(np.sqrt(np.mean(seg * seg)))
        siren = enable_siren_gate and is_siren_or_tone(seg, sample_rate=sample_rate)
        emb = active_embedder.embed(seg, sample_rate=sample_rate) if not siren else np.zeros(1, dtype=np.float32)
        span_items.append((s, e, seg, rms, siren, emb))

    # Median/peak RMS proximity hint favors close-mic paramedic over distant shouting.
    non_siren_rms = sorted(item[3] for item in span_items if not item[4])
    ref_rms = max(non_siren_rms[-1], 1e-5) if non_siren_rms else 1e-5

    turns: list[DiarizedTurn] = []
    if enroll_audio is not None and np.asarray(enroll_audio).size >= 800:
        mode = "enrolled"
        ref_clean = butterworth_highpass(np.asarray(enroll_audio, dtype=np.float32).ravel(), sample_rate=sample_rate)
        if enable_denoise:
            ref_clean = denoise_spectral_gate(ref_clean, sample_rate=sample_rate)
        target_emb = active_embedder.embed(ref_clean, sample_rate=sample_rate)
        prev_kept = False
        for s, e, seg, rms, siren, emb in span_items:
            if siren:
                turns.append(DiarizedTurn("NOISE", "SIREN_OR_ALARM", s / sample_rate, e / sample_rate, 0.0, rms, False, "siren_tone_gate", seg))
                prev_kept = False
                continue
            sim = cosine_similarity(emb, target_emb)
            dur_s = (e - s) / float(sample_rate)
            # Short utterance safeguard: avoid dropping brief drug names/doses.
            if dur_s < 0.8 and rms >= ref_rms * 0.45:
                kept = True
                reason = "short_foreground_safeguard"
            else:
                thresh = enroll_hold_sim if prev_kept else enroll_onset_sim
                kept = sim >= thresh
                reason = "matches_enrolled_paramedic" if kept else "below_voiceprint_threshold"
            prev_kept = kept
            turns.append(
                DiarizedTurn(
                    speaker="SPEAKER_1" if kept else "SPEAKER_2",
                    role="PARAMEDIC" if kept else "BACKGROUND",
                    start_s=s / sample_rate,
                    end_s=e / sample_rate,
                    similarity=sim,
                    rms=rms,
                    kept=kept,
                    reason=reason,
                    audio=seg,
                )
            )
    else:
        # Unenrolled mode: energy-weighted cosine clustering picks dominant close-mic cluster.
        clusters: list[dict[str, object]] = []
        assignments: list[int] = []
        for s, e, seg, rms, siren, emb in span_items:
            if siren:
                assignments.append(-1)
                continue
            best_c = -1
            best_sim = -1.0
            for ci, c in enumerate(clusters):
                sim = cosine_similarity(emb, c["centroid"])  # type: ignore[arg-type]
                if sim > best_sim:
                    best_sim = sim
                    best_c = ci
            if best_c >= 0 and best_sim >= cluster_sim_threshold:
                c = clusters[best_c]
                weight = float(c["weight"])  # type: ignore[arg-type]
                new_centroid = c["centroid"] * weight + emb * rms  # type: ignore[operator]
                norm = float(np.linalg.norm(new_centroid))
                c["centroid"] = new_centroid / norm if norm > 1e-9 else new_centroid
                c["weight"] = weight + rms
                c["rms_sum"] = float(c["rms_sum"]) + rms * ((e - s) / float(sample_rate))  # type: ignore[arg-type]
                assignments.append(best_c)
            else:
                clusters.append({"centroid": emb.copy(), "weight": rms, "rms_sum": rms * ((e - s) / float(sample_rate))})
                assignments.append(len(clusters) - 1)

        if len(clusters) <= 1:
            mode = "single_speaker"
            dominant = 0
        else:
            mode = "clustered"
            dominant = max(range(len(clusters)), key=lambda ci: float(clusters[ci]["rms_sum"]))  # type: ignore[arg-type]

        for (s, e, seg, rms, siren, emb), ci in zip(span_items, assignments):
            if siren or ci < 0:
                turns.append(DiarizedTurn("NOISE", "SIREN_OR_ALARM", s / sample_rate, e / sample_rate, 0.0, rms, False, "siren_tone_gate", seg))
                continue
            sim = cosine_similarity(emb, clusters[dominant]["centroid"])  # type: ignore[arg-type]
            is_target = ci == dominant
            turns.append(
                DiarizedTurn(
                    speaker="SPEAKER_1" if is_target else f"SPEAKER_{ci + 2 if ci < dominant else ci + 1}",
                    role="PARAMEDIC" if is_target else "BACKGROUND",
                    start_s=s / sample_rate,
                    end_s=e / sample_rate,
                    similarity=sim,
                    rms=rms,
                    kept=is_target,
                    reason="dominant_foreground_speaker" if is_target else "secondary_background_speaker",
                    audio=seg,
                )
            )

    kept_chunks: list[np.ndarray] = []
    gap = np.zeros(int(0.18 * sample_rate), dtype=np.float32)
    kept_speech_s = 0.0
    discarded_speech_s = 0.0
    for turn in turns:
        dur = max(0.0, turn.end_s - turn.start_s)
        if turn.kept:
            kept_speech_s += dur
            if kept_chunks:
                kept_chunks.append(gap)
            kept_chunks.append(turn.audio)
        else:
            discarded_speech_s += dur

    cleaned_audio = np.concatenate(kept_chunks) if kept_chunks else np.empty(0, dtype=np.float32)
    return IsolationResult(
        cleaned_audio=cleaned_audio,
        denoised_full_audio=denoised,
        turns=turns,
        mode=mode,
        raw_duration_s=raw_duration_s,
        kept_speech_s=kept_speech_s,
        discarded_speech_s=discarded_speech_s,
        snr_before_db=snr_before,
        snr_after_db=snr_after,
        noise_reduction_db=noise_reduction_db,
    )
