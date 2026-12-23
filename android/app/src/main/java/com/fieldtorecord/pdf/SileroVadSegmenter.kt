package com.fieldtorecord.pdf

import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import java.io.File
import java.nio.FloatBuffer
import java.nio.LongBuffer
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

/**
 * Frame-level voice activity detector interface (16 kHz mono, 512-sample frames).
 * Pure Kotlin contract so SileroVadSegmenter can be unit-tested on the JVM without Android.
 */
interface VadBackend {
    fun reset()
    fun speechProbability(frame: FloatArray): Float
}

data class VadMetrics(
    val rawDurationS: Double,
    val speechDurationS: Double,
    val trimmedSilenceS: Double,
    val segmentCount: Int,
    val backend: String,
)

data class VadSegmentationResult(
    val chunks: List<FloatArray>,
    val metrics: VadMetrics,
)

/**
 * Stateful Silero VAD segmenter that gates non-speech noise/breathing and splits
 * long recordings at natural speech boundaries before MedASR inference.
 */
class SileroVadSegmenter(
    private val vad: VadBackend,
    private val sampleRate: Int = 16000,
    private val frameSamples: Int = 512,
    private val onsetThreshold: Float = 0.45f,
    private val releaseThreshold: Float = 0.30f,
    private val preRollMs: Int = 320,
    private val hangoverMs: Int = 550,
    private val minSpeechMs: Int = 160,
    private val maxChunkSamples: Int = 28 * 16000,
    private val mergeGapMs: Int = 800,
    private val backendName: String = "silero_vad_v5",
) {
    private val frameMs = (frameSamples.toDouble() / sampleRate.toDouble()) * 1000.0
    private val preRollFrames = max(1, (preRollMs / frameMs).roundToInt())
    private val hangoverFrames = max(1, (hangoverMs / frameMs).roundToInt())
    private val minSpeechFrames = max(1, (minSpeechMs / frameMs).roundToInt())
    private val mergeGapSamples = ((mergeGapMs / 1000.0) * sampleRate).roundToInt()

    /**
     * Detects speech islands using hysteresis VAD, merges nearby islands up to [maxChunkSamples],
     * and preserves pre-roll/hangover padding so word-initial drug consonants stay intact.
     */
    fun segment(audio: FloatArray): VadSegmentationResult {
        val rawDurationS = audio.size.toDouble() / sampleRate.toDouble()
        if (audio.size < frameSamples) {
            return VadSegmentationResult(
                chunks = if (audio.isNotEmpty()) listOf(audio) else emptyList(),
                metrics = VadMetrics(
                    rawDurationS = rawDurationS,
                    speechDurationS = rawDurationS,
                    trimmedSilenceS = 0.0,
                    segmentCount = if (audio.isNotEmpty()) 1 else 0,
                    backend = backendName,
                ),
            )
        }

        vad.reset()
        val totalFrames = audio.size / frameSamples
        val frame = FloatArray(frameSamples)

        val islands = ArrayList<IntRange>()
        var speaking = false
        var startSample = 0
        var activeVoiceFrames = 0
        var silenceFrames = 0

        for (f in 0 until totalFrames) {
            val offset = f * frameSamples
            System.arraycopy(audio, offset, frame, 0, frameSamples)
            val prob = vad.speechProbability(frame)

            if (!speaking) {
                if (prob >= onsetThreshold) {
                    speaking = true
                    startSample = max(0, (f - preRollFrames) * frameSamples)
                    activeVoiceFrames = 1
                    silenceFrames = 0
                }
            } else {
                if (prob >= releaseThreshold) {
                    activeVoiceFrames++
                    silenceFrames = 0
                } else {
                    silenceFrames++
                    if (silenceFrames >= hangoverFrames) {
                        val endSample = min(audio.size, (f + 1) * frameSamples)
                        if (activeVoiceFrames >= minSpeechFrames && endSample > startSample) {
                            islands.add(startSample until endSample)
                        }
                        speaking = false
                        activeVoiceFrames = 0
                        silenceFrames = 0
                    }
                }
            }
        }
        if (speaking && activeVoiceFrames >= minSpeechFrames) {
            islands.add(startSample until audio.size)
        }

        if (islands.isEmpty()) {
            return VadSegmentationResult(
                chunks = emptyList(),
                metrics = VadMetrics(
                    rawDurationS = rawDurationS,
                    speechDurationS = 0.0,
                    trimmedSilenceS = rawDurationS,
                    segmentCount = 0,
                    backend = backendName,
                ),
            )
        }

        // Merge consecutive speech islands separated by short pauses so MedASR gets smooth context,
        // without exceeding maxChunkSamples. Keep natural silence gaps when merging.
        val mergedSpans = ArrayList<IntRange>()
        var curStart = islands[0].first
        var curEnd = islands[0].last + 1
        for (i in 1 until islands.size) {
            val nextStart = islands[i].first
            val nextEnd = islands[i].last + 1
            val gap = nextStart - curEnd
            val combinedLen = nextEnd - curStart
            if (gap <= mergeGapSamples && combinedLen <= maxChunkSamples) {
                curEnd = max(curEnd, nextEnd)
            } else {
                mergedSpans.add(curStart until curEnd)
                curStart = max(curEnd, nextStart)
                curEnd = nextEnd
            }
        }
        mergedSpans.add(curStart until curEnd)

        val chunks = ArrayList<FloatArray>()
        var keptSamples = 0
        for (span in mergedSpans) {
            val s = span.first
            val e = min(audio.size, span.last + 1)
            if (e <= s) continue
            val slice = audio.copyOfRange(s, e)
            keptSamples += slice.size
            if (slice.size <= maxChunkSamples) {
                chunks.add(slice)
            } else {
                // Continuous monologue longer than maxChunkSamples: pause-aware split inside span.
                chunks.addAll(
                    MedAsrAudioPreprocessor.splitAudioOnPauses(
                        audio = slice,
                        maxChunkSamples = maxChunkSamples,
                        overlapSamples = 2 * sampleRate,
                    ),
                )
            }
        }

        val speechDurationS = keptSamples.toDouble() / sampleRate.toDouble()
        val trimmedSilenceS = max(0.0, rawDurationS - speechDurationS)
        return VadSegmentationResult(
            chunks = chunks,
            metrics = VadMetrics(
                rawDurationS = rawDurationS,
                speechDurationS = speechDurationS,
                trimmedSilenceS = trimmedSilenceS,
                segmentCount = islands.size,
                backend = backendName,
            ),
        )
    }
}

/**
 * ONNX Runtime wrapper for Silero VAD v5 (auto-detects v5 `state` vs legacy v4 `h`/`c`).
 * Reuses the existing onnxruntime-android runtime already shipped with MedASR.
 */
class SileroVadOnnx(
    modelFile: File,
    private val environment: OrtEnvironment,
    private val sampleRate: Int = 16000,
) : VadBackend, AutoCloseable {
    private val options = OrtSession.SessionOptions().apply {
        setIntraOpNumThreads(1)
        setInterOpNumThreads(1)
        setOptimizationLevel(OrtSession.SessionOptions.OptLevel.ALL_OPT)
    }
    private val session: OrtSession = try {
        environment.createSession(modelFile.absolutePath, options)
    } catch (t: Throwable) {
        runCatching { options.close() }
        throw t
    }
    private val isV5 = session.inputNames.contains("state")
    private val contextSamples = if (sampleRate == 16000) 64 else 32
    private var state = FloatArray(2 * 1 * 128)
    private var context = FloatArray(contextSamples)
    private var h = FloatArray(2 * 1 * 64)
    private var c = FloatArray(2 * 1 * 64)

    init {
        reset()
    }

    override fun reset() {
        state = FloatArray(2 * 1 * 128)
        context = FloatArray(contextSamples)
        h = FloatArray(2 * 1 * 64)
        c = FloatArray(2 * 1 * 64)
    }

    override fun speechProbability(frame: FloatArray): Float {
        val srBuffer = LongBuffer.wrap(longArrayOf(sampleRate.toLong()))
        OnnxTensor.createTensor(environment, srBuffer, longArrayOf(1)).use { srTensor ->
            return if (isV5) {
                val withCtx = FloatArray(contextSamples + frame.size)
                System.arraycopy(context, 0, withCtx, 0, contextSamples)
                System.arraycopy(frame, 0, withCtx, contextSamples, frame.size)
                OnnxTensor.createTensor(
                    environment,
                    FloatBuffer.wrap(withCtx),
                    longArrayOf(1, withCtx.size.toLong()),
                ).use { inputTensor ->
                    OnnxTensor.createTensor(
                        environment,
                        FloatBuffer.wrap(state),
                        longArrayOf(2, 1, 128),
                    ).use { stateTensor ->
                        session.run(
                            mapOf(
                                "input" to inputTensor,
                                "state" to stateTensor,
                                "sr" to srTensor,
                            ),
                        ).use { result ->
                            val outTensor = result[0] as OnnxTensor
                            val newStateTensor = result[1] as OnnxTensor
                            val prob = outTensor.floatBuffer.get(0)
                            val newStateBuf = newStateTensor.floatBuffer
                            newStateBuf.rewind()
                            newStateBuf.get(state)
                            System.arraycopy(
                                withCtx,
                                withCtx.size - contextSamples,
                                context,
                                0,
                                contextSamples,
                            )
                            prob
                        }
                    }
                }
            } else {
                OnnxTensor.createTensor(
                    environment,
                    FloatBuffer.wrap(frame),
                    longArrayOf(1, frame.size.toLong()),
                ).use { inputTensor ->
                    OnnxTensor.createTensor(
                        environment,
                        FloatBuffer.wrap(h),
                        longArrayOf(2, 1, 64),
                    ).use { hTensor ->
                        OnnxTensor.createTensor(
                            environment,
                            FloatBuffer.wrap(c),
                            longArrayOf(2, 1, 64),
                        ).use { cTensor ->
                            session.run(
                                mapOf(
                                    "input" to inputTensor,
                                    "sr" to srTensor,
                                    "h" to hTensor,
                                    "c" to cTensor,
                                ),
                            ).use { result ->
                                val outTensor = result[0] as OnnxTensor
                                val newH = result[1] as OnnxTensor
                                val newC = result[2] as OnnxTensor
                                val prob = outTensor.floatBuffer.get(0)
                                newH.floatBuffer.apply { rewind(); get(h) }
                                newC.floatBuffer.apply { rewind(); get(c) }
                                prob
                            }
                        }
                    }
                }
            }
        }
    }

    override fun close() {
        runCatching { session.close() }
        runCatching { options.close() }
    }
}
