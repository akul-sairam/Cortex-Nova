package com.fieldtorecord.pdf

import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

/**
 * Dynamically parsed medical lexicon loaded from the shared `med_lexicon.json` asset.
 * Keeps RN extraction/correction and Kotlin MedASR hotword/rescoring strictly in sync.
 */
data class LoadedMedLexicon(
    val brands: Set<String>,
    val generics: Set<String>,
    val aliases: Set<String>,
    val allHotwords: List<String>,
    val phoneticPhrases: Map<String, String>,
    val knownTypos: Map<String, String>,
    val displayNames: Map<String, String>,
) {
    val allExactTerms: Set<String> = brands + generics
}

object MedAsrLexicon {
    // Pairs where silent auto-rewrite or N-best LASA flipping is clinically dangerous.
    val LASA_GROUPS: List<List<String>> = listOf(
        listOf("hydralazine", "hydroxyzine"),
        listOf("morphine", "hydromorphone"),
        listOf("epinephrine", "ephedrine"),
        listOf("dopamine", "dobutamine"),
        listOf("lorazepam", "diazepam"),
        listOf("lidocaine", "bupivacaine"),
        listOf("fentanyl", "sufentanil", "alfentanil"),
        listOf("ceftriaxone", "cefepime"),
        listOf("atropine", "adenosine"),
        listOf("heparin", "aspirin"),
        listOf("epinephrine", "norepinephrine"),
        listOf("hypotension", "hypertension"),
        listOf("hypoglycemia", "hyperglycemia"),
        listOf("metoprolol", "metoclopramide"),
        listOf("dexamethasone", "desmopressin"),
    )

    val LASA_LOOKUP: Map<String, Set<String>> = buildMap {
        for (group in LASA_GROUPS) {
            for (term in group) {
                val peers = getOrPut(term) { LinkedHashSet<String>() } as MutableSet<String>
                for (peer in group) {
                    if (peer != term) peers.add(peer)
                }
            }
        }
    }

    val LASA_TERMS: Set<String> = LASA_LOOKUP.keys

    fun isLasaTerm(term: String): Boolean = term.trim().lowercase() in LASA_TERMS

    fun parse(jsonText: String): LoadedMedLexicon {
        val root = JSONObject(jsonText)
        val brands = LinkedHashSet<String>()
        val generics = LinkedHashSet<String>()
        val aliases = LinkedHashSet<String>()
        val hotwords = LinkedHashSet<String>()
        val phoneticPhrases = LinkedHashMap<String, String>()
        val knownTypos = LinkedHashMap<String, String>()
        val displayNames = LinkedHashMap<String, String>()

        val singleBrands = root.optJSONArray("single_brands")
        if (singleBrands != null) {
            for (i in 0 until singleBrands.length()) {
                val item = singleBrands.optJSONObject(i) ?: continue
                val brand = item.optString("brand").trim().lowercase()
                val display = item.optString("display").trim().ifEmpty { brand }
                val generic = item.optString("generic").trim().lowercase()
                val requireCue = item.optBoolean("require_strength_or_cue", false)
                if (brand.isNotEmpty() && !requireCue) {
                    brands.add(brand)
                    hotwords.add(brand)
                    displayNames[brand] = display
                }
                if (generic.isNotEmpty()) {
                    generics.add(generic)
                    hotwords.add(generic)
                }
                val aliasArr = item.optJSONArray("aliases")
                if (aliasArr != null) {
                    for (j in 0 until aliasArr.length()) {
                        val alias = aliasArr.optString(j).trim().lowercase()
                        if (alias.isEmpty()) continue
                        aliases.add(alias)
                        hotwords.add(alias)
                        if (alias.contains(' ')) {
                            if (brand !in LASA_TERMS && generic !in LASA_TERMS) {
                                phoneticPhrases[alias] = display
                            }
                        } else if (!alias.contains('-') && alias.none { it.isDigit() } &&
                            alias != brand && alias != generic &&
                            brand !in LASA_TERMS && generic !in LASA_TERMS
                        ) {
                            knownTypos[alias] = display
                        }
                    }
                }
            }
        }

        val comboBrands = root.optJSONArray("combination_brands")
        if (comboBrands != null) {
            for (i in 0 until comboBrands.length()) {
                val item = comboBrands.optJSONObject(i) ?: continue
                val brand = item.optString("brand").trim().lowercase()
                val display = item.optString("display").trim().ifEmpty { brand }
                if (brand.isNotEmpty()) {
                    brands.add(brand)
                    hotwords.add(brand)
                    displayNames[brand] = display
                }
                val ingredients = item.optJSONArray("default_ingredients")
                if (ingredients != null) {
                    for (j in 0 until ingredients.length()) {
                        val ing = ingredients.optJSONObject(j)?.optString("generic")?.trim()?.lowercase().orEmpty()
                        if (ing.isNotEmpty()) {
                            generics.add(ing)
                            hotwords.add(ing)
                        }
                    }
                }
                val aliasArr = item.optJSONArray("aliases")
                if (aliasArr != null) {
                    for (j in 0 until aliasArr.length()) {
                        val alias = aliasArr.optString(j).trim().lowercase()
                        if (alias.isEmpty()) continue
                        aliases.add(alias)
                        hotwords.add(alias)
                        if (alias.contains(' ')) {
                            phoneticPhrases[alias] = display
                        } else if (!alias.contains('-') && alias.none { it.isDigit() } && alias != brand) {
                            knownTypos[alias] = display
                        }
                    }
                }
            }
        }

        val phrasesObj = root.optJSONObject("phonetic_brand_phrases")
        if (phrasesObj != null) {
            val keys = phrasesObj.keys()
            while (keys.hasNext()) {
                val key = keys.next().trim().lowercase()
                val targetRaw = phrasesObj.optString(key).trim()
                if (key.isEmpty() || targetRaw.isEmpty()) continue
                val targetLow = targetRaw.lowercase()
                // Never auto-rewrite phrases targeting LASA drugs!
                if (targetLow in LASA_TERMS) continue
                val display = displayNames[targetLow] ?: targetRaw
                aliases.add(key)
                hotwords.add(key)
                if (key.contains(' ')) {
                    phoneticPhrases[key] = display
                } else {
                    knownTypos[key] = display
                }
            }
        }

        return LoadedMedLexicon(
            brands = brands,
            generics = generics,
            aliases = aliases,
            allHotwords = hotwords.toList(),
            phoneticPhrases = phoneticPhrases,
            knownTypos = knownTypos,
            displayNames = displayNames,
        )
    }
}

/**
 * Pure-Kotlin audio conditioning and pause-aware chunking for MedASR (16 kHz mono).
 * Zero Android dependencies so it can be unit-tested directly on the JVM.
 */
object MedAsrAudioPreprocessor {
    const val SAMPLE_RATE = 16000
    const val MIN_AUDIO_SAMPLES = 400
    const val SILENCE_RMS_THRESHOLD = 0.002f
    const val SILENCE_PEAK_THRESHOLD = 0.015f
    const val QUIET_PEAK_THRESHOLD = 0.35f
    const val CHUNK_NOISE_RMS_FLOOR = 0.004f
    const val TARGET_PEAK = 0.70f
    const val MAX_GAIN = 8.0f
    const val TRIM_FRAME_SAMPLES = 320 // 20 ms at 16 kHz
    const val TRIM_RMS_THRESHOLD = 0.003f
    const val TRIM_PAD_SAMPLES = 2560 // 160 ms padding preserves word-initial plosives
    const val PAUSE_WINDOW_SAMPLES = 3200 // 200 ms pause search window
    const val PAUSE_HOP_SAMPLES = 320 // 20 ms step
    const val PAUSE_MIN_RMS = 0.012f
    const val PAUSE_OVERLAP_SAMPLES = 4000 // 250 ms total overlap across quiet breaks
    const val DEFAULT_MAX_CHUNK_SAMPLES = 30 * SAMPLE_RATE
    const val DEFAULT_OVERLAP_SAMPLES = 2 * SAMPLE_RATE

    private const val PARAGRAPH_SENTINEL = "\u0000PARA\u0000"

    /**
     * Conditions raw mono float32 PCM (range ~[-1, 1]) for MedASR.
     * Returns null when the recording is effectively silent so we avoid hallucinating on dead air.
     */
    fun prepareAudio(raw: FloatArray): FloatArray? {
        if (raw.size < MIN_AUDIO_SAMPLES) {
            return null
        }
        val centered = removeDcOffset(raw)
        val filtered = applyHighPassFilter(centered, SAMPLE_RATE, 85f)
        val rms = computeRms(filtered, 0, filtered.size)
        val peak = computePeak(filtered)
        if (rms < SILENCE_RMS_THRESHOLD || peak < SILENCE_PEAK_THRESHOLD) {
            return null
        }
        val trimmed = trimSilence(filtered)
        val usable = if (trimmed.size >= MIN_AUDIO_SAMPLES) trimmed else filtered
        return normalizeQuietAudio(usable)
    }

    /**
     * Second-order Butterworth biquad high-pass filter (~85 Hz, -12 dB/octave)
     * removes ambulance engine rumble, road noise, and wind while preserving speech.
     */
    fun applyHighPassFilter(samples: FloatArray, sampleRate: Int = SAMPLE_RATE, cutoffHz: Float = 85f): FloatArray {
        if (samples.size < 3 || cutoffHz <= 0f || cutoffHz >= sampleRate * 0.45f) return samples
        val omega = 2.0 * Math.PI * cutoffHz.toDouble() / sampleRate.toDouble()
        val cosW = cos(omega)
        val sinW = kotlin.math.sin(omega)
        val alpha = sinW / sqrt(2.0) // Q = 1 / sqrt(2) Butterworth response
        val norm = 1.0 + alpha
        val b0 = ((1.0 + cosW) * 0.5) / norm
        val b1 = -(1.0 + cosW) / norm
        val b2 = b0
        val a1 = (-2.0 * cosW) / norm
        val a2 = (1.0 - alpha) / norm

        val out = FloatArray(samples.size)
        var x1 = 0.0
        var x2 = 0.0
        var y1 = 0.0
        var y2 = 0.0
        for (i in samples.indices) {
            val x0 = samples[i].toDouble()
            val y0 = b0 * x0 + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
            out[i] = y0.toFloat()
            x2 = x1
            x1 = x0
            y2 = y1
            y1 = y0
        }
        return out
    }

    /**
     * Gentle, non-destructive proximity expander for Android (0 KB extra ML models).
     * Slightly attenuates distant low-energy frames (floor 0.35x, never hard-zeroed)
     * with smooth attack/release so close-mic paramedic speech stands out while raw
     * 16 kHz WAV on disk stays untouched for faithful clinical replay.
     */
    fun applyGentleProximityGate(
        samples: FloatArray,
        sampleRate: Int = SAMPLE_RATE,
        floorGain: Float = 0.35f,
    ): FloatArray {
        val frameSize = max(160, sampleRate / 50) // 20 ms
        if (samples.size < frameSize * 4) return samples
        val frameCount = (samples.size + frameSize - 1) / frameSize
        val rmsValues = FloatArray(frameCount)
        for (f in 0 until frameCount) {
            val start = f * frameSize
            val end = min(samples.size, start + frameSize)
            rmsValues[f] = computeRms(samples, start, end)
        }
        val sorted = rmsValues.copyOf().also { it.sort() }
        val noiseFloor = sorted[(frameCount * 0.15).toInt().coerceIn(0, frameCount - 1)]
        val speechRef = sorted[(frameCount * 0.90).toInt().coerceIn(0, frameCount - 1)]
        // Skip gating on uniform/clean studio recordings with negligible noise contrast.
        if (speechRef <= noiseFloor * 2.5f || noiseFloor < 0.004f) {
            return samples
        }
        val threshold = max(noiseFloor * 1.8f, speechRef * 0.16f)
        val out = FloatArray(samples.size)
        var smoothedGain = 1.0f
        for (f in 0 until frameCount) {
            val targetGain = if (rmsValues[f] >= threshold) {
                1.0f
            } else {
                val ratio = (rmsValues[f] / max(threshold, 1e-6f)).coerceIn(0f, 1f)
                floorGain + (1.0f - floorGain) * ratio
            }
            val alpha = if (targetGain > smoothedGain) 0.55f else 0.18f
            val start = f * frameSize
            val end = min(samples.size, start + frameSize)
            for (i in start until end) {
                smoothedGain += (targetGain - smoothedGain) * alpha
                out[i] = samples[i] * smoothedGain
            }
        }
        return out
    }

    /**
     * Per-chunk amplitude leveling so quiet drug names spoken further from the mic
     * are still boosted even when another chunk had a loud peak. Noise-floor gated
     * to avoid amplifying dead air.
     */
    fun normalizeChunkAudio(chunk: FloatArray): FloatArray {
        if (chunk.size < MIN_AUDIO_SAMPLES) return chunk
        val rms = computeRms(chunk, 0, chunk.size)
        if (rms < CHUNK_NOISE_RMS_FLOOR) return chunk
        return normalizeQuietAudio(chunk)
    }

    fun removeDcOffset(samples: FloatArray): FloatArray {
        if (samples.isEmpty()) return samples
        var sum = 0.0
        for (sample in samples) {
            sum += sample
        }
        val mean = (sum / samples.size).toFloat()
        if (abs(mean) < 1e-6f) {
            return samples
        }
        return FloatArray(samples.size) { index -> samples[index] - mean }
    }

    fun computeRms(samples: FloatArray, start: Int, end: Int): Float {
        if (end <= start) return 0f
        var sumSquares = 0.0
        for (index in start until end) {
            val v = samples[index].toDouble()
            sumSquares += v * v
        }
        return sqrt(sumSquares / (end - start)).toFloat()
    }

    fun computePeak(samples: FloatArray): Float {
        var peak = 0f
        for (sample in samples) {
            val mag = abs(sample)
            if (mag > peak) peak = mag
        }
        return peak
    }

    fun trimSilence(samples: FloatArray): FloatArray {
        if (samples.size <= TRIM_FRAME_SAMPLES * 2) return samples
        var firstSpeech = -1
        var lastSpeech = -1
        var offset = 0
        while (offset < samples.size) {
            val frameEnd = min(samples.size, offset + TRIM_FRAME_SAMPLES)
            if (computeRms(samples, offset, frameEnd) >= TRIM_RMS_THRESHOLD) {
                if (firstSpeech < 0) firstSpeech = offset
                lastSpeech = frameEnd
            }
            offset += TRIM_FRAME_SAMPLES
        }
        if (firstSpeech < 0 || lastSpeech <= firstSpeech) {
            return FloatArray(0)
        }
        val paddedStart = max(0, firstSpeech - TRIM_PAD_SAMPLES)
        val paddedEnd = min(samples.size, lastSpeech + TRIM_PAD_SAMPLES)
        return if (paddedStart == 0 && paddedEnd == samples.size) {
            samples
        } else {
            samples.copyOfRange(paddedStart, paddedEnd)
        }
    }

    /**
     * Scales quiet recordings upward using a robust high-percentile amplitude estimate
     * (so a single mic click does not prevent boosting quiet dictation).
     */
    fun normalizeQuietAudio(samples: FloatArray): FloatArray {
        val peak = computePeak(samples)
        if (peak <= 0f || peak >= QUIET_PEAK_THRESHOLD) {
            return samples
        }
        val robustAmp = estimatePercentileAmplitude(samples, 0.998)
        val ref = max(robustAmp, peak * 0.5f)
        if (ref <= 0f || ref >= QUIET_PEAK_THRESHOLD) {
            return samples
        }
        val gain = min(MAX_GAIN, TARGET_PEAK / ref)
        if (gain <= 1.05f) {
            return samples
        }
        return FloatArray(samples.size) { index ->
            (samples[index] * gain).coerceIn(-0.99f, 0.99f)
        }
    }

    private fun estimatePercentileAmplitude(samples: FloatArray, percentile: Double): Float {
        val maxSamples = 4096
        val stride = max(1, samples.size / maxSamples)
        val count = (samples.size + stride - 1) / stride
        val magnitudes = FloatArray(count)
        var out = 0
        var idx = 0
        while (idx < samples.size && out < count) {
            magnitudes[out++] = abs(samples[idx])
            idx += stride
        }
        magnitudes.sort(0, out)
        val pos = ((out - 1) * percentile).toInt().coerceIn(0, max(0, out - 1))
        return magnitudes[pos]
    }

    /**
     * Splits long recordings on low-energy pauses inside [18s, maxChunk] whenever possible,
     * falling back to fixed overlap chunking only for uninterrupted speech.
     */
    fun splitAudioOnPauses(
        audio: FloatArray,
        maxChunkSamples: Int = DEFAULT_MAX_CHUNK_SAMPLES,
        overlapSamples: Int = DEFAULT_OVERLAP_SAMPLES,
    ): List<FloatArray> {
        if (audio.size <= maxChunkSamples) {
            return listOf(audio)
        }
        val chunks = ArrayList<FloatArray>()
        val searchLead = min(maxChunkSamples * 3 / 5, max(maxChunkSamples / 2, maxChunkSamples - 12 * SAMPLE_RATE))
        val stepFallback = max(1, maxChunkSamples - overlapSamples)
        var start = 0
        while (start < audio.size) {
            val remaining = audio.size - start
            if (remaining <= maxChunkSamples) {
                chunks.add(audio.copyOfRange(start, audio.size))
                break
            }
            val searchStart = start + searchLead
            val searchEnd = start + maxChunkSamples - PAUSE_WINDOW_SAMPLES
            if (searchEnd <= searchStart) {
                chunks.add(audio.copyOfRange(start, start + maxChunkSamples))
                start += stepFallback
                continue
            }

            // Sample chunk median RMS so pause detection adapts to noisy EMS backgrounds.
            val chunkRmsValues = ArrayList<Float>()
            var sIdx = start
            while (sIdx + PAUSE_WINDOW_SAMPLES <= start + maxChunkSamples) {
                chunkRmsValues.add(computeRms(audio, sIdx, sIdx + PAUSE_WINDOW_SAMPLES))
                sIdx += PAUSE_WINDOW_SAMPLES
            }
            chunkRmsValues.sort()
            val medianRms = if (chunkRmsValues.isEmpty()) 0f else chunkRmsValues[chunkRmsValues.size / 2]

            var bestPos = -1
            var bestRms = Float.POSITIVE_INFINITY
            var pos = searchStart
            while (pos <= searchEnd) {
                val windowRms = computeRms(audio, pos, pos + PAUSE_WINDOW_SAMPLES)
                if (windowRms < bestRms) {
                    bestRms = windowRms
                    bestPos = pos
                }
                pos += PAUSE_HOP_SAMPLES
            }

            val quietEnough = bestPos >= 0 && bestRms <= max(PAUSE_MIN_RMS, medianRms * 0.35f)
            if (quietEnough) {
                val splitCenter = bestPos + PAUSE_WINDOW_SAMPLES / 2
                val chunkEnd = min(audio.size, splitCenter + PAUSE_OVERLAP_SAMPLES / 2)
                chunks.add(audio.copyOfRange(start, chunkEnd))
                start = max(start + 1, splitCenter - PAUSE_OVERLAP_SAMPLES / 2)
            } else {
                chunks.add(audio.copyOfRange(start, start + maxChunkSamples))
                start += stepFallback
            }
        }
        return chunks
    }

    /**
     * Merges overlapping chunk transcripts while preserving paragraph breaks and avoiding
     * hyphen mangling (e.g. "2 - 3").
     */
    fun mergeSegments(segments: List<String>): String {
        if (segments.isEmpty()) return ""
        val nonBlank = segments.map { it.trim() }.filter { it.isNotEmpty() }
        if (nonBlank.isEmpty()) return ""
        if (nonBlank.size == 1) {
            return cleanSpacing(nonBlank[0])
        }

        val merged = ArrayList<String>()
        for (segment in nonBlank) {
            val nextTokens = tokenizePreservingParagraphs(segment)
            val prevWords = merged.filter { it != PARAGRAPH_SENTINEL }
            val nextWordPositions = ArrayList<Int>()
            for (i in nextTokens.indices) {
                if (nextTokens[i] != PARAGRAPH_SENTINEL) {
                    nextWordPositions.add(i)
                }
            }

            val maxOverlap = min(32, min(prevWords.size, nextWordPositions.size))
            var overlap = 0
            var overlapNextTokenStart = 0
            for (count in maxOverlap downTo 2) {
                val latestWordStart = min(16, nextWordPositions.size - count)
                for (wordStart in 0..latestWordStart) {
                    val matches = (0 until count).all { offset ->
                        val prevWord = normalizeOverlapWord(prevWords[prevWords.size - count + offset])
                        val nextWord = normalizeOverlapWord(nextTokens[nextWordPositions[wordStart + offset]])
                        prevWord.isNotEmpty() && prevWord == nextWord
                    }
                    if (matches) {
                        overlap = count
                        overlapNextTokenStart = nextWordPositions[wordStart + count - 1] + 1
                        break
                    }
                }
                if (overlap > 0) break
            }

            if (overlap > 0) {
                for (i in overlapNextTokenStart until nextTokens.size) {
                    merged.add(nextTokens[i])
                }
            } else {
                merged.addAll(nextTokens)
            }
        }

        val joined = merged.joinToString(" ") { token ->
            if (token == PARAGRAPH_SENTINEL) "\n\n" else token
        }
        return cleanSpacing(joined)
    }

    private fun tokenizePreservingParagraphs(text: String): List<String> {
        val tokens = ArrayList<String>()
        val normalized = text.replace(Regex("\\r\\n?"), "\n")
        val paragraphs = normalized.split(Regex("\\n{2,}"))
        for (pIndex in paragraphs.indices) {
            val words = paragraphs[pIndex].trim().split(Regex("\\s+")).filter { it.isNotEmpty() }
            tokens.addAll(words)
            if (pIndex < paragraphs.lastIndex && words.isNotEmpty()) {
                tokens.add(PARAGRAPH_SENTINEL)
            }
        }
        return tokens
    }

    private fun normalizeOverlapWord(word: String): String =
        word.lowercase().filter { it.isLetterOrDigit() }

    internal fun cleanSpacing(raw: String): String = raw
        .replace(Regex("[ \\t]+\\n"), "\n")
        .replace(Regex("\\n[ \\t]+"), "\n")
        .replace(Regex("\\n{3,}"), "\n\n")
        .replace(Regex("[ \\t]{2,}"), " ")
        .replace(Regex("[ \\t]+([.,:;?!])"), "$1")
        .trim()
}

/**
 * Context-safe clinical Inverse Text Normalization (ITN) for on-device MedASR output.
 * Pure Kotlin with zero Android dependencies so it runs identically in JVM unit tests.
 */
object MedAsrClinicalItn {
    private val ONES = mapOf(
        "zero" to 0, "one" to 1, "two" to 2, "three" to 3, "four" to 4,
        "five" to 5, "six" to 6, "seven" to 7, "eight" to 8, "nine" to 9,
        "ten" to 10, "eleven" to 11, "twelve" to 12, "thirteen" to 13, "fourteen" to 14,
        "fifteen" to 15, "sixteen" to 16, "seventeen" to 17, "eighteen" to 18, "nineteen" to 19,
    )
    private val TENS = mapOf(
        "twenty" to 20, "thirty" to 30, "forty" to 40, "fifty" to 50,
        "sixty" to 60, "seventy" to 70, "eighty" to 80, "ninety" to 90,
    )
    private val AMPM_PAT = "(a\\.\\s*m\\.?|p\\.\\s*m\\.?|am|pm)"
    private val HOUR_WORDS = ONES.filterValues { it in 1..12 }.keys.joinToString("|")
    private val DIGIT_WORDS = ONES.filterValues { it in 1..9 }.keys.joinToString("|")
    private val WORD_OR_DIGIT = "(?:\\d+|${ONES.keys.joinToString("|")})"
    private val TENS_WORDS = TENS.keys.joinToString("|")

    private val COMPOUND_NUM_RE = Regex("\\b($TENS_WORDS)[-\\s]+($DIGIT_WORDS)\\b", RegexOption.IGNORE_CASE)
    private val HUNDRED_PLUS_RE = Regex("\\b($DIGIT_WORDS)\\s+hundred(?:\\s+and)?\\s+([1-9][0-9]?)\\b", RegexOption.IGNORE_CASE)
    private val HUNDRED_RE = Regex("\\b($DIGIT_WORDS)\\s+hundred\\b", RegexOption.IGNORE_CASE)
    private val DECIMAL_WORDS_RE = Regex("\\b($WORD_OR_DIGIT)\\s+point\\s+($WORD_OR_DIGIT)\\b", RegexOption.IGNORE_CASE)
    private val LEADING_POINT_RE = Regex("(?<!\\w)point\\s+($WORD_OR_DIGIT)\\b", RegexOption.IGNORE_CASE)

    private val OH_MINUTE_TIME_RE = Regex(
        "\\b(1[0-2]|0?[1-9]|$HOUR_WORDS)\\s+(?:oh|o)\\s+([1-9]|$DIGIT_WORDS)\\s*$AMPM_PAT(?=\\s|$|[,!?;:.])",
        RegexOption.IGNORE_CASE,
    )
    private val SPLIT_TIME_RE = Regex(
        "\\b(1[0-2]|0?[1-9])\\s+(20|30|40|50)\\s+([1-9])\\s*$AMPM_PAT(?=\\s|$|[,!?;:.])",
        RegexOption.IGNORE_CASE,
    )
    private val SPOKEN_HOUR_MINS_RE = Regex(
        "\\b($HOUR_WORDS)\\s+([0-5][0-9])\\s*$AMPM_PAT(?=\\s|$|[,!?;:.])",
        RegexOption.IGNORE_CASE,
    )
    private val TIME_WITH_MINS_RE = Regex(
        "(?<!:)\\b(1[0-2]|0?[1-9])(?:[:.\\-\\s])([0-5][0-9])\\s*$AMPM_PAT(?=\\s|$|[,!?;:.])",
        RegexOption.IGNORE_CASE,
    )
    private val COMPACT_TIME_RE = Regex(
        "(?<!:)\\b(1[0-2]|[1-9])([0-5][0-9])\\s*$AMPM_PAT(?=\\s|$|[,!?;:.])",
        RegexOption.IGNORE_CASE,
    )
    private val HOUR_ONLY_TIME_RE = Regex(
        "(?<!:)\\b(1[0-2]|0?[1-9]|$HOUR_WORDS)\\s*$AMPM_PAT(?=\\s|$|[,!?;:.])",
        RegexOption.IGNORE_CASE,
    )
    private val OCLOCK_RE = Regex(
        "\\b(1[0-2]|0?[1-9]|$HOUR_WORDS)\\s+o['’]?clock(?:\\s+(in\\s+the\\s+(?:morning|afternoon|evening)|at\\s+night))?\\b",
        RegexOption.IGNORE_CASE,
    )
    private val DAYPART_TIME_RE = Regex(
        "\\b(1[0-2]|0?[1-9]|$HOUR_WORDS)(?::([0-5][0-9]))?\\s+(in\\s+the\\s+(?:morning|afternoon|evening)|at\\s+night)\\b",
        RegexOption.IGNORE_CASE,
    )

    // Spoken compound/simple medical units (longest first).
    private val UNIT_REPLACEMENTS: List<Pair<Regex, String>> = listOf(
        Regex("\\bmicrograms?\\s+(?:per\\s+|/\\s*)kilograms?\\s+(?:per\\s+|/\\s*)minute\\b", RegexOption.IGNORE_CASE) to "mcg/kg/min",
        Regex("\\bmilligrams?\\s+(?:per\\s+|/\\s*)kilograms?\\b", RegexOption.IGNORE_CASE) to "mg/kg",
        Regex("\\bmicrograms?\\s+(?:per\\s+|/\\s*)kilograms?\\b", RegexOption.IGNORE_CASE) to "mcg/kg",
        Regex("\\bmillilit(?:er|re)s?\\s+(?:per\\s+|/\\s*)kilograms?\\b", RegexOption.IGNORE_CASE) to "mL/kg",
        Regex("\\bmicrograms?\\s+(?:per\\s+|/\\s*)minute\\b", RegexOption.IGNORE_CASE) to "mcg/min",
        Regex("\\bmilligrams?\\s+(?:per\\s+|/\\s*)hour\\b", RegexOption.IGNORE_CASE) to "mg/hr",
        Regex("\\bmillilit(?:er|re)s?\\s+(?:per\\s+|/\\s*)hour\\b", RegexOption.IGNORE_CASE) to "mL/hr",
        Regex("\\blit(?:er|re)s?\\s+(?:per\\s+|/\\s*)minute\\b", RegexOption.IGNORE_CASE) to "L/min",
        Regex("\\b(?:milligrams?|mgs?)\\b", RegexOption.IGNORE_CASE) to "mg",
        Regex("\\b(?:micrograms?|mcgs?)\\b", RegexOption.IGNORE_CASE) to "mcg",
        Regex("\\b(?:millilit(?:er|re)s?|mils?)\\b", RegexOption.IGNORE_CASE) to "mL",
        Regex("\\b(\\d+(?:\\.\\d+)?)\\s+joules?\\b", RegexOption.IGNORE_CASE) to "$1 J",
    )

    private val UNIT_NUMBER_WORD_RE = Regex(
        "\\b(${ONES.keys.joinToString("|")})\\s+(mg/kg|mcg/kg/min|mcg/kg|mcg/min|mg/hr|mL/hr|mL/kg|mg|mcg|mL|L/min|LPM|units?|joules?|gauge)\\b",
        RegexOption.IGNORE_CASE,
    )
    private val BP_NUM_WORD = "(?:\\d{2,3}|one\\s+(?:\\d{2}|${ONES.keys.joinToString("|")}|$TENS_WORDS)|$TENS_WORDS|${ONES.keys.joinToString("|")})"
    private val SPOKEN_BP_RE = Regex(
        "\\b(B/?P|blood\\s+pressure)\\s+(?:is\\s+|of\\s+)?($BP_NUM_WORD)\\s+over\\s+($BP_NUM_WORD)\\b",
        RegexOption.IGNORE_CASE,
    )

    private fun parseBpValue(raw: String): String {
        val tokens = raw.lowercase().trim().split(Regex("\\s+"))
        if (tokens.size == 1) {
            val tok = tokens[0]
            if (tok.all { it.isDigit() }) return tok
            TENS[tok]?.let { return it.toString() }
            ONES[tok]?.let { return it.toString() }
            return raw
        }
        if (tokens.size == 2 && tokens[0] == "one") {
            val second = tokens[1]
            if (second.all { it.isDigit() }) {
                return if (second.length == 2) "1$second" else (100 + second.toInt()).toString()
            }
            TENS[second]?.let { return (100 + it).toString() }
            ONES[second]?.let { return (100 + it).toString() }
        }
        return raw
    }
    private val SPOKEN_SPO2_RE = Regex(
        "\\b(SpO2|oxygen\\s+saturation|O2\\s+sats?|sats?)\\s+(?:is\\s+|of\\s+)?(\\d{2,3})(?!\\s*%)\\b",
        RegexOption.IGNORE_CASE,
    )
    private val SPOKEN_AGE_RE = Regex("\\b(\\d{1,3})\\s+years?\\s+old\\b", RegexOption.IGNORE_CASE)
    private val PHONETIC_BRAND_REPLACEMENTS: List<Pair<Regex, String>> = listOf(
        Regex("\\bcall\\s+pole\\b|\\bcal\\s+pol\\b", RegexOption.IGNORE_CASE) to "Calpol",
        Regex("\\bpara\\s+(?:set|sit)\\s+a\\s+mall\\b", RegexOption.IGNORE_CASE) to "paracetamol",
        Regex("\\beco\\s+sprin\\b|\\becho\\s+sprin\\b|\\bechosprin\\b|\\bekosprin\\b", RegexOption.IGNORE_CASE) to "Ecosprin",
        Regex("\\bcombi\\s+flam\\b|\\bcomby\\s+flam\\b", RegexOption.IGNORE_CASE) to "Combiflam",
        Regex("\\bduo\\s+lin\\b", RegexOption.IGNORE_CASE) to "Duolin",
        Regex("\\bpan\\s+d\\b|\\bpand\\b", RegexOption.IGNORE_CASE) to "Pan-D",
        Regex("\\bderi\\s+phyllin\\b|\\bderiphylin\\b|\\bderiphylline\\b", RegexOption.IGNORE_CASE) to "Deriphyllin",
        Regex("\\bon\\s+dan\\s+sa\\s+tron\\b", RegexOption.IGNORE_CASE) to "ondansetron",
        Regex("\\bsal\\s+but\\s+a\\s+mol\\b", RegexOption.IGNORE_CASE) to "salbutamol",
        Regex("\\bnitro\\s+stat\\b", RegexOption.IGNORE_CASE) to "Nitrostat",
        Regex("\\bdolo[-]?650\\b", RegexOption.IGNORE_CASE) to "Dolo 650",
        Regex("\\bcalpol[-]?650\\b", RegexOption.IGNORE_CASE) to "Calpol 650",
        Regex("\\bcalpol[-]?500\\b", RegexOption.IGNORE_CASE) to "Calpol 500",
        Regex("\\baugmentin[-]?625\\b", RegexOption.IGNORE_CASE) to "Augmentin 625",
    )
    private val BRAND_SPOKEN_STRENGTH_RE = Regex(
        "\\b(calpol|dolo|crocin|tylenol|panadol|ecosprin|disprin|augmentin|brufen|advil|motrin|voveran|sorbitrate|clopitab|plavix|pan|pantocid|lasix|zofran|emeset|metformin|glycomet)\\s+" +
            "(one|two|three|four|five|six|seven|eight|nine)\\s+" +
            "(2[0-9]|3[0-9]|4[0-9]|5[0-9]|6[0-9]|7[0-9]|8[0-9]|9[0-9]|ten|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)\\b",
        RegexOption.IGNORE_CASE,
    )
    private val SPOKEN_ABBREV_REPLACEMENTS: List<Pair<Regex, String>> = listOf(
        Regex("\\bS\\s+P\\s+O\\s+2\\b|\\bsp\\s*02\\b", RegexOption.IGNORE_CASE) to "SpO2",
        Regex("\\bSpO\\s*2(\\d{2,3})\\s*%", RegexOption.IGNORE_CASE) to "SpO2 $1%",
        Regex("\\bE\\s+C\\s+G\\b", RegexOption.IGNORE_CASE) to "ECG",
        Regex("\\bE\\s+K\\s+G\\b", RegexOption.IGNORE_CASE) to "EKG",
        Regex("\\bB\\s+V\\s+M\\b", RegexOption.IGNORE_CASE) to "BVM",
        Regex("\\bC\\s+P\\s+R\\b", RegexOption.IGNORE_CASE) to "CPR",
        Regex("\\bG\\s+C\\s+S\\b", RegexOption.IGNORE_CASE) to "GCS",
        Regex("\\bA\\s+E\\s+D\\b", RegexOption.IGNORE_CASE) to "AED",
        Regex("\\bN\\s+K\\s+D\\s+A\\b", RegexOption.IGNORE_CASE) to "NKDA",
        Regex("\\bD\\s+N\\s+R\\b", RegexOption.IGNORE_CASE) to "DNR",
        Regex("\\bT\\s+X\\s+A\\b", RegexOption.IGNORE_CASE) to "TXA",
        Regex("\\bR\\s+O\\s+S\\s+C\\b", RegexOption.IGNORE_CASE) to "ROSC",
        Regex("\\bB\\s+P\\b(?=\\s+(?:is|of|\\d))", RegexOption.IGNORE_CASE) to "BP",
        Regex("\\bH\\s+R\\b(?=\\s+(?:is|of|\\d))", RegexOption.IGNORE_CASE) to "HR",
        Regex("\\bR\\s+R\\b(?=\\s+(?:is|of|\\d))", RegexOption.IGNORE_CASE) to "RR",
        Regex("\\b(left|right|bilateral)\\s+A\\s+C\\b", RegexOption.IGNORE_CASE) to "$1 AC",
        Regex("\\b(\\d{2})\\s+gauge\\b", RegexOption.IGNORE_CASE) to "$1G",
        Regex("\\b12\\s+lead\\b", RegexOption.IGNORE_CASE) to "12-lead",
        Regex("(?<=\\b(?:mg|mcg|mL|L|units?|g)\\s)i\\s+v\\b", RegexOption.IGNORE_CASE) to "IV",
        Regex("(?<=\\b(?:mg|mcg|mL|L|units?|g)\\s)i\\s+m\\b", RegexOption.IGNORE_CASE) to "IM",
        Regex("(?<=\\b(?:mg|mcg|mL|L|units?|g)\\s)i\\s+o\\b", RegexOption.IGNORE_CASE) to "IO",
        Regex("(?<=\\b(?:mg|mcg|mL|L|units?|g)\\s)p\\s+o\\b", RegexOption.IGNORE_CASE) to "PO",
        Regex("(?<=\\b(?:mg|mcg|mL|L|units?|g)\\s)s\\s+l\\b", RegexOption.IGNORE_CASE) to "SL",
        Regex("\\bi\\s+v\\s+(access|line|push|fluid|fluids|bolus|drip|infusion)\\b", RegexOption.IGNORE_CASE) to "IV $1",
    )

    // Unambiguous non-LASA spelling normalization applied automatically after decoding.
    private val SAFE_UNAMBIGUOUS_TYPOS: Map<String, String> = mapOf(
        "paracetomal" to "paracetamol",
        "paracetomol" to "paracetamol",
        "paracetamole" to "paracetamol",
        "parasetamol" to "paracetamol",
        "parasetamole" to "paracetamol",
        "acetaminofen" to "acetaminophen",
        "ibuprofin" to "ibuprofen",
        "ibuproffen" to "ibuprofen",
        "ondansatron" to "ondansetron",
        "ondansetran" to "ondansetron",
        "ondansetrom" to "ondansetron",
        "ondensetron" to "ondansetron",
        "ondansetrin" to "ondansetron",
        "ketamin" to "ketamine",
        "ketaminne" to "ketamine",
        "ketameen" to "ketamine",
        "midazolm" to "midazolam",
        "midazolan" to "midazolam",
        "midazolum" to "midazolam",
        "amiodaron" to "amiodarone",
        "amioderone" to "amiodarone",
        "amiodorone" to "amiodarone",
        "furosemid" to "furosemide",
        "frusemide" to "furosemide",
        "furosimide" to "furosemide",
        "salbutmol" to "salbutamol",
        "salbutamal" to "salbutamol",
        "albutrol" to "albuterol",
        "albuteral" to "albuterol",
        "nitroglycerine" to "nitroglycerin",
        "nitroglyserin" to "nitroglycerin",
        "tranexemic" to "tranexamic",
        "tranexmic" to "tranexamic",
        "echosprin" to "Ecosprin",
        "ekosprin" to "Ecosprin",
        "calpal" to "Calpol",
        "crosin" to "Crocin",
        "brufin" to "Brufen",
        "voveron" to "Voveran",
        "disprine" to "Disprin",
        "sorbitrat" to "Sorbitrate",
        "astalin" to "Asthalin",
        "emiset" to "Emeset",
        "benadril" to "Benadryl",
        "tylenal" to "Tylenol",
        "augmentine" to "Augmentin",
        "ogmentin" to "Augmentin",
        "deriphylin" to "Deriphyllin",
        "deriphylline" to "Deriphyllin",
        "glycomit" to "Glycomet",
        "sp02" to "SpO2",
        "intraveneous" to "intravenous",
        "intravenus" to "intravenous",
        "intramusclar" to "intramuscular",
        "intraoseous" to "intraosseous",
        "defibrilation" to "defibrillation",
        "intubaton" to "intubation",
        "anaphalaxis" to "anaphylaxis",
        "tourniket" to "tourniquet",
        "torniquet" to "tourniquet",
        "dyspnoea" to "dyspnea",
    )

    private fun toInt(token: String): Int {
        val low = token.lowercase()
        return ONES[low] ?: low.toInt()
    }

    private fun normAmPm(raw: String): String =
        if (raw.lowercase().startsWith("a")) "AM" else "PM"

    private fun daypartToAmPm(phrase: String): String =
        if (phrase.lowercase().contains("morning")) "AM" else "PM"

    fun normalize(
        text: String,
        lexicon: LoadedMedLexicon? = null,
        customTerms: Collection<String> = emptyList(),
    ): String {
        if (text.isBlank()) return text.trim()
        // Preserve paragraph breaks verbatim.
        val paragraphs = text.replace(Regex("\\r\\n?"), "\n").split(Regex("\\n{2,}"))
        return paragraphs.joinToString("\n\n") { normalizeParagraph(it, lexicon, customTerms) }.trim()
    }

    private fun normalizeParagraph(
        input: String,
        lexicon: LoadedMedLexicon?,
        customTerms: Collection<String>,
    ): String {
        var out = input.trim()
        if (out.isEmpty()) return ""

        // 1. Spoken numbers (21-99, hundreds, decimals).
        out = COMPOUND_NUM_RE.replace(out) { m ->
            val tens = TENS[m.groupValues[1].lowercase()] ?: 0
            val ones = ONES[m.groupValues[2].lowercase()] ?: 0
            (tens + ones).toString()
        }
        out = HUNDRED_PLUS_RE.replace(out) { m ->
            val hundreds = ONES[m.groupValues[1].lowercase()] ?: 0
            (hundreds * 100 + m.groupValues[2].toInt()).toString()
        }
        out = HUNDRED_RE.replace(out) { m ->
            val hundreds = ONES[m.groupValues[1].lowercase()] ?: 0
            (hundreds * 100).toString()
        }
        out = DECIMAL_WORDS_RE.replace(out) { m ->
            "${toInt(m.groupValues[1])}.${toInt(m.groupValues[2])}"
        }
        out = LEADING_POINT_RE.replace(out) { m ->
            "0.${toInt(m.groupValues[1])}"
        }

        // 2. Spoken times.
        out = OH_MINUTE_TIME_RE.replace(out) { m ->
            "${toInt(m.groupValues[1])}:0${toInt(m.groupValues[2])} ${normAmPm(m.groupValues[3])}"
        }
        out = SPLIT_TIME_RE.replace(out) { m ->
            "${m.groupValues[1].toInt()}:${(m.groupValues[2].toInt() + m.groupValues[3].toInt()).toString().padStart(2, '0')} ${normAmPm(m.groupValues[4])}"
        }
        out = SPOKEN_HOUR_MINS_RE.replace(out) { m ->
            "${toInt(m.groupValues[1])}:${m.groupValues[2]} ${normAmPm(m.groupValues[3])}"
        }
        out = TIME_WITH_MINS_RE.replace(out) { m ->
            "${m.groupValues[1].toInt()}:${m.groupValues[2]} ${normAmPm(m.groupValues[3])}"
        }
        out = COMPACT_TIME_RE.replace(out) { m ->
            "${m.groupValues[1].toInt()}:${m.groupValues[2]} ${normAmPm(m.groupValues[3])}"
        }
        out = HOUR_ONLY_TIME_RE.replace(out) { m ->
            "${toInt(m.groupValues[1])}:00 ${normAmPm(m.groupValues[2])}"
        }
        out = OCLOCK_RE.replace(out) { m ->
            val hr = toInt(m.groupValues[1])
            val part = m.groupValues[2]
            if (part.isNotEmpty()) "$hr:00 ${daypartToAmPm(part)}" else "$hr:00"
        }
        out = DAYPART_TIME_RE.replace(out) { m ->
            val hr = toInt(m.groupValues[1])
            val mins = m.groupValues[2].ifEmpty { "00" }
            "$hr:$mins ${daypartToAmPm(m.groupValues[3])}"
        }

        // 2b. Spoken commercial brands & brand-paired tablet strengths (e.g. "Calpol six fifty").
        for ((pattern, replacement) in PHONETIC_BRAND_REPLACEMENTS) {
            out = pattern.replace(out, replacement)
        }
        // Apply any additional multi-word phonetic phrases dynamically loaded from med_lexicon.json.
        if (lexicon != null && lexicon.phoneticPhrases.isNotEmpty()) {
            for ((phrase, display) in lexicon.phoneticPhrases) {
                if (MedAsrLexicon.isLasaTerm(display)) continue
                val regex = Regex("\\b${Regex.escape(phrase).replace(" ", "\\s+")}\\b", RegexOption.IGNORE_CASE)
                out = regex.replace(out, display)
            }
        }
        // Apply unambiguous, non-LASA single-word typo normalization (built-in + lexicon).
        val typoMap = if (lexicon == null || lexicon.knownTypos.isEmpty()) {
            SAFE_UNAMBIGUOUS_TYPOS
        } else {
            LinkedHashMap<String, String>(SAFE_UNAMBIGUOUS_TYPOS).apply {
                for ((typo, display) in lexicon.knownTypos) {
                    if (!MedAsrLexicon.isLasaTerm(display)) {
                        putIfAbsent(typo, display)
                    }
                }
            }
        }
        out = Regex("\\b[A-Za-z][A-Za-z0-9]{3,}\\b").replace(out) { m ->
            val raw = m.value
            val low = raw.lowercase()
            val target = typoMap[low] ?: return@replace raw
            if (MedAsrLexicon.isLasaTerm(target)) return@replace raw
            if (raw[0].isUpperCase() && target[0].isLowerCase()) {
                target.replaceFirstChar { it.uppercaseChar() }
            } else {
                target
            }
        }
        // Restore casing for user-added custom terms.
        if (customTerms.isNotEmpty()) {
            for (term in customTerms) {
                val cleaned = term.trim()
                if (cleaned.length < 3 || MedAsrLexicon.isLasaTerm(cleaned)) continue
                val regex = Regex("\\b${Regex.escape(cleaned)}\\b", RegexOption.IGNORE_CASE)
                out = regex.replace(out, cleaned)
            }
        }
        out = BRAND_SPOKEN_STRENGTH_RE.replace(out) { m ->
            val brand = m.groupValues[1]
            val hundreds = (ONES[m.groupValues[2].lowercase()] ?: 0) * 100
            val tailLow = m.groupValues[3].lowercase()
            val tailVal = tailLow.toIntOrNull() ?: TENS[tailLow] ?: ONES[tailLow] ?: 0
            "$brand ${hundreds + tailVal}"
        }

        // 3. Medical units & numbers before units (before spaced-route abbrevs like "mg i v").
        for ((pattern, replacement) in UNIT_REPLACEMENTS) {
            out = pattern.replace(out, replacement)
        }
        out = UNIT_NUMBER_WORD_RE.replace(out) { m ->
            val num = toInt(m.groupValues[1])
            val unit = m.groupValues[2]
            when {
                unit.equals("joules", true) || unit.equals("joule", true) -> "$num J"
                unit.equals("gauge", true) -> "${num}G"
                else -> "$num $unit"
            }
        }

        // 4. Spoken abbreviations (spaced letters & routes in clinical context).
        for ((pattern, replacement) in SPOKEN_ABBREV_REPLACEMENTS) {
            out = pattern.replace(out, replacement)
        }
        out = SPOKEN_BP_RE.replace(out) { m ->
            "${m.groupValues[1]} ${parseBpValue(m.groupValues[2])}/${parseBpValue(m.groupValues[3])}"
        }
        out = SPOKEN_SPO2_RE.replace(out) { m ->
            "${m.groupValues[1]} ${m.groupValues[2]}%"
        }
        out = SPOKEN_AGE_RE.replace(out) { m ->
            "${m.groupValues[1]}-year-old"
        }

        return MedAsrAudioPreprocessor.cleanSpacing(out)
    }
}

data class MedAsrAlternative(
    val text: String,
    val score: Double,
    val scoreGap: Double,
)

data class MedAsrUncertainSpan(
    val word: String,
    val start: Int,
    val end: Int,
    val alternatives: List<String>,
    val confidence: Double,
)

data class MedAsrDecodeResult(
    val text: String,
    val nBest: List<MedAsrAlternative>,
    val uncertainWords: List<MedAsrUncertainSpan>,
    val dspMetrics: DspDenoiseResult? = null,
    val vadMetrics: VadMetrics? = null,
    val engineUsed: String = "medasr_int8",
)

/**
 * Lightweight CTC prefix beam search decoder with a context-aware EMS hotword trie,
 * dynamic `med_lexicon.json` + custom user terms loading, early-prefix & 1-edit phonetic
 * boosting, context-independent abbreviation bonuses, LASA-safe N-best medical rescoring,
 * case-insensitive beam merging, and word-uncertainty extraction for clinical review.
 */
class MedAsrCtcBeamDecoder(
    private val vocabulary: List<String>,
    hotwords: Collection<String> = DEFAULT_EMS_HOTWORDS,
    private val lexicon: LoadedMedLexicon? = null,
    private val customTerms: Collection<String> = emptyList(),
    private val beamWidth: Int = 28,
    private val topK: Int = 20,
    private val maxWordBonus: Double = 1.55,
) {
    private class TrieNode {
        val children = HashMap<Char, TrieNode>()
        var isEnd = false
    }

    // Keyed by lowercase emitted prefix + exact lastTokenId so CTC repeats stay exact
    // while duplicate casing paths share beam capacity.
    private data class BeamKey(val foldedText: String, val lastTokenId: Int)

    private data class HotwordState(
        val completedBonus: Double,
        val node: TrieNode?,
        val wordBuf: String,
        val prevWord: String,
        val inClinicalContext: Boolean,
        val inBraceTag: Boolean,
        val fuzzyUsed: Boolean = false,
    ) {
        fun partialBonus(maxWordBonus: Double): Double {
            val wordLen = wordBuf.length
            if (wordLen < 2 || node == null) return 0.0
            val ctxBoost = if (inClinicalContext) CONTEXT_EXTRA_BONUS else 0.0
            val fuzzyScale = if (fuzzyUsed) FUZZY_MATCH_SCALE else 1.0
            return if (node.isEnd && wordLen >= 4) {
                min(maxWordBonus, (0.80 + 0.05 * max(0, wordLen - 4) + ctxBoost) * fuzzyScale)
            } else {
                val base = when (wordLen) {
                    2 -> 0.10
                    3 -> 0.22
                    else -> min(0.55, 0.22 + (wordLen - 3) * 0.11)
                }
                base * fuzzyScale
            }
        }

        fun totalBonus(maxWordBonus: Double): Double =
            completedBonus + partialBonus(maxWordBonus)
    }

    private class BeamEntry(
        var pBlank: Double,
        var pNonBlank: Double,
        var displayText: String,
        var bestDisplayScore: Double,
        val hotwordState: HotwordState,
    )

    private data class ScoredPrefix(
        val key: BeamKey,
        val entry: BeamEntry,
        val score: Double,
    )

    private val trieRoot = TrieNode()
    private val shortAbbrevs = HashSet<String>()
    private val unconditionalAbbrevs = HashSet<String>()
    private val clinicalBigrams = HashSet<String>()
    private val knownMedicalWords = HashSet<String>()
    private val fragmentedPhrases = HashSet<String>()
    private val normalizedCustomTerms = LinkedHashSet<String>()
    private val blankId = 0
    private val tokenCount = vocabulary.size
    private val controlTokenIds: Set<Int>

    init {
        val controls = HashSet<Int>()
        for (id in vocabulary.indices) {
            val tok = vocabulary[id]
            if (tok == "<s>" || tok == "</s>" || tok == "<epsilon>") {
                controls.add(id)
            }
        }
        controlTokenIds = controls

        val combinedHotwords = LinkedHashSet<String>()
        combinedHotwords.addAll(hotwords)
        if (lexicon != null) {
            combinedHotwords.addAll(lexicon.allHotwords)
            for (phrase in lexicon.phoneticPhrases.keys) {
                fragmentedPhrases.add(phrase.lowercase())
            }
        }
        for (custom in customTerms) {
            val cleaned = custom.trim().lowercase()
            if (cleaned.length >= 2) {
                normalizedCustomTerms.add(cleaned)
                combinedHotwords.add(cleaned)
            }
        }

        for (rawWord in combinedHotwords) {
            val cleaned = rawWord.trim().lowercase()
            if (cleaned.isEmpty()) continue
            if (cleaned.contains(' ') || cleaned.contains('-')) {
                val parts = cleaned.split(Regex("[\\s-]+")).filter { it.isNotEmpty() }
                for (i in 0 until parts.size - 1) {
                    clinicalBigrams.add("${parts[i]} ${parts[i + 1]}")
                }
                for (part in parts) {
                    if (part.length >= 4 && part.all { it.isLetter() }) {
                        insertWord(part)
                        knownMedicalWords.add(part)
                    }
                }
                continue
            }
            if (cleaned.length in 2..3 && cleaned.all { it.isLetterOrDigit() }) {
                shortAbbrevs.add(cleaned)
                continue
            }
            if (cleaned.length >= 4 && cleaned.any { it.isDigit() } && cleaned.all { it.isLetterOrDigit() }) {
                shortAbbrevs.add(cleaned)
                unconditionalAbbrevs.add(cleaned)
                knownMedicalWords.add(cleaned)
                continue
            }
            if (cleaned.length < 4 || !cleaned.all { it.isLetter() }) continue
            insertWord(cleaned)
            knownMedicalWords.add(cleaned)
        }
        for (abbrev in DEFAULT_SHORT_ABBREVS) {
            shortAbbrevs.add(abbrev)
        }
        for (abbrev in UNCONDITIONAL_SHORT_ABBREVS) {
            shortAbbrevs.add(abbrev)
            unconditionalAbbrevs.add(abbrev)
        }
        for (phrase in DEFAULT_CLINICAL_PHRASES) {
            clinicalBigrams.add(phrase)
        }
        // Always track well-known fragmented ASR spellings so N-best rescoring penalizes them.
        fragmentedPhrases.addAll(
            listOf(
                "para set a mall", "para sit a mall", "call pole", "cal pol",
                "eco sprin", "echo sprin", "combi flam", "comby flam",
                "duo lin", "deri phyllin", "on dan sa tron", "sal but a mol",
            ),
        )
    }

    private fun insertWord(word: String) {
        var node = trieRoot
        for (ch in word) {
            node = node.children.getOrPut(ch) { TrieNode() }
        }
        node.isEnd = true
    }

    /**
     * Convenience wrapper returning the best formatted + ITN transcript string.
     */
    fun decode(logits: FloatArray, timeSteps: Int): String =
        decodeDetailed(logits, timeSteps).text

    /**
     * Decodes a flat row-major logits matrix of shape [timeSteps, vocabularySize]
     * and returns the top transcript, N-best alternatives, and word-level uncertainties.
     */
    fun decodeDetailed(logits: FloatArray, timeSteps: Int, nBestCount: Int = 5): MedAsrDecodeResult {
        if (timeSteps <= 0 || tokenCount <= 0) {
            return MedAsrDecodeResult("", emptyList(), emptyList())
        }
        val logProbs = DoubleArray(tokenCount)
        val topIndices = IntArray(min(topK, tokenCount))
        val topValues = DoubleArray(topIndices.size)
        val emptyHotwordState = HotwordState(0.0, trieRoot, "", "", false, false)

        var beam = HashMap<BeamKey, BeamEntry>()
        beam[BeamKey("", -1)] = BeamEntry(
            pBlank = 0.0,
            pNonBlank = NEG_INF,
            displayText = "",
            bestDisplayScore = 0.0,
            hotwordState = emptyHotwordState,
        )

        for (t in 0 until timeSteps) {
            val offset = t * tokenCount
            var maxLogit = Float.NEGATIVE_INFINITY
            for (v in 0 until tokenCount) {
                val value = logits[offset + v]
                if (value > maxLogit) maxLogit = value
            }
            var sumExp = 0.0
            for (v in 0 until tokenCount) {
                val e = exp((logits[offset + v] - maxLogit).toDouble())
                logProbs[v] = e
                sumExp += e
            }
            val logZ = ln(sumExp)
            for (v in 0 until tokenCount) {
                logProbs[v] = (logits[offset + v] - maxLogit).toDouble() - logZ
            }

            // Fast path: skip near-certain blank frames without expanding the beam.
            // Slightly tighter than -0.005 to preserve brief unvoiced drug consonants.
            val blankLogProb = logProbs[blankId]
            if (blankLogProb > -0.002) {
                for (entry in beam.values) {
                    val total = logSumExp(entry.pBlank, entry.pNonBlank)
                    entry.pBlank = total + blankLogProb
                    entry.pNonBlank = NEG_INF
                }
                continue
            }

            var selected = 0
            for (v in 0 until tokenCount) {
                if (v == blankId || v in controlTokenIds) continue
                val lp = logProbs[v]
                if (selected < topIndices.size) {
                    var insertAt = selected
                    while (insertAt > 0 && lp > topValues[insertAt - 1]) {
                        topValues[insertAt] = topValues[insertAt - 1]
                        topIndices[insertAt] = topIndices[insertAt - 1]
                        insertAt--
                    }
                    topValues[insertAt] = lp
                    topIndices[insertAt] = v
                    selected++
                } else if (lp > topValues[selected - 1]) {
                    var insertAt = selected - 1
                    while (insertAt > 0 && lp > topValues[insertAt - 1]) {
                        topValues[insertAt] = topValues[insertAt - 1]
                        topIndices[insertAt] = topIndices[insertAt - 1]
                        insertAt--
                    }
                    topValues[insertAt] = lp
                    topIndices[insertAt] = v
                }
            }

            val nextBeam = HashMap<BeamKey, BeamEntry>(beam.size * 4)
            fun getNext(
                key: BeamKey,
                parentState: HotwordState,
                appendedToken: String?,
                candidateDisplay: String,
                candidateScore: Double,
            ): BeamEntry {
                val existing = nextBeam[key]
                if (existing != null) {
                    if (candidateScore > existing.bestDisplayScore) {
                        existing.displayText = candidateDisplay
                        existing.bestDisplayScore = candidateScore
                    }
                    return existing
                }
                val nextState = if (appendedToken == null) {
                    parentState
                } else {
                    advanceHotwordState(parentState, appendedToken)
                }
                return BeamEntry(NEG_INF, NEG_INF, candidateDisplay, candidateScore, nextState)
                    .also { nextBeam[key] = it }
            }

            for ((key, entry) in beam) {
                val totalPrev = logSumExp(entry.pBlank, entry.pNonBlank)
                val stayBlank = getNext(
                    key = key,
                    parentState = entry.hotwordState,
                    appendedToken = null,
                    candidateDisplay = entry.displayText,
                    candidateScore = totalPrev + blankLogProb,
                )
                stayBlank.pBlank = logSumExp(stayBlank.pBlank, totalPrev + blankLogProb)

                for (k in 0 until selected) {
                    val tokenId = topIndices[k]
                    val tokLogProb = topValues[k]
                    val tok = vocabulary[tokenId]
                    val foldedTok = tok.lowercase()
                    if (tokenId == key.lastTokenId) {
                        val collapse = getNext(
                            key = key,
                            parentState = entry.hotwordState,
                            appendedToken = null,
                            candidateDisplay = entry.displayText,
                            candidateScore = entry.pNonBlank + tokLogProb,
                        )
                        collapse.pNonBlank = logSumExp(collapse.pNonBlank, entry.pNonBlank + tokLogProb)
                        val repeatKey = BeamKey(key.foldedText + foldedTok, tokenId)
                        val repeatScore = entry.pBlank + tokLogProb
                        val repeat = getNext(
                            key = repeatKey,
                            parentState = entry.hotwordState,
                            appendedToken = tok,
                            candidateDisplay = entry.displayText + tok,
                            candidateScore = repeatScore,
                        )
                        repeat.pNonBlank = logSumExp(repeat.pNonBlank, repeatScore)
                    } else {
                        val nextKey = BeamKey(key.foldedText + foldedTok, tokenId)
                        val nextScore = totalPrev + tokLogProb
                        val next = getNext(
                            key = nextKey,
                            parentState = entry.hotwordState,
                            appendedToken = tok,
                            candidateDisplay = entry.displayText + tok,
                            candidateScore = nextScore,
                        )
                        next.pNonBlank = logSumExp(next.pNonBlank, nextScore)
                    }
                }
            }

            val ranked = ArrayList<ScoredPrefix>(nextBeam.size)
            for ((key, entry) in nextBeam) {
                val acoustic = logSumExp(entry.pBlank, entry.pNonBlank)
                val score = acoustic + entry.hotwordState.totalBonus(maxWordBonus)
                ranked.add(ScoredPrefix(key, entry, score))
            }
            ranked.sortByDescending { it.score }
            val pruned = HashMap<BeamKey, BeamEntry>(beamWidth * 2)
            val keep = min(beamWidth, ranked.size)
            for (i in 0 until keep) {
                val item = ranked[i]
                pruned[item.key] = item.entry
            }
            beam = pruned
        }

        // Merge surviving hypotheses that produced the exact same case-folded emitted text.
        val mergedByFolded = HashMap<String, Triple<Double, String, HotwordState>>()
        for ((key, entry) in beam) {
            val acoustic = logSumExp(entry.pBlank, entry.pNonBlank)
            val existing = mergedByFolded[key.foldedText]
            mergedByFolded[key.foldedText] = if (existing == null) {
                Triple(acoustic, entry.displayText, entry.hotwordState)
            } else {
                val bestDisplay = if (acoustic > existing.first) entry.displayText else existing.second
                Triple(logSumExp(existing.first, acoustic), bestDisplay, existing.third)
            }
        }

        // Rank and deduplicate after formatting + ITN, then run LASA-safe medical N-best rescoring.
        val rawRanked = mergedByFolded.values
            .map { (acoustic, display, hw) ->
                val rawFormatted = formatDecodedTokens(display)
                val formatted = MedAsrClinicalItn.normalize(rawFormatted, lexicon, customTerms)
                val totalScore = acoustic + hw.totalBonus(maxWordBonus)
                Triple(formatted, totalScore, rawFormatted)
            }
            .sortedByDescending { it.second }

        val deduped = LinkedHashMap<String, Triple<String, Double, String>>()
        for (item in rawRanked) {
            val normKey = item.first.lowercase()
            val prev = deduped[normKey]
            if (prev == null || item.second > prev.second) {
                deduped[normKey] = item
            }
        }

        val candidates = deduped.values
            .sortedByDescending { it.second }
            .take(max(5, nBestCount))
        if (candidates.isEmpty()) {
            return MedAsrDecodeResult("", emptyList(), emptyList())
        }
        val rescored = rescoreNBest(candidates).take(max(1, nBestCount))
        val bestScore = rescored[0].second
        val nBest = rescored.map { (text, score) ->
            MedAsrAlternative(text = text, score = score, scoreGap = bestScore - score)
        }
        val uncertain = extractUncertainSpans(nBest)
        return MedAsrDecodeResult(
            text = nBest[0].text,
            nBest = nBest,
            uncertainWords = uncertain,
        )
    }

    /**
     * Public helper to rescore N-best text hypotheses using domain medical lexicon,
     * clinical bigrams, abbreviations, and fragmented-spelling penalties.
     *
     * Strictly LASA-safe: never flips an acoustic leader to a look-alike/sound-alike peer.
     */
    fun rescoreCandidates(alternatives: List<Pair<String, Double>>): List<Pair<String, Double>> {
        if (alternatives.isEmpty()) return emptyList()
        val wrapped = alternatives.map { (text, score) ->
            Triple(MedAsrClinicalItn.normalize(text, lexicon, customTerms), score, text)
        }
        return rescoreNBest(wrapped)
    }

    private fun rescoreNBest(
        candidates: List<Triple<String, Double, String>>,
    ): List<Pair<String, Double>> {
        if (candidates.isEmpty()) return emptyList()
        val acousticLeader = candidates[0].first
        val scored = candidates.mapIndexed { idx, (text, baseScore, rawText) ->
            val bonus = medicalHypothesisBonus(text, rawText)
            Triple(text, baseScore + bonus, idx)
        }.sortedByDescending { it.second }

        // LASA safety guard: if the top rescored candidate differs from the acoustic leader
        // solely by swapping drugs inside the same LASA group, keep the acoustic leader first.
        val topText = scored[0].first
        if (!topText.equals(acousticLeader, ignoreCase = true) && isLasaOnlySwap(acousticLeader, topText)) {
            val leaderEntry = scored.firstOrNull { it.first.equals(acousticLeader, ignoreCase = true) }
            if (leaderEntry != null) {
                val reordered = ArrayList<Pair<String, Double>>(scored.size)
                reordered.add(leaderEntry.first to leaderEntry.second)
                for (entry in scored) {
                    if (entry !== leaderEntry) {
                        reordered.add(entry.first to entry.second)
                    }
                }
                return reordered
            }
        }
        return scored.map { it.first to it.second }
    }

    private fun medicalHypothesisBonus(formattedText: String, rawText: String): Double {
        val tokens = formattedText
            .lowercase()
            .split(Regex("[^a-z0-9]+"))
            .filter { it.isNotEmpty() }
        if (tokens.isEmpty()) return 0.0
        var bonus = 0.0
        for (i in tokens.indices) {
            val tok = tokens[i]
            if (tok in knownMedicalWords || tok in normalizedCustomTerms ||
                (lexicon != null && tok in lexicon.allExactTerms)
            ) {
                bonus += 0.55
            } else if (tok in unconditionalAbbrevs) {
                bonus += 0.30
            }
            if (i + 1 < tokens.size) {
                val bg = "$tok ${tokens[i + 1]}"
                if (bg in clinicalBigrams) {
                    bonus += 0.25
                }
            }
        }
        val rawLow = rawText.lowercase()
        for (frag in fragmentedPhrases) {
            if (rawLow.contains(frag)) {
                bonus -= 0.35
            }
        }
        return bonus
    }

    private fun isLasaOnlySwap(a: String, b: String): Boolean {
        val toksA = a.lowercase().split(Regex("[^a-z0-9]+")).filter { it.isNotEmpty() }
        val toksB = b.lowercase().split(Regex("[^a-z0-9]+")).filter { it.isNotEmpty() }
        if (toksA.size != toksB.size) return false
        var sawLasaSwap = false
        for (i in toksA.indices) {
            val ta = toksA[i]
            val tb = toksB[i]
            if (ta == tb) continue
            val peers = MedAsrLexicon.LASA_LOOKUP[ta] ?: return false
            if (tb !in peers) return false
            sawLasaSwap = true
        }
        return sawLasaSwap
    }

    private fun extractUncertainSpans(nBest: List<MedAsrAlternative>): List<MedAsrUncertainSpan> {
        if (nBest.size < 2) return emptyList()
        val primary = nBest[0]
        val primaryWords = tokenizeWithOffsets(primary.text)
        if (primaryWords.isEmpty()) return emptyList()

        val close = nBest.drop(1).filter { it.scoreGap <= UNCERTAINTY_SCORE_GAP }
        if (close.isEmpty()) return emptyList()

        // Normalize weights across primary + close alternatives for a rough posterior ratio.
        val allClose = listOf(primary) + close
        val weights = allClose.map { exp(-(it.scoreGap)) }
        val totalWeight = weights.sum().coerceAtLeast(1e-9)

        val altWordWeight = Array(primaryWords.size) { LinkedHashMap<String, Double>() }
        for (altIdx in close.indices) {
            val alt = close[altIdx]
            val altWords = tokenizeWithOffsets(alt.text).map { it.first }
            val w = weights[altIdx + 1] / totalWeight
            val matched = alignDifferingWords(primaryWords.map { it.first }, altWords)
            for ((pos, altWord) in matched) {
                val cleanAlt = altWord.trim()
                if (cleanAlt.isEmpty() || cleanAlt.equals(primaryWords[pos].first, ignoreCase = true)) {
                    continue
                }
                val key = cleanAlt.lowercase()
                val prev = altWordWeight[pos][key] ?: 0.0
                altWordWeight[pos][key] = prev + w
            }
        }

        val spans = ArrayList<MedAsrUncertainSpan>()
        for (i in primaryWords.indices) {
            val altMap = altWordWeight[i]
            if (altMap.isEmpty()) continue
            val altMass = altMap.values.sum()
            val confidence = (1.0 - altMass).coerceIn(0.05, 0.99)
            val topAlts = altMap.entries
                .sortedByDescending { it.value }
                .map { it.key }
                .take(3)
            val (word, start, end) = primaryWords[i]
            if (word.length < 2) continue
            spans.add(
                MedAsrUncertainSpan(
                    word = word,
                    start = start,
                    end = end,
                    alternatives = topAlts,
                    confidence = confidence,
                ),
            )
        }
        return spans
    }

    private fun tokenizeWithOffsets(text: String): List<Triple<String, Int, Int>> {
        val result = ArrayList<Triple<String, Int, Int>>()
        val regex = Regex("[A-Za-z0-9]+(?:[-/.][A-Za-z0-9]+)*")
        for (m in regex.findAll(text)) {
            result.add(Triple(m.value, m.range.first, m.range.last + 1))
        }
        return result
    }

    /**
     * Simple Levenshtein word alignment that maps substituted word indices in primary
     * to the competing word in a near-tie N-best alternative.
     */
    private fun alignDifferingWords(primary: List<String>, alt: List<String>): List<Pair<Int, String>> {
        val m = primary.size
        val n = alt.size
        if (m == 0 || n == 0 || m > 200 || n > 200) return emptyList()
        val dp = Array(m + 1) { IntArray(n + 1) }
        for (i in 0..m) dp[i][0] = i
        for (j in 0..n) dp[0][j] = j
        for (i in 1..m) {
            for (j in 1..n) {
                val cost = if (primary[i - 1].equals(alt[j - 1], ignoreCase = true)) 0 else 1
                dp[i][j] = min(
                    min(dp[i - 1][j] + 1, dp[i][j - 1] + 1),
                    dp[i - 1][j - 1] + cost,
                )
            }
        }
        val diffs = ArrayList<Pair<Int, String>>()
        var i = m
        var j = n
        while (i > 0 && j > 0) {
            val same = primary[i - 1].equals(alt[j - 1], ignoreCase = true)
            if (same && dp[i][j] == dp[i - 1][j - 1]) {
                i--; j--
            } else if (dp[i][j] == dp[i - 1][j - 1] + 1) {
                diffs.add((i - 1) to alt[j - 1])
                i--; j--
            } else if (dp[i][j] == dp[i - 1][j] + 1) {
                i--
            } else {
                j--
            }
        }
        return diffs
    }

    private fun advanceHotwordState(state: HotwordState, token: String): HotwordState {
        var completed = state.completedBonus
        var node = state.node
        var wordBuf = state.wordBuf
        var prevWord = state.prevWord
        var inClinicalContext = state.inClinicalContext
        var inBraceTag = state.inBraceTag
        var fuzzyUsed = state.fuzzyUsed

        fun finishWord() {
            if (wordBuf.isNotEmpty()) {
                val finished = wordBuf
                if (finished.length >= 4 && node?.isEnd == true) {
                    completed += completedWordBonus(finished.length, inClinicalContext, fuzzyUsed)
                } else if (finished in unconditionalAbbrevs) {
                    completed += SHORT_ABBREV_BASE_BONUS + if (inClinicalContext) CONTEXT_EXTRA_BONUS else 0.0
                } else if (finished in shortAbbrevs && inClinicalContext) {
                    completed += SHORT_ABBREV_BONUS
                }
                if (prevWord.isNotEmpty() && "$prevWord $finished" in clinicalBigrams) {
                    completed += PHRASE_BIGRAM_BONUS
                }
                inClinicalContext = finished in CLINICAL_CONTEXT_CUES
                prevWord = finished
            }
            node = trieRoot
            wordBuf = ""
            fuzzyUsed = false
        }

        for (rawChar in token) {
            if (inBraceTag) {
                if (rawChar == '}') inBraceTag = false
                continue
            }
            if (rawChar == '{') {
                finishWord()
                inBraceTag = true
                continue
            }
            if (rawChar == '\u2581' || rawChar == ' ' || rawChar == '-' || !rawChar.isLetterOrDigit()) {
                finishWord()
                continue
            }
            val ch = rawChar.lowercaseChar()
            val curNode = node
            if (ch.isLetter() && curNode != null) {
                val exactChild = curNode.children[ch]
                if (exactChild != null) {
                    node = exactChild
                } else if (!fuzzyUsed && wordBuf.length >= 2) {
                    // Single phonetic-group substitution keeps 1-edit drug slips alive in the beam.
                    val eqGroup = PHONETIC_EQUIV[ch]
                    val fallbackChild = eqGroup?.firstNotNullOfOrNull { alt -> curNode.children[alt] }
                    if (fallbackChild != null) {
                        node = fallbackChild
                        fuzzyUsed = true
                    } else {
                        node = null
                    }
                } else {
                    node = null
                }
            } else {
                node = null
            }
            wordBuf += ch
        }

        return HotwordState(completed, node, wordBuf, prevWord, inClinicalContext, inBraceTag, fuzzyUsed)
    }

    /**
     * Convenience helper for tests/inspection: scores a complete raw prefix string.
     */
    internal fun hotwordScore(rawPrefix: String): Double {
        if (rawPrefix.isEmpty()) return 0.0
        val finalState = advanceHotwordState(HotwordState(0.0, trieRoot, "", "", false, false, false), rawPrefix)
        return finalState.totalBonus(maxWordBonus)
    }

    private fun completedWordBonus(length: Int, inClinicalContext: Boolean, fuzzyUsed: Boolean = false): Double {
        val ctxBoost = if (inClinicalContext) CONTEXT_EXTRA_BONUS else 0.0
        val raw = min(maxWordBonus, 0.80 + 0.05 * max(0, length - 4) + ctxBoost)
        return if (fuzzyUsed) min(0.95, raw * FUZZY_MATCH_SCALE) else raw
    }

    companion object {
        private const val NEG_INF = -1e18
        private const val CONTEXT_EXTRA_BONUS = 0.30
        private const val SHORT_ABBREV_BASE_BONUS = 0.42
        private const val SHORT_ABBREV_BONUS = 0.55
        private const val PHRASE_BIGRAM_BONUS = 0.35
        private const val FUZZY_MATCH_SCALE = 0.65
        private const val UNCERTAINTY_SCORE_GAP = 2.5

        private val PHONETIC_EQUIV: Map<Char, List<Char>> = mapOf(
            'c' to listOf('k', 's', 'q'),
            'k' to listOf('c', 'q'),
            'q' to listOf('k', 'c'),
            's' to listOf('z', 'c'),
            'z' to listOf('s'),
            'f' to listOf('p', 'v'),
            'v' to listOf('w', 'f'),
            'w' to listOf('v'),
            'p' to listOf('b', 'f'),
            'b' to listOf('p'),
            't' to listOf('d'),
            'd' to listOf('t'),
            'g' to listOf('j'),
            'j' to listOf('g'),
            'i' to listOf('y', 'e'),
            'y' to listOf('i'),
            'e' to listOf('i', 'a'),
            'a' to listOf('e', 'o', 'u'),
            'o' to listOf('a', 'u'),
            'u' to listOf('o', 'a'),
        )

        // Core short clinical abbreviations boosted even at sentence start or after pauses.
        private val UNCONDITIONAL_SHORT_ABBREVS = setOf(
            "txa", "ecg", "ekg", "gcs", "spo2", "etco2", "rosc", "nkda",
            "bp", "hr", "rr", "iv", "po", "sl", "im", "io", "mg", "mcg",
            "bvm", "aed", "cpr", "dnr", "dni", "acls", "rsi",
        )

        private val CLINICAL_CONTEXT_CUES = setOf(
            "mg", "mcg", "ml", "milligrams", "milligram", "micrograms", "microgram",
            "milliliters", "milliliter", "liters", "litres", "units", "dose",
            "iv", "im", "io", "po", "sl", "sc", "sq", "id", "pr", "ng", "og", "ett",
            "administered", "administer", "administering", "gave", "give", "given",
            "started", "start", "pushed", "push", "bolus", "infusion", "infusing",
            "held", "withheld", "withhold", "deferred", "refused", "planned",
            "allergy", "allergic", "allergies", "history", "pmh", "takes",
            "applied", "placed", "performed", "established", "obtained", "inserted",
            "patient", "denies", "denied", "reports", "reported", "severe", "mild",
            "moderate", "acute", "oxygen", "blood", "bp", "hr", "rr", "spo2",
            "gcs", "lead", "left", "right", "bilateral", "no", "known", "repeat",
        )

        private val DEFAULT_SHORT_ABBREVS = setOf(
            "txa", "ecg", "ekg", "bvm", "opa", "npa", "aed", "cpr", "dnr", "dni",
            "nka", "nkda", "gcs", "spo2", "etco2", "rosc", "acls", "rsi", "lma",
            "ett", "bp", "hr", "rr", "igel", "lpm",
        )

        private val DEFAULT_CLINICAL_PHRASES = setOf(
            "tranexamic acid", "normal saline", "lactated ringers", "sodium bicarbonate",
            "oral glucose", "magnesium sulfate", "blood pressure", "heart rate",
            "respiratory rate", "oxygen saturation", "oxygen therapy", "supplemental oxygen",
            "chest pain", "abdominal pain", "shortness of", "difficulty breathing",
            "cardiac monitoring", "pulse oximetry", "nasal cannula", "non rebreather",
            "rebreather mask", "needle decompression", "cervical collar", "pelvic binder",
            "wound dressing", "wound packing", "combat gauze", "hemostatic gauze",
            "direct pressure", "bleeding control", "pressure dressing", "bag valve",
            "valve mask", "supraglottic airway", "king airway", "transcutaneous pacing",
            "blood glucose", "chest compressions", "sequence intubation", "chest seal",
            "traction splint", "jaw thrust", "log roll", "recovery position",
            "finger thoracostomy", "chest tube", "urinary catheter", "foley catheter",
            "airway suction", "cardiac arrest", "lead ecg", "lead ekg",
            "allergic to", "no known", "known allergies", "vital signs",
            "chief complaint", "mg iv", "mcg iv", "mg im", "mg po", "mg sl",
            "mg kg", "mcg kg", "ml iv", "ml hr", "iv access", "io access",
            "peripheral iv", "arterial line", "central line", "end tidal",
            "dolo 650", "calpol 650", "calpol 500", "augmentin 625", "metformin 500",
            "ecosprin 75", "ecosprin 150", "paracetamol 650", "paracetamol 500",
        )

        private fun logSumExp(a: Double, b: Double): Double {
            if (a <= NEG_INF / 2) return b
            if (b <= NEG_INF / 2) return a
            return if (a >= b) {
                a + ln(1.0 + exp(b - a))
            } else {
                b + ln(1.0 + exp(a - b))
            }
        }

        fun formatDecodedTokens(raw: String): String {
            var text = raw
                .replace('\u2581', ' ')
                .replace("<s>", "")
                .replace("</s>", "")
                .replace("<epsilon>", "")
                .replace("<unk>", " [unclear] ")
            val replacements = mapOf(
                "{period}" to ".",
                "{comma}" to ",",
                "{colon}" to ":",
                "{semicolon}" to ";",
                "{new paragraph}" to "\n\n",
                "{question mark}" to "?",
                "{exclamation point}" to "!",
                "{hyphen}" to "-",
            )
            for ((token, replacement) in replacements) {
                text = text.replace(token, replacement)
            }
            text = text.replace(Regex("\\{[^}]*\\}"), "")
            return MedAsrAudioPreprocessor.cleanSpacing(text)
        }

        /**
         * Curated EMS / clinical hotwords synced across MedAsrDecoder, medicalTermCorrector,
         * offlineExtraction, and Field-to-Record-main rule_extractor.
         * Generic English words ("normal", "pain", "line", "acid") are intentionally excluded.
         */
        val DEFAULT_EMS_HOTWORDS: List<String> = listOf(
            // Medications (generic + regional US/UK/India names & brands)
            "morphine", "paracetamol", "acetaminophen", "aspirin", "ibuprofen",
            "adrenaline", "epinephrine", "noradrenaline", "norepinephrine",
            "naloxone", "nitroglycerin", "fentanyl", "sufentanil", "alfentanil",
            "ketamine", "midazolam", "ondansetron", "metoprolol", "amiodarone",
            "albuterol", "salbutamol", "insulin", "heparin", "furosemide",
            "dextrose", "lorazepam", "diazepam", "tranexamic", "ketorolac",
            "ceftriaxone", "cefepime", "diphenhydramine", "saline", "adenosine",
            "atropine", "lidocaine", "lignocaine", "bupivacaine", "dopamine",
            "dobutamine", "glucagon", "magnesium", "sulfate", "calcium",
            "bicarbonate", "sodium", "dexamethasone", "etomidate", "propofol",
            "rocuronium", "succinylcholine", "haloperidol", "hydromorphone",
            "ipratropium", "clopidogrel", "warfarin", "ephedrine", "hydralazine",
            "hydroxyzine", "lactated", "ringers", "pantoprazole", "omeprazole",
            "metoclopramide", "promethazine", "enoxaparin", "labetalol",
            "azithromycin", "hydrocortisone", "methylprednisolone", "charcoal",
            "duoneb", "calpol", "dolo", "tylenol", "crocin", "panadol", "advil",
            "motrin", "brufen", "epipen", "narcan", "zofran", "ventolin",
            "lasix", "ativan", "valium", "txa",
            "combiflam", "augmentin", "duolin", "deriphyllin", "ecosprin",
            "disprin", "voveran", "meftal", "sorbitrate", "clopitab", "plavix",
            "asthalin", "budecort", "adrenor", "loxicard", "emeset", "zofer",
            "avil", "atarax", "allegra", "pantocid", "rantac", "aciloc",
            "dexona", "primacort", "midaz", "ketanest", "nitrostat", "benadryl",
            "metacin", "amoxicillin", "clavulanic", "levosalbutamol",
            "domperidone", "diclofenac", "pheniramine", "fexofenadine",
            "budesonide", "ranitidine", "isosorbide", "dinitrate",
            "etofylline", "theophylline",
            // Routes & units
            "intravenous", "intravenously", "intraosseous", "intraosseously",
            "intramuscular", "intramuscularly", "subcutaneous", "subcutaneously",
            "intradermal", "intranasal", "intranasally", "sublingual", "sublingually",
            "nebulized", "nebulised", "inhaled", "topical", "transdermal",
            "rectal", "buccal", "milligrams", "milligram", "micrograms",
            "microgram", "milliliters", "milliliter", "liters", "bolus",
            "infusion", "joules", "gauge",
            // Procedures & EMS interventions
            "intubation", "intubated", "intubating", "defibrillation",
            "defibrillated", "cardioversion", "synchronized", "tourniquet",
            "suctioning", "suctioned", "splinting", "splinted", "catheterization",
            "catheter", "foley", "cricothyrotomy", "supraglottic", "oropharyngeal",
            "nasopharyngeal", "thoracostomy", "decompression", "immobilization",
            "backboard", "cervical", "collar", "pelvic", "binder", "cannula",
            "rebreather", "nebulizer", "hemostatic", "gauze", "packing",
            "compressions", "pacing", "transcutaneous", "ventilated", "bagged",
            "fingerstick", "telemetry", "triage", "capnography", "oximetry",
            "auscultation", "auscultated", "resuscitation", "administered",
            "withheld", "allergy", "allergies", "lucas",
            // Symptoms, conditions & vitals
            "anaphylaxis", "dyspnea", "dyspnoea", "diaphoresis", "syncope",
            "cyanosis", "bradycardia", "tachycardia", "hypotension",
            "hypertension", "hypoxia", "hypoglycemia", "hyperglycemia",
            "bronchospasm", "stridor", "wheezing", "hematemesis", "hemoptysis",
            "hemorrhage", "epistaxis", "angioedema", "urticaria", "seizure",
            "dizziness", "nausea", "vomiting", "diarrhea", "palpitations",
            "numbness", "unresponsive", "confusion", "apnea", "edema", "hives",
            "rash", "headache", "abdominal", "pallor", "stemi", "stroke",
            "trauma", "asthma", "glucose", "oxygen", "saturation",
            "respirations", "systolic", "diastolic", "Glasgow", "pupils", "perrla",
        )
    }
}
