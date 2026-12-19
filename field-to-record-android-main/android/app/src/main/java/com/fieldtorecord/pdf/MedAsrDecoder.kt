package com.fieldtorecord.pdf

import kotlin.math.abs
import kotlin.math.exp
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sqrt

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
        val filtered = applyHighPassFilter(centered, SAMPLE_RATE, 80f)
        val rms = computeRms(filtered, 0, filtered.size)
        val peak = computePeak(filtered)
        if (rms < SILENCE_RMS_THRESHOLD || peak < SILENCE_PEAK_THRESHOLD) {
            return null
        }
        val trimmed = trimSilence(filtered)
        val usable = if (trimmed.size >= MIN_AUDIO_SAMPLES) trimmed else filtered
        return normalizeQuietAudio(usable)
    }

    /** First-order RC high-pass filter (~80 Hz) removes wind, rumble, and engine hum. */
    fun applyHighPassFilter(samples: FloatArray, sampleRate: Int = SAMPLE_RATE, cutoffHz: Float = 80f): FloatArray {
        if (samples.size < 2 || cutoffHz <= 0f) return samples
        val dt = 1.0 / sampleRate
        val rc = 1.0 / (2.0 * Math.PI * cutoffHz)
        val alpha = (rc / (rc + dt)).toFloat()
        val out = FloatArray(samples.size)
        var prevX = samples[0]
        var prevY = 0f
        out[0] = 0f
        for (i in 1 until samples.size) {
            val x = samples[i]
            val y = alpha * (prevY + x - prevX)
            out[i] = y
            prevX = x
            prevY = y
        }
        return out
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
 * Lightweight CTC prefix beam search decoder with a character-level EMS hotword trie.
 *
 * Because MedASR's 512-token vocabulary spells drug names across multiple short subwords,
 * a character trie handles alternate valid subword segmentations seamlessly. The hotword
 * bonus is computed purely from the emitted prefix string during ranking (never mutated
 * incrementally), so partial matches that diverge off the trie automatically lose their
 * temporary boost and can never double-count.
 */
class MedAsrCtcBeamDecoder(
    private val vocabulary: List<String>,
    hotwords: Collection<String> = DEFAULT_EMS_HOTWORDS,
    private val beamWidth: Int = 12,
    private val topK: Int = 10,
    private val maxWordBonus: Double = 2.4,
) {
    private class TrieNode {
        val children = HashMap<Char, TrieNode>()
        var isEnd = false
    }

    private data class BeamKey(val text: String, val lastTokenId: Int)

    private data class HotwordState(
        val completedBonus: Double,
        val node: TrieNode?,
        val wordLen: Int,
        val inBraceTag: Boolean,
    ) {
        fun partialBonus(maxWordBonus: Double): Double =
            if (wordLen >= 4 && node != null) {
                if (node.isEnd) {
                    min(maxWordBonus, 1.0 + 0.18 * max(0, wordLen - 4))
                } else {
                    min(maxWordBonus * 0.60, (wordLen - 3) * 0.25)
                }
            } else {
                0.0
            }

        fun totalBonus(maxWordBonus: Double): Double =
            completedBonus + partialBonus(maxWordBonus)
    }

    private class BeamEntry(
        var pBlank: Double,
        var pNonBlank: Double,
        val hotwordState: HotwordState,
    )

    private data class ScoredPrefix(
        val key: BeamKey,
        val entry: BeamEntry,
        val score: Double,
    )

    private val trieRoot = TrieNode()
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

        for (rawWord in hotwords) {
            val word = rawWord.trim().lowercase()
            if (word.length < 4 || !word.all { it.isLetter() }) continue
            var node = trieRoot
            for (ch in word) {
                node = node.children.getOrPut(ch) { TrieNode() }
            }
            node.isEnd = true
        }
    }

    /**
     * Decodes a flat row-major logits matrix of shape [timeSteps, vocabularySize].
     */
    fun decode(logits: FloatArray, timeSteps: Int): String {
        if (timeSteps <= 0 || tokenCount <= 0) return ""
        val logProbs = DoubleArray(tokenCount)
        val topIndices = IntArray(min(topK, tokenCount))
        val topValues = DoubleArray(topIndices.size)
        val emptyHotwordState = HotwordState(0.0, trieRoot, 0, false)

        var beam = HashMap<BeamKey, BeamEntry>()
        beam[BeamKey("", -1)] = BeamEntry(
            pBlank = 0.0,
            pNonBlank = NEG_INF,
            hotwordState = emptyHotwordState,
        )

        for (t in 0 until timeSteps) {
            val offset = t * tokenCount
            // Numerically stable log-softmax over the 512 vocabulary tokens.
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
            val blankLogProb = logProbs[blankId]
            if (blankLogProb > -0.005) {
                for (entry in beam.values) {
                    val total = logSumExp(entry.pBlank, entry.pNonBlank)
                    entry.pBlank = total + blankLogProb
                    entry.pNonBlank = NEG_INF
                }
                continue
            }

            // Collect top-K non-blank tokens for this frame.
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
            fun getNext(key: BeamKey, parentState: HotwordState, appendedToken: String?): BeamEntry =
                nextBeam.getOrPut(key) {
                    val nextState = if (appendedToken == null) {
                        parentState
                    } else {
                        advanceHotwordState(parentState, appendedToken)
                    }
                    BeamEntry(NEG_INF, NEG_INF, nextState)
                }

            for ((key, entry) in beam) {
                val totalPrev = logSumExp(entry.pBlank, entry.pNonBlank)
                // Transition via blank.
                val stayBlank = getNext(key, entry.hotwordState, null)
                stayBlank.pBlank = logSumExp(stayBlank.pBlank, totalPrev + blankLogProb)

                for (k in 0 until selected) {
                    val tokenId = topIndices[k]
                    val tokLogProb = topValues[k]
                    val tok = vocabulary[tokenId]
                    if (tokenId == key.lastTokenId) {
                        // Exact CTC rule keyed by token ID: non-blank collapses back onto
                        // the existing prefix; only paths ending in blank emit a repeat.
                        val collapse = getNext(key, entry.hotwordState, null)
                        collapse.pNonBlank = logSumExp(collapse.pNonBlank, entry.pNonBlank + tokLogProb)
                        val repeatKey = BeamKey(key.text + tok, tokenId)
                        val repeat = getNext(repeatKey, entry.hotwordState, tok)
                        repeat.pNonBlank = logSumExp(repeat.pNonBlank, entry.pBlank + tokLogProb)
                    } else {
                        val nextKey = BeamKey(key.text + tok, tokenId)
                        val next = getNext(nextKey, entry.hotwordState, tok)
                        next.pNonBlank = logSumExp(next.pNonBlank, totalPrev + tokLogProb)
                    }
                }
            }

            // Prune to top beamWidth hypotheses ranked by acoustic + hotword trie score.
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

        // Merge surviving hypotheses that produced the exact same emitted text across different final tokens.
        val mergedByText = HashMap<String, Pair<Double, HotwordState>>()
        for ((key, entry) in beam) {
            val acoustic = logSumExp(entry.pBlank, entry.pNonBlank)
            val existing = mergedByText[key.text]
            mergedByText[key.text] = if (existing == null) {
                acoustic to entry.hotwordState
            } else {
                logSumExp(existing.first, acoustic) to existing.second
            }
        }

        var bestText = ""
        var bestScore = NEG_INF
        for ((text, pair) in mergedByText) {
            val score = pair.first + pair.second.totalBonus(maxWordBonus)
            if (score > bestScore) {
                bestScore = score
                bestText = text
            }
        }
        return formatDecodedTokens(bestText)
    }

    private fun advanceHotwordState(state: HotwordState, token: String): HotwordState {
        var completed = state.completedBonus
        var node = state.node
        var wordLen = state.wordLen
        var inBraceTag = state.inBraceTag

        fun finishWord() {
            if (wordLen >= 4 && node?.isEnd == true) {
                completed += completedWordBonus(wordLen)
            }
            node = trieRoot
            wordLen = 0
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
            if (rawChar == '\u2581' || !rawChar.isLetter()) {
                finishWord()
                continue
            }
            val ch = rawChar.lowercaseChar()
            wordLen++
            node = node?.children?.get(ch)
        }

        return HotwordState(completed, node, wordLen, inBraceTag)
    }

    /**
     * Convenience helper for tests/inspection: scores a complete raw prefix string.
     */
    internal fun hotwordScore(rawPrefix: String): Double {
        if (rawPrefix.isEmpty()) return 0.0
        val finalState = advanceHotwordState(HotwordState(0.0, trieRoot, 0, false), rawPrefix)
        return finalState.totalBonus(maxWordBonus)
    }

    private fun completedWordBonus(length: Int): Double =
        min(maxWordBonus, 1.0 + 0.18 * max(0, length - 4))

    companion object {
        private const val NEG_INF = -1e18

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
         * Curated EMS / clinical hotwords (>= 4 letters, unambiguous single words) drawn
         * from Field-to-Record-main plus common US/UK/India emergency terminology.
         * Generic English words ("normal", "pain", "line", "acid") are intentionally excluded.
         */
        val DEFAULT_EMS_HOTWORDS: List<String> = listOf(
            // Medications (generic + regional US/UK/India names & brands)
            "morphine", "paracetamol", "acetaminophen", "aspirin", "ibuprofen",
            "adrenaline", "epinephrine", "noradrenaline", "norepinephrine",
            "naloxone", "nitroglycerin", "fentanyl", "ketamine", "midazolam",
            "ondansetron", "metoprolol", "amiodarone", "albuterol", "salbutamol",
            "insulin", "heparin", "furosemide", "dextrose", "lorazepam",
            "diazepam", "tranexamic", "ketorolac", "ceftriaxone", "diphenhydramine",
            "saline", "adenosine", "atropine", "lidocaine", "lignocaine",
            "dopamine", "dobutamine", "glucagon", "magnesium", "calcium",
            "bicarbonate", "dexamethasone", "etomidate", "propofol", "rocuronium",
            "succinylcholine", "haloperidol", "hydromorphone", "ipratropium",
            "clopidogrel", "warfarin", "ephedrine", "hydralazine", "hydroxyzine",
            "calpol", "dolo", "tylenol", "crocin", "panadol", "advil",
            "motrin", "brufen", "epipen", "narcan", "zofran", "ventolin",
            "lasix", "ativan", "valium", "pantoprazole", "omeprazole",
            // Routes & units
            "intravenous", "intravenously", "intraosseous", "intraosseously",
            "intramuscular", "intramuscularly", "subcutaneous", "subcutaneously",
            "intradermal", "intranasal", "intranasally", "sublingual", "sublingually",
            "nebulized", "inhaled", "topical", "rectal", "buccal",
            "milligrams", "milligram", "micrograms", "microgram",
            "milliliters", "milliliter", "liters", "bolus", "infusion",
            // Procedures & EMS interventions
            "intubation", "intubated", "defibrillation", "defibrillated",
            "cardioversion", "tourniquet", "suctioning", "splinting", "splinted",
            "catheterization", "catheter", "cricothyrotomy", "cervical",
            "triage", "capnography", "oximetry", "auscultation",
            "resuscitation", "administered", "withheld", "allergy", "allergies",
            // Symptoms, conditions & vitals
            "anaphylaxis", "dyspnea", "diaphoresis", "syncope", "cyanosis",
            "bradycardia", "tachycardia", "hypotension", "hypertension",
            "hypoxia", "hypoglycemia", "hyperglycemia", "bronchospasm",
            "stridor", "wheezing", "hematemesis", "hemoptysis", "epistaxis",
            "angioedema", "urticaria", "seizure", "dizziness", "nausea",
            "vomiting", "pallor", "stemi", "stroke", "trauma", "asthma",
            "glucose", "oxygen", "saturation", "respirations", "systolic",
            "diastolic", "Glasgow", "pupils", "perrla",
        )
    }
}
