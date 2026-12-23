package com.fieldtorecord.pdf

/**
 * Pure-Kotlin helper for Option 3 (Two-Pass On-Device Ensemble) trigger gating
 * and merge logic. Zero Android dependencies so it runs identically on-device
 * and in JVM unit tests.
 */
object TwoPassEnsembleHelper {
    private val HIGH_RISK_CLINICAL_PATTERNS = listOf(
        Regex("\\b\\d+(\\.\\d+)?\\s*(mg|mcg|g|ml|l|units?|iu|meq|%|bpm|mmhg)\\b", RegexOption.IGNORE_CASE),
        Regex("\\b(bp|hr|rr|spo2|o2|gcs|ecg|ekg|iv|im|io|po|sl|txa|rosc|cpr)\\b", RegexOption.IGNORE_CASE),
        Regex("\\b(aspirin|epinephrine|naloxone|narcan|nitroglycerin|morphine|fentanyl|ondansetron|zofran|salbutamol|albuterol|atropine|amiodarone|insulin|glucose|dextrose|heparin|metformin|paracetamol|tylenol|ibuprofen|lasix|furosemide|ketamine|midazolam|diazepam|lorazepam)\\b", RegexOption.IGNORE_CASE),
    )

    /**
     * Returns true when a Pass-1 Whisper chunk transcript should be double-checked
     * by Pass-2 MedASR:
     * - Whisper returned blank / nearly empty text for a real speech chunk
     * - The chunk contains high-risk clinical terms (drugs, dosages, units, vitals)
     */
    fun shouldVerifyChunkWithMedAsr(
        whisperText: String,
        chunkSamples: Int,
        sampleRate: Int = 16000,
    ): Boolean {
        val trimmed = whisperText.trim()
        // If a chunk is >= 0.8s of detected speech and Whisper produced nothing/1-2 chars, verify it.
        if (trimmed.length < 3 && chunkSamples >= (sampleRate * 0.8).toInt()) {
            return true
        }
        return HIGH_RISK_CLINICAL_PATTERNS.any { it.containsMatchIn(trimmed) }
    }

    /**
     * Merges a Pass-1 Whisper chunk transcript with an optional Pass-2 MedASR transcript.
     * - If Whisper is blank and MedASR produced text, use MedASR.
     * - If both are present, keep Whisper as the primary fluent transcript while
     *   preferring MedASR only when Whisper had no clinical match and MedASR did,
     *   OR when the two outputs are returned as n-best alternatives for review.
     */
    fun mergeChunkTranscript(
        whisperText: String,
        medAsrText: String,
    ): Pair<String, List<String>> {
        val w = whisperText.trim()
        val m = medAsrText.trim()
        if (w.isEmpty() && m.isNotEmpty()) {
            return m to listOf(m)
        }
        if (m.isEmpty() || w.equals(m, ignoreCase = true)) {
            return w to if (w.isNotEmpty()) listOf(w) else emptyList()
        }
        val wHasClinical = HIGH_RISK_CLINICAL_PATTERNS.any { it.containsMatchIn(w) }
        val mHasClinical = HIGH_RISK_CLINICAL_PATTERNS.any { it.containsMatchIn(m) }
        return if (!wHasClinical && mHasClinical) {
            m to listOf(m, w)
        } else {
            w to listOf(w, m)
        }
    }
}
