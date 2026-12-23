package com.fieldtorecord.whisper

import java.io.File
import kotlin.math.max
import kotlin.math.min

/**
 * 100% offline Android Whisper engine backed by `whisper.cpp` (GGML Q5_1/Q4_0/INT8).
 *
 * Gracefully reports availability if the native library or side-loaded model file
 * is absent, letting the app fall back seamlessly to bundled `MedASR INT8 ONNX`.
 */
class WhisperEngine : AutoCloseable {
    @Volatile private var ctxPtr: Long = 0L
    @Volatile private var loadedModelPath: String? = null
    private val lock = Any()

    private external fun nativeInitContext(modelPath: String): Long
    private external fun nativeFreeContext(ctxPtr: Long)
    private external fun nativeTranscribe(
        ctxPtr: Long,
        audioSamples: FloatArray,
        initialPrompt: String,
        numThreads: Int,
        useBeamSearch: Boolean,
    ): String

    fun isModelLoaded(path: String): Boolean =
        ctxPtr != 0L && loadedModelPath == path

    fun loadModel(modelFile: File): Boolean {
        if (!nativeLoaded || !modelFile.isFile || modelFile.length() < 10_000_000L) {
            return false
        }
        val path = modelFile.absolutePath
        synchronized(lock) {
            if (ctxPtr != 0L && loadedModelPath == path) {
                return true
            }
            if (ctxPtr != 0L) {
                nativeFreeContext(ctxPtr)
                ctxPtr = 0L
                loadedModelPath = null
            }
            val ptr = nativeInitContext(path)
            if (ptr == 0L) {
                return false
            }
            ctxPtr = ptr
            loadedModelPath = path
            return true
        }
    }

    fun transcribe(
        audio16kMono: FloatArray,
        initialPrompt: String,
        numThreads: Int = max(2, min(4, Runtime.getRuntime().availableProcessors())),
        useBeamSearch: Boolean = false,
    ): String {
        if (!nativeLoaded || audio16kMono.isEmpty()) return ""
        synchronized(lock) {
            if (ctxPtr == 0L) return ""
            return nativeTranscribe(ctxPtr, audio16kMono, initialPrompt, numThreads, useBeamSearch).trim()
        }
    }

    override fun close() {
        synchronized(lock) {
            if (ctxPtr != 0L) {
                nativeFreeContext(ctxPtr)
                ctxPtr = 0L
                loadedModelPath = null
            }
        }
    }

    companion object {
        const val DEFAULT_MODEL_FILENAME = "ggml-small.en-q5_1.bin"
        val FALLBACK_MODEL_FILENAMES = listOf(
            "ggml-small.en-q5_1.bin",
            "ggml-small.en-q4_0.bin",
            "ggml-small.en-q8_0.bin",
            "ggml-base.en-q5_1.bin",
        )

        val nativeLoaded: Boolean = try {
            System.loadLibrary("whisper_jni")
            true
        } catch (_: Throwable) {
            false
        }

        /**
         * Builds a concise (< ~220 tokens) EMS + Indian/US/UK clinical initial_prompt
         * to condition Whisper decoding on exact medication, brand, and abbreviation spellings.
         */
        fun buildEmsInitialPrompt(
            brandAndGenericTerms: Collection<String>,
            customTerms: Collection<String> = emptyList(),
        ): String {
            val priority = linkedSetOf(
                "Dolo 650", "Calpol 650", "Paracetamol", "Ecosprin 75", "Augmentin 625",
                "Amoxicillin", "Clavulanic Acid", "Combiflam", "Duolin", "Sorbitrate",
                "Asthalin", "Deriphyllin", "Lasix", "Avil", "Pan-D", "Metformin",
                "Tylenol", "Zofran", "Narcan", "EpiPen", "Ibuprofen", "Aspirin",
                "Nitroglycerin", "Salbutamol", "Ondansetron", "Epinephrine", "Naloxone",
                "Morphine", "Hydromorphone", "Ephedrine", "SpO2", "GCS", "ECG",
                "TXA", "ROSC", "BP", "HR", "RR", "IV", "PO", "SL", "IM", "mg", "mcg",
            )
            // Custom user terms always go right at the front so Whisper never truncates them.
            val ordered = LinkedHashSet<String>()
            for (term in customTerms) {
                val cleaned = term.trim()
                if (cleaned.length >= 2) ordered.add(cleaned)
            }
            ordered.addAll(priority)
            for (term in brandAndGenericTerms) {
                val cleaned = term.trim()
                if (cleaned.length >= 3 && ordered.size < 85) {
                    ordered.add(cleaned)
                }
            }
            val joined = ordered.joinToString(", ")
            return "EMS handover: $joined."
        }
    }
}
