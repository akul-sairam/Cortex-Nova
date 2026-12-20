package com.fieldtorecord.pdf

import kotlin.math.PI
import kotlin.math.cos
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin
import kotlin.math.sqrt

data class FilteredAudioSegment(
    val startS: Double,
    val endS: Double,
    val reason: String,
    val rms: Float,
    val peakRatio: Float,
)

data class DspDenoiseResult(
    val audio: FloatArray,
    val snrBeforeDb: Double,
    val snrAfterDb: Double,
    val snrGainDb: Double,
    val rawDurationS: Double,
    val keptDurationS: Double,
    val filteredDurationS: Double,
    val filteredSegments: List<FilteredAudioSegment>,
)

/**
 * Pure-Kotlin 0 KB extra ML spectral denoiser & siren/tonality gate for Cortex Nova.
 * Zero Android dependencies so it runs identically on device and in JVM unit tests.
 *
 * Uses 512-point radix-2 FFT with sqrt-Hann analysis/synthesis and 50% overlap (hop=256),
 * satisfying exact COLA (sin^2 + cos^2 = 1) to avoid amplitude ripple on quiet speech.
 * Soft spectral gain floor (0.22) protects unvoiced drug consonants (p/t/k/f/s).
 */
object MedAsrDenoiser {
    const val SAMPLE_RATE = 16000
    private const val FFT_SIZE = 512
    private const val HALF_BINS = FFT_SIZE / 2 + 1
    private const val HOP = 256
    private const val OVER_SUBTRACT = 1.35
    private const val MIN_SPECTRAL_GAIN = 0.22
    private const val GAIN_SMOOTH_PREV = 0.65
    private const val CLEAN_SNR_BYPASS_DB = 24.0
    private const val MIN_NOISE_FLOOR_RMS = 0.002f
    private const val SIREN_WINDOW_SAMPLES = 8000 // 500 ms
    private const val SIREN_HOP_SAMPLES = 4000 // 250 ms
    private const val SIREN_ATTENUATION_GAIN = 0.15f

    private val sqrtHann = DoubleArray(FFT_SIZE) { i ->
        sqrt(0.5 * (1.0 - cos(2.0 * PI * i / FFT_SIZE)))
    }
    private val bitReversal = IntArray(FFT_SIZE).also { table ->
        val bits = Integer.numberOfTrailingZeros(FFT_SIZE)
        for (i in 0 until FFT_SIZE) {
            table[i] = Integer.reverse(i) ushr (32 - bits)
        }
    }
    private val twiddleCos = Array(9) { stage ->
        val half = 1 shl stage
        DoubleArray(half) { k -> cos(-PI * k / half) }
    }
    private val twiddleSin = Array(9) { stage ->
        val half = 1 shl stage
        DoubleArray(half) { k -> sin(-PI * k / half) }
    }

    fun estimateSnrDb(samples: FloatArray, frameSize: Int = 512, hop: Int = 256): Double {
        if (samples.size < frameSize) return 0.0
        val count = (samples.size - frameSize) / hop + 1
        val rmsList = DoubleArray(count)
        for (f in 0 until count) {
            val start = f * hop
            var sumSq = 0.0
            for (i in start until start + frameSize) {
                val v = samples[i].toDouble()
                sumSq += v * v
            }
            rmsList[f] = sqrt(sumSq / frameSize)
        }
        rmsList.sort()
        val p15 = rmsList[(count * 0.15).toInt().coerceIn(0, count - 1)]
        val p90 = rmsList[(count * 0.90).toInt().coerceIn(0, count - 1)]
        if (p90 <= 1e-6) return 0.0
        val floor = max(p15, 1e-5)
        return 20.0 * log10(p90 / floor)
    }

    private fun fftInPlace(real: DoubleArray, imag: DoubleArray, inverse: Boolean) {
        val n = real.size
        for (i in 0 until n) {
            val j = bitReversal[i]
            if (j > i) {
                val tr = real[i]; real[i] = real[j]; real[j] = tr
                val ti = imag[i]; imag[i] = imag[j]; imag[j] = ti
            }
        }
        val sign = if (inverse) -1.0 else 1.0
        var stage = 0
        var stageSize = 2
        while (stageSize <= n) {
            val half = stageSize / 2
            val cosRow = twiddleCos[stage]
            val sinRow = twiddleSin[stage]
            var group = 0
            while (group < n) {
                for (k in 0 until half) {
                    val even = group + k
                    val odd = even + half
                    val c = cosRow[k]
                    val s = sign * sinRow[k]
                    val tRe = c * real[odd] - s * imag[odd]
                    val tIm = c * imag[odd] + s * real[odd]
                    real[odd] = real[even] - tRe
                    imag[odd] = imag[even] - tIm
                    real[even] += tRe
                    imag[even] += tIm
                }
                group += stageSize
            }
            stage++
            stageSize *= 2
        }
        if (inverse) {
            val invN = 1.0 / n
            for (i in 0 until n) {
                real[i] *= invN
                imag[i] *= invN
            }
        }
    }

    /**
     * Softly attenuates narrow-band sirens/alarms and stationary broadband background noise
     * without hard-zeroing speech or deleting clinical dictation words.
     */
    fun process(input: FloatArray, sampleRate: Int = SAMPLE_RATE): DspDenoiseResult {
        val rawDurationS = input.size.toDouble() / sampleRate.toDouble()
        if (input.size < FFT_SIZE * 4) {
            val snr = estimateSnrDb(input)
            return DspDenoiseResult(input, snr, snr, 0.0, rawDurationS, rawDurationS, 0.0, emptyList())
        }

        val snrBefore = estimateSnrDb(input)
        val filteredSegments = ArrayList<FilteredAudioSegment>()

        // Pass 1: Detect sustained narrow-band sirens / out-of-band alarms (non-destructive soft attenuate).
        val afterSiren = input.copyOf()
        val sirenMask = BooleanArray(input.size)
        val winCount = (input.size - SIREN_WINDOW_SAMPLES) / SIREN_HOP_SAMPLES + 1
        val re = DoubleArray(FFT_SIZE)
        val im = DoubleArray(FFT_SIZE)

        val lowVocalBin = max(1, (250.0 * FFT_SIZE / sampleRate).toInt())
        val highVocalBin = min(HALF_BINS - 1, (3600.0 * FFT_SIZE / sampleRate).toInt())

        for (w in 0 until winCount) {
            val start = w * SIREN_HOP_SAMPLES
            val end = min(input.size, start + SIREN_WINDOW_SAMPLES)
            var sumSq = 0.0
            for (i in start until end) {
                val v = input[i].toDouble()
                sumSq += v * v
            }
            val rms = sqrt(sumSq / (end - start)).toFloat()
            if (rms < 0.01f) continue

            // Inspect centered 512-sample FFT frames inside the 500 ms window.
            var totalPeakRatio = 0.0
            var totalOutBandRatio = 0.0
            var subFrames = 0
            var pos = start
            while (pos + FFT_SIZE <= end) {
                for (i in 0 until FFT_SIZE) {
                    re[i] = input[pos + i].toDouble() * sqrtHann[i]
                    im[i] = 0.0
                }
                fftInPlace(re, im, inverse = false)
                var speechPow = 1e-12
                var totalPow = 1e-12
                var maxBinPow = 0.0
                for (b in 1 until HALF_BINS) {
                    val p = re[b] * re[b] + im[b] * im[b]
                    totalPow += p
                    if (b in lowVocalBin..highVocalBin) {
                        speechPow += p
                        if (p > maxBinPow) maxBinPow = p
                    }
                }
                totalPeakRatio += maxBinPow / speechPow
                totalOutBandRatio += max(0.0, totalPow - speechPow) / totalPow
                subFrames++
                pos += FFT_SIZE
            }
            if (subFrames == 0) continue
            val avgPeakRatio = totalPeakRatio / subFrames
            val avgOutBand = totalOutBandRatio / subFrames
            // Only flag strongly tonal narrow-band tones (sirens/beeps) or overwhelmingly non-vocal bursts.
            val reason = when {
                avgPeakRatio > 0.42 -> "narrowband_siren"
                avgOutBand > 0.80 -> "non_vocal_noise"
                else -> null
            }
            if (reason != null) {
                for (i in start until end) sirenMask[i] = true
                val prev = filteredSegments.lastOrNull()
                val segStart = start.toDouble() / sampleRate.toDouble()
                val segEnd = end.toDouble() / sampleRate.toDouble()
                if (prev != null && prev.reason == reason && segStart <= prev.endS + 0.05) {
                    filteredSegments[filteredSegments.lastIndex] = prev.copy(
                        endS = segEnd,
                        rms = max(prev.rms, rms),
                        peakRatio = max(prev.peakRatio, avgPeakRatio.toFloat()),
                    )
                } else {
                    filteredSegments.add(
                        FilteredAudioSegment(
                            startS = segStart,
                            endS = segEnd,
                            reason = reason,
                            rms = rms,
                            peakRatio = avgPeakRatio.toFloat(),
                        ),
                    )
                }
            }
        }

        var smoothedSirenGain = 1.0f
        var filteredSamples = 0
        for (i in afterSiren.indices) {
            val target = if (sirenMask[i]) SIREN_ATTENUATION_GAIN else 1.0f
            if (sirenMask[i]) filteredSamples++
            smoothedSirenGain += (target - smoothedSirenGain) * 0.01f
            afterSiren[i] *= smoothedSirenGain
        }

        // Skip spectral subtraction on very clean studio recordings so crisp speech is untouched.
        val noiseFloorRms = run {
            val frameCount = (afterSiren.size - FFT_SIZE) / HOP + 1
            val vals = DoubleArray(frameCount)
            for (f in 0 until frameCount) {
                var s = 0.0
                val off = f * HOP
                for (i in off until off + FFT_SIZE) {
                    val v = afterSiren[i].toDouble()
                    s += v * v
                }
                vals[f] = sqrt(s / FFT_SIZE)
            }
            vals.sort()
            vals[(frameCount * 0.15).toInt().coerceIn(0, frameCount - 1)].toFloat()
        }

        val denoised: FloatArray = if (snrBefore >= CLEAN_SNR_BYPASS_DB || noiseFloorRms < MIN_NOISE_FLOOR_RMS) {
            afterSiren
        } else {
            applySpectralGate(afterSiren)
        }

        val snrAfter = estimateSnrDb(denoised)
        val filteredDurationS = filteredSamples.toDouble() / sampleRate.toDouble()
        val keptDurationS = max(0.0, rawDurationS - filteredDurationS)
        return DspDenoiseResult(
            audio = denoised,
            snrBeforeDb = snrBefore,
            snrAfterDb = snrAfter,
            snrGainDb = snrAfter - snrBefore,
            rawDurationS = rawDurationS,
            keptDurationS = keptDurationS,
            filteredDurationS = filteredDurationS,
            filteredSegments = filteredSegments,
        )
    }

    private fun applySpectralGate(samples: FloatArray): FloatArray {
        val frameCount = (samples.size - FFT_SIZE) / HOP + 1
        val frameEnergies = DoubleArray(frameCount)
        val re = DoubleArray(FFT_SIZE)
        val im = DoubleArray(FFT_SIZE)

        // Compute per-frame energies to pick quietest 15% non-silent frames as noise profile.
        for (f in 0 until frameCount) {
            val off = f * HOP
            var sq = 0.0
            for (i in off until off + FFT_SIZE) {
                val v = samples[i].toDouble()
                sq += v * v
            }
            frameEnergies[f] = sq / FFT_SIZE
        }
        val order = frameEnergies.indices.sortedBy { frameEnergies[it] }
        val nonSilent = order.filter { frameEnergies[it] > 1e-7 }
        val noisePool = if (nonSilent.size >= 3) nonSilent else order
        val noiseTake = max(1, (noisePool.size * 0.15).toInt())

        val noiseMag = DoubleArray(HALF_BINS)
        for (idx in 0 until noiseTake) {
            val off = noisePool[idx] * HOP
            for (i in 0 until FFT_SIZE) {
                re[i] = samples[off + i].toDouble() * sqrtHann[i]
                im[i] = 0.0
            }
            fftInPlace(re, im, inverse = false)
            for (b in 0 until HALF_BINS) {
                noiseMag[b] += sqrt(re[b] * re[b] + im[b] * im[b])
            }
        }
        for (b in 0 until HALF_BINS) noiseMag[b] /= noiseTake.toDouble()

        val out = DoubleArray(samples.size)
        val norm = DoubleArray(samples.size)
        val prevGain = DoubleArray(HALF_BINS) { 1.0 }

        for (f in 0 until frameCount) {
            val off = f * HOP
            for (i in 0 until FFT_SIZE) {
                re[i] = samples[off + i].toDouble() * sqrtHann[i]
                im[i] = 0.0
            }
            fftInPlace(re, im, inverse = false)

            for (b in 0 until HALF_BINS) {
                val mag = sqrt(re[b] * re[b] + im[b] * im[b])
                val targetGain = if (mag > 1e-9) {
                    max(MIN_SPECTRAL_GAIN, (mag - OVER_SUBTRACT * noiseMag[b]) / mag)
                } else {
                    MIN_SPECTRAL_GAIN
                }
                val smoothGain = GAIN_SMOOTH_PREV * prevGain[b] + (1.0 - GAIN_SMOOTH_PREV) * targetGain
                prevGain[b] = smoothGain
                re[b] *= smoothGain
                im[b] *= smoothGain
                if (b in 1 until FFT_SIZE / 2) {
                    val mirror = FFT_SIZE - b
                    re[mirror] *= smoothGain
                    im[mirror] *= smoothGain
                }
            }

            fftInPlace(re, im, inverse = true)
            for (i in 0 until FFT_SIZE) {
                val w = sqrtHann[i]
                out[off + i] += re[i] * w
                norm[off + i] += w * w
            }
        }

        val result = FloatArray(samples.size)
        for (i in samples.indices) {
            val weight = norm[i]
            val valOut = if (weight > 1e-4) out[i] / weight else samples[i].toDouble()
            result[i] = valOut.coerceIn(-1.0, 1.0).toFloat()
        }
        return result
    }
}
