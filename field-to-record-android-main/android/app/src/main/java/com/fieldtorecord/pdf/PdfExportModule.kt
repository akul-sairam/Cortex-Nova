package com.fieldtorecord.pdf

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.net.Uri
import android.os.Bundle
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.print.PageRange
import android.print.PrintAttributes
import android.print.PrintDocumentAdapter
import android.print.PrintDocumentInfo
import android.print.PrintManager
import androidx.core.content.FileProvider
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.fieldtorecord.pdfexport.io.PdfExportManager
import com.fieldtorecord.pdfexport.io.PdfExportResult
import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import org.json.JSONObject
import org.json.JSONArray
import org.vosk.Model
import org.vosk.Recognizer
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.io.FileInputStream
import java.io.ByteArrayOutputStream
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.zip.ZipInputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID
import kotlin.math.cos
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.sin

class PdfExportModule(
    private val reactContext: ReactApplicationContext,
) : ReactContextBaseJavaModule(reactContext) {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val liveCaptureLock = Any()
    @Volatile private var liveCapture: LiveAudioCapture? = null
    @Volatile private var speechModel: Model? = null
    @Volatile private var melFilters: Array<SparseMelFilter>? = null

    private data class SparseMelFilter(val indices: IntArray, val weights: DoubleArray)

    private class LiveAudioCapture(
        val recorder: AudioRecord,
        val recognizer: Recognizer,
        val output: RandomAccessFile,
        val file: File,
    ) {
        @Volatile var running = true
        @Volatile var bytesWritten = 0L
        var thread: Thread? = null
        var utteranceId = 0
        val finalSegments = mutableListOf<String>()
    }

    private data class LiveAudioResult(val audioPath: String, val transcript: String)

    override fun getName(): String = "PdfExportModule"

    @ReactMethod
    fun addListener(eventName: String) {
    }

    @ReactMethod
    fun removeListeners(count: Int) {
    }

    override fun invalidate() {
        val capture = synchronized(liveCaptureLock) {
            liveCapture.also { it?.running = false }
        }
        capture?.let {
            if (it.recorder.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
                it.recorder.stop()
            }
            it.thread?.join(1000)
            it.recorder.release()
            it.output.close()
        }
        synchronized(liveCaptureLock) { liveCapture = null }
        speechModel?.close()
        speechModel = null
        scope.cancel()
        super.invalidate()
    }

    @ReactMethod
    fun startLiveAudioCapture(promise: Promise) {
        scope.launch {
            try {
                val path = startLiveCapture()
                withContext(Dispatchers.Main) { promise.resolve(path) }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) {
                    promise.reject("LIVE_AUDIO_START_ERROR", t.message ?: "Could not start microphone capture", t)
                }
            }
        }
    }

    @ReactMethod
    fun stopLiveAudioCapture(promise: Promise) {
        scope.launch {
            try {
                val result = stopLiveCapture()
                withContext(Dispatchers.Main) {
                    promise.resolve(Arguments.createMap().apply {
                        putString("audioPath", result.audioPath)
                        putString("transcript", result.transcript)
                    })
                }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) {
                    promise.reject("LIVE_AUDIO_STOP_ERROR", t.message ?: "Could not stop microphone capture", t)
                }
            }
        }
    }

    @ReactMethod
    fun transcribeMedicalAudio(audioPath: String, promise: Promise) {
        scope.launch {
            try {
                val transcript = transcribeMedicalAudioFile(audioPath)
                withContext(Dispatchers.Main) {
                    promise.resolve(transcript)
                }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) {
                    promise.reject(
                        "MEDASR_TRANSCRIPTION_ERROR",
                        t.message ?: "On-device medical transcription failed",
                        t,
                    )
                }
            }
        }
    }

    private fun startLiveCapture(): String {
        synchronized(liveCaptureLock) {
            check(liveCapture == null) { "A microphone recording is already active" }

            val recognizer = Recognizer(loadSpeechModel(), 16000.0f)
            val sampleRate = 16000
            val minBufferSize = AudioRecord.getMinBufferSize(
                sampleRate,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
            )
            if (minBufferSize <= 0) {
                recognizer.close()
                throw IllegalStateException("Android could not configure 16 kHz microphone capture")
            }
            val recorder = try {
                AudioRecord(
                    MediaRecorder.AudioSource.VOICE_RECOGNITION,
                    sampleRate,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    maxOf(minBufferSize * 2, 8192),
                )
            } catch (t: Throwable) {
                recognizer.close()
                throw t
            }
            val file = File(reactContext.cacheDir, "live-${UUID.randomUUID()}.wav")
            if (recorder.state != AudioRecord.STATE_INITIALIZED) {
                recorder.release()
                recognizer.close()
                throw IllegalStateException("Android microphone recorder failed to initialize")
            }

            var output: RandomAccessFile? = null
            try {
                val audioOutput = RandomAccessFile(file, "rw")
                output = audioOutput
                audioOutput.setLength(0)
                writeWavHeader(audioOutput, 0)
                val capture = LiveAudioCapture(recorder, recognizer, audioOutput, file)
                recorder.startRecording()
                liveCapture = capture
                capture.thread = Thread({ readLiveAudio(capture) }, "FieldToRecordAudio").apply {
                    isDaemon = true
                    start()
                }
                return file.absolutePath
            } catch (t: Throwable) {
                liveCapture = null
                recorder.release()
                recognizer.close()
                output?.close()
                file.delete()
                throw t
            }
        }
    }

    private fun readLiveAudio(capture: LiveAudioCapture) {
        val buffer = ByteArray(4096)
        val pending = ByteArrayOutputStream()
        try {
            while (capture.running) {
                val count = capture.recorder.read(buffer, 0, buffer.size, AudioRecord.READ_BLOCKING)
                if (count > 0) {
                    capture.output.write(buffer, 0, count)
                    capture.bytesWritten += count
                    pending.write(buffer, 0, count)
                    if (pending.size() >= 2048) {
                        processSpeechAudio(capture, pending.toByteArray())
                        pending.reset()
                    }
                } else if (capture.running) {
                    throw IllegalStateException("Android microphone read failed ($count)")
                }
            }
            if (pending.size() > 0) {
                processSpeechAudio(capture, pending.toByteArray())
            }
            emitTranscript(capture, capture.recognizer.finalResult, true)
        } catch (t: Throwable) {
            if (capture.running) {
                capture.running = false
                emitLiveAudioError(t.message ?: "Microphone capture failed")
            }
        } finally {
            capture.recognizer.close()
        }
    }

    private fun processSpeechAudio(capture: LiveAudioCapture, pcm: ByteArray) {
        var sumSquares = 0.0
        var sampleCount = 0
        var index = 0
        while (index + 1 < pcm.size) {
            val unsignedSample = (pcm[index].toInt() and 0xFF) or
                ((pcm[index + 1].toInt() and 0xFF) shl 8)
            val sample = if (unsignedSample >= 0x8000) unsignedSample - 0x10000 else unsignedSample
            sumSquares += sample.toDouble() * sample
            sampleCount++
            index += 2
        }
        val level = if (sampleCount == 0) 0.0 else
            kotlin.math.sqrt(sumSquares / sampleCount) / 32768.0
        emitDeviceEvent("LiveAudioLevel", Arguments.createMap().apply {
            putDouble("level", level.coerceIn(0.0, 1.0))
        })
        val completed = capture.recognizer.acceptWaveForm(pcm, pcm.size)
        emitTranscript(
            capture,
            if (completed) capture.recognizer.result else capture.recognizer.partialResult,
            completed,
        )
    }

    private fun emitTranscript(capture: LiveAudioCapture, resultJson: String, isFinal: Boolean) {
        val key = if (isFinal) "text" else "partial"
        val text = JSONObject(resultJson).optString(key).trim()
        if (text.isEmpty()) {
            return
        }
        emitDeviceEvent("OnDeviceTranscript", Arguments.createMap().apply {
            putString("text", text)
            putInt("utteranceId", capture.utteranceId)
            putBoolean("isFinal", isFinal)
        })
        if (isFinal) {
            capture.finalSegments.add(text)
            capture.utteranceId += 1
        }
    }

    private fun loadSpeechModel(): Model {
        speechModel?.let { return it }
        synchronized(this) {
            speechModel?.let { return it }
            val modelName = "vosk-model-small-en-us-0.15"
            val modelRoot = File(reactContext.filesDir, "offline-speech")
            val modelDirectory = File(modelRoot, modelName)
            val readyMarker = File(modelRoot, "$modelName.ready")
            if (!readyMarker.isFile || !File(modelDirectory, "am/final.mdl").isFile) {
                modelRoot.deleteRecursively()
                check(modelRoot.mkdirs()) { "Could not prepare on-device speech model storage" }
                val rootPath = modelRoot.canonicalPath + File.separator
                ZipInputStream(reactContext.assets.open("$modelName.zip")).use { zip ->
                    var entry = zip.nextEntry
                    val buffer = ByteArray(16 * 1024)
                    while (entry != null) {
                        val outputFile = File(modelRoot, entry.name)
                        check(outputFile.canonicalPath.startsWith(rootPath)) {
                            "Invalid path in on-device speech model"
                        }
                        if (entry.isDirectory) {
                            check(outputFile.isDirectory || outputFile.mkdirs()) {
                                "Could not unpack on-device speech model"
                            }
                        } else {
                            outputFile.parentFile?.let { parent ->
                                check(parent.isDirectory || parent.mkdirs()) {
                                    "Could not unpack on-device speech model"
                                }
                            }
                            FileOutputStream(outputFile).use { output ->
                                var count = zip.read(buffer)
                                while (count >= 0) {
                                    if (count > 0) {
                                        output.write(buffer, 0, count)
                                    }
                                    count = zip.read(buffer)
                                }
                            }
                        }
                        zip.closeEntry()
                        entry = zip.nextEntry
                    }
                }
                check(File(modelDirectory, "am/final.mdl").isFile) {
                    "The embedded on-device speech model is incomplete"
                }
                readyMarker.writeText("vosk-model-small-en-us-0.15")
            }
            return Model(modelDirectory.absolutePath).also { speechModel = it }
        }
    }

    private fun transcribeMedicalAudioFile(audioPath: String): String {
        synchronized(liveCaptureLock) {
            check(liveCapture == null) { "Stop microphone recording before transcribing" }
        }
        val recording = File(audioPath).canonicalFile
        val cacheDirectory = reactContext.cacheDir.canonicalFile
        check(recording.path.startsWith(cacheDirectory.path + File.separator)) {
            "Recording must be in the app's private cache"
        }
        check(recording.isFile) { "The recording file no longer exists" }

        val audio = readPcm16Wav(recording)
        val filters = loadMelFilters()
        val vocabulary = loadMedAsrVocabulary()
        val modelFile = copyMedAsrModel()
        val environment = OrtEnvironment.getEnvironment()
        val options = OrtSession.SessionOptions()
        options.setIntraOpNumThreads(
            max(1, minOf(4, Runtime.getRuntime().availableProcessors())),
        )
        try {
            environment.createSession(modelFile.absolutePath, options).use { session ->
                val segments = ArrayList<String>()
                var start = 0
                while (start < audio.size) {
                    val end = minOf(audio.size, start + MEDASR_CHUNK_SAMPLES)
                    val chunk = audio.copyOfRange(start, end)
                    segments.add(runMedAsrChunk(chunk, filters, vocabulary, environment, session))
                    if (end == audio.size) {
                        break
                    }
                    start += MEDASR_CHUNK_STEP_SAMPLES
                }
                return mergeMedAsrSegments(segments)
            }
        } finally {
            options.close()
        }
    }

    private fun runMedAsrChunk(
        audio: FloatArray,
        filters: Array<SparseMelFilter>,
        vocabulary: List<String>,
        environment: OrtEnvironment,
        session: OrtSession,
    ): String {
        val featureFrames = computeMelFeatures(audio, filters)
        val frameCount = featureFrames.size / MEL_BIN_COUNT
        val featureBuffer = ByteBuffer
            .allocateDirect(featureFrames.size * 4)
            .order(ByteOrder.nativeOrder())
            .asFloatBuffer()
        featureBuffer.put(featureFrames)
        featureBuffer.rewind()
        OnnxTensor.createTensor(
            environment,
            featureBuffer,
            longArrayOf(1, frameCount.toLong(), MEL_BIN_COUNT.toLong()),
        ).use { inputFeatures ->
            val mask = Array(1) { BooleanArray(frameCount) { true } }
            OnnxTensor.createTensor(environment, mask).use { attentionMask ->
                session.run(
                    mapOf(
                        "input_features" to inputFeatures,
                        "attention_mask" to attentionMask,
                    ),
                ).use { result ->
                    val logitsTensor = result[0] as? OnnxTensor
                        ?: throw IllegalStateException("MedASR returned an invalid output")
                    return decodeMedAsr(logitsTensor, vocabulary)
                }
            }
        }
    }

    private fun mergeMedAsrSegments(segments: List<String>): String {
        val words = ArrayList<String>()
        for (segment in segments) {
            val nextWords = segment.split(Regex("\\s+")).filter { it.isNotBlank() }
            val maxOverlap = minOf(32, words.size, nextWords.size)
            var overlap = 0
            var overlapStart = 0
            for (count in maxOverlap downTo 2) {
                val latestStart = minOf(16, nextWords.size - count)
                for (start in 0..latestStart) {
                    val matches = (0 until count).all { offset ->
                        val previousWord = normalizeOverlapWord(words[words.size - count + offset])
                        val nextWord = normalizeOverlapWord(nextWords[start + offset])
                        previousWord.isNotEmpty() && previousWord == nextWord
                    }
                    if (matches) {
                        overlap = count
                        overlapStart = start
                        break
                    }
                }
                if (overlap > 0) {
                    break
                }
            }
            words.addAll(nextWords.drop(overlapStart + overlap))
        }
        return words.joinToString(" ")
            .replace(Regex("\\s+([.,:;?!-])"), "$1")
    }

    private fun normalizeOverlapWord(word: String): String =
        word.lowercase().filter { it.isLetterOrDigit() }

    private fun readPcm16Wav(file: File): FloatArray {
        RandomAccessFile(file, "r").use { input ->
            check(input.length() >= WAV_HEADER_SIZE) { "The recording is too short to transcribe" }
            val header = ByteArray(WAV_HEADER_SIZE)
            input.readFully(header)
            val headerText = String(header, Charsets.US_ASCII)
            check(headerText.startsWith("RIFF") && headerText.substring(8, 12) == "WAVE") {
                "The recording is not a valid WAV file"
            }
            val values = ByteBuffer.wrap(header).order(ByteOrder.LITTLE_ENDIAN)
            check(values.getShort(20).toInt() == 1) { "Only PCM recordings are supported" }
            check(values.getShort(22).toInt() == 1) { "Only mono recordings are supported" }
            check(values.getInt(24) == SAMPLE_RATE) { "Recording must be sampled at 16 kHz" }
            check(values.getShort(34).toInt() == 16) { "Only 16-bit recordings are supported" }
            check(headerText.substring(36, 40) == "data") { "The recording has an invalid WAV data chunk" }
            val dataLength = values.getInt(40)
            check(dataLength >= 0 && dataLength % 2 == 0) { "The WAV audio data is invalid" }
            check(input.length() >= WAV_HEADER_SIZE + dataLength) { "The WAV recording is incomplete" }
            check(dataLength >= MIN_AUDIO_SAMPLES * 2) {
                "Recording is too short to transcribe"
            }

            input.seek(WAV_HEADER_SIZE.toLong())
            val pcmBytes = ByteArray(dataLength)
            input.readFully(pcmBytes)
            val pcm = ByteBuffer.wrap(pcmBytes).order(ByteOrder.LITTLE_ENDIAN)
            return FloatArray(dataLength / 2) {
                pcm.short.toFloat() / 32768.0f
            }
        }
    }

    private fun loadMelFilters(): Array<SparseMelFilter> {
        melFilters?.let { return it }
        synchronized(this) {
            melFilters?.let { return it }
            val json = reactContext.assets.open("medasr/mel_filters.json")
                .bufferedReader(Charsets.UTF_8).use { it.readText() }
            val matrix = JSONArray(json)
            check(matrix.length() == FFT_SIZE / 2 + 1) {
                "MedASR mel filter file has an invalid frequency dimension"
            }
            val indices = Array(MEL_BIN_COUNT) { ArrayList<Int>() }
            val weights = Array(MEL_BIN_COUNT) { ArrayList<Double>() }
            for (frequency in 0 until matrix.length()) {
                val row = matrix.getJSONArray(frequency)
                check(row.length() == MEL_BIN_COUNT) {
                    "MedASR mel filter file has an invalid mel dimension"
                }
                for (mel in 0 until MEL_BIN_COUNT) {
                    val weight = row.getDouble(mel)
                    if (weight != 0.0) {
                        indices[mel].add(frequency)
                        weights[mel].add(weight)
                    }
                }
            }
            return Array(MEL_BIN_COUNT) { mel ->
                SparseMelFilter(indices[mel].toIntArray(), weights[mel].toDoubleArray())
            }.also { melFilters = it }
        }
    }

    private fun loadMedAsrVocabulary(): List<String> {
        val json = reactContext.assets.open("medasr/medasr_vocab.json")
            .bufferedReader(Charsets.UTF_8).use { it.readText() }
        val array = JSONArray(json)
        check(array.length() == MEDASR_VOCAB_SIZE) {
            "MedASR vocabulary has an invalid token count"
        }
        return List(array.length()) { array.getString(it) }
    }

    private fun copyMedAsrModel(): File {
        val modelDirectory = File(reactContext.filesDir, "medasr")
        val modelFile = File(modelDirectory, "medasr_int8.onnx")
        if (modelFile.isFile && modelFile.length() == MEDASR_MODEL_BYTES) {
            return modelFile
        }
        check(modelDirectory.isDirectory || modelDirectory.mkdirs()) {
            "Could not prepare MedASR model storage"
        }
        val temporaryFile = File(modelDirectory, "medasr_int8.onnx.tmp")
        try {
            reactContext.assets.open("medasr/medasr_int8.onnx").use { input ->
                FileOutputStream(temporaryFile).use { output -> input.copyTo(output) }
            }
            check(temporaryFile.length() == MEDASR_MODEL_BYTES) {
                "The bundled MedASR model is incomplete"
            }
            check(!modelFile.exists() || modelFile.delete()) {
                "Could not replace the previous MedASR model"
            }
            check(temporaryFile.renameTo(modelFile)) {
                "Could not finish preparing the MedASR model"
            }
            return modelFile
        } finally {
            temporaryFile.delete()
        }
    }

    private fun computeMelFeatures(
        audio: FloatArray,
        filters: Array<SparseMelFilter>,
    ): FloatArray {
        check(audio.size >= WINDOW_SIZE) { "Recording is too short to transcribe" }
        val frameCount = (audio.size - WINDOW_SIZE) / HOP_SIZE + 1
        val features = FloatArray(frameCount * MEL_BIN_COUNT)
        val hann = DoubleArray(WINDOW_SIZE) { index ->
            0.5 * (1.0 - cos(2.0 * Math.PI * index / (WINDOW_SIZE - 1)))
        }
        val bitReversal = IntArray(FFT_SIZE) { index ->
            var source = index
            var reversed = 0
            repeat(FFT_BITS) {
                reversed = (reversed shl 1) or (source and 1)
                source = source shr 1
            }
            reversed
        }
        val twiddleCos = Array(FFT_BITS) { DoubleArray(FFT_SIZE / 2) }
        val twiddleSin = Array(FFT_BITS) { DoubleArray(FFT_SIZE / 2) }
        var stageSize = 2
        for (stage in 0 until FFT_BITS) {
            val angle = -2.0 * Math.PI / stageSize
            for (index in 0 until stageSize / 2) {
                twiddleCos[stage][index] = cos(angle * index)
                twiddleSin[stage][index] = sin(angle * index)
            }
            stageSize *= 2
        }

        val paddedFrame = DoubleArray(FFT_SIZE)
        val real = DoubleArray(FFT_SIZE)
        val imaginary = DoubleArray(FFT_SIZE)
        val power = DoubleArray(FFT_SIZE / 2 + 1)
        for (frame in 0 until frameCount) {
            paddedFrame.fill(0.0)
            val start = frame * HOP_SIZE
            for (index in 0 until WINDOW_SIZE) {
                paddedFrame[index] = audio[start + index].toDouble() * hann[index]
            }
            imaginary.fill(0.0)
            for (index in 0 until FFT_SIZE) {
                real[bitReversal[index]] = paddedFrame[index]
            }

            var stage = 0
            stageSize = 2
            while (stageSize <= FFT_SIZE) {
                val halfSize = stageSize / 2
                for (group in 0 until FFT_SIZE step stageSize) {
                    for (index in 0 until halfSize) {
                        val even = group + index
                        val odd = even + halfSize
                        val transformedReal =
                            twiddleCos[stage][index] * real[odd] -
                                twiddleSin[stage][index] * imaginary[odd]
                        val transformedImaginary =
                            twiddleCos[stage][index] * imaginary[odd] +
                                twiddleSin[stage][index] * real[odd]
                        real[odd] = real[even] - transformedReal
                        imaginary[odd] = imaginary[even] - transformedImaginary
                        real[even] += transformedReal
                        imaginary[even] += transformedImaginary
                    }
                }
                stage++
                stageSize *= 2
            }

            for (frequency in power.indices) {
                power[frequency] =
                    real[frequency] * real[frequency] +
                        imaginary[frequency] * imaginary[frequency]
            }
            val frameOffset = frame * MEL_BIN_COUNT
            for (mel in filters.indices) {
                val filter = filters[mel]
                var sum = 0.0
                for (index in filter.indices.indices) {
                    val frequency = filter.indices[index]
                    sum += power[frequency] * filter.weights[index]
                }
                features[frameOffset + mel] = ln(max(sum, MEL_POWER_FLOOR)).toFloat()
            }
        }
        return features
    }

    private fun decodeMedAsr(
        logitsTensor: OnnxTensor,
        vocabulary: List<String>,
    ): String {
        val shape = logitsTensor.info.shape
        check(shape.size == 3 && shape[0] == 1L && shape[2] == vocabulary.size.toLong()) {
            "MedASR returned logits with an unsupported shape"
        }
        val logits = logitsTensor.floatBuffer
            ?: throw IllegalStateException("MedASR returned non-float logits")
        val timeSteps = shape[1].toInt()
        val vocabularySize = shape[2].toInt()
        val tokens = StringBuilder()
        var previousToken = -1
        for (time in 0 until timeSteps) {
            val offset = time * vocabularySize
            var bestToken = 0
            var bestValue = Float.NEGATIVE_INFINITY
            for (token in 0 until vocabularySize) {
                val value = logits.get(offset + token)
                if (value > bestValue) {
                    bestValue = value
                    bestToken = token
                }
            }
            if (bestToken != 0 && bestToken != previousToken) {
                tokens.append(vocabulary[bestToken])
            }
            previousToken = bestToken
        }

        var text = tokens.toString()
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
        text = text.replace(Regex("[ \\t]+"), " ")
        text = text.replace(Regex("\\s+([.,:;?!-])"), "$1")
        return text.trim()
    }

    private fun emitLiveAudioError(message: String) {
        val payload = Arguments.createMap().apply { putString("message", message) }
        emitDeviceEvent("LiveAudioError", payload)
    }

    private fun emitDeviceEvent(name: String, payload: com.facebook.react.bridge.WritableMap) {
        if (reactContext.hasActiveReactInstance()) {
            reactContext
                .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
                .emit(name, payload)
        }
    }

    private fun stopLiveCapture(): LiveAudioResult {
        val capture = synchronized(liveCaptureLock) {
            liveCapture.also { it?.running = false }
        } ?: throw IllegalStateException("No microphone recording is active")

        var failure: Throwable? = null
        var released = false
        try {
            if (capture.recorder.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
                capture.recorder.stop()
            }
            capture.thread?.join(3000)
            if (capture.thread?.isAlive == true) {
                capture.recorder.release()
                released = true
                capture.thread?.join(1000)
            }
            if (capture.thread?.isAlive == true) {
                throw IllegalStateException("Microphone capture did not stop")
            }
            writeWavHeader(capture.output, capture.bytesWritten)
            capture.output.fd.sync()
        } catch (t: Throwable) {
            failure = t
        } finally {
            if (!released) {
                capture.recorder.release()
            }
            capture.output.close()
            if (capture.thread?.isAlive != true) {
                synchronized(this) {
                    speechModel?.close()
                    speechModel = null
                }
            }
            synchronized(liveCaptureLock) {
                if (liveCapture === capture) {
                    liveCapture = null
                }
            }
        }
        failure?.let {
            throw it
        }
        return LiveAudioResult(capture.file.absolutePath, capture.finalSegments.joinToString(" "))
    }

    private fun writeWavHeader(output: RandomAccessFile, dataLength: Long) {
        output.seek(0)
        output.writeBytes("RIFF")
        writeLittleEndianInt(output, (36L + dataLength).toInt())
        output.writeBytes("WAVEfmt ")
        writeLittleEndianInt(output, 16)
        writeLittleEndianShort(output, 1)
        writeLittleEndianShort(output, 1)
        writeLittleEndianInt(output, 16000)
        writeLittleEndianInt(output, 32000)
        writeLittleEndianShort(output, 2)
        writeLittleEndianShort(output, 16)
        output.writeBytes("data")
        writeLittleEndianInt(output, dataLength.toInt())
        output.seek(44L + dataLength)
    }

    private fun writeLittleEndianInt(output: RandomAccessFile, value: Int) {
        output.write(value and 0xff)
        output.write((value shr 8) and 0xff)
        output.write((value shr 16) and 0xff)
        output.write((value shr 24) and 0xff)
    }

    private fun writeLittleEndianShort(output: RandomAccessFile, value: Int) {
        output.write(value and 0xff)
        output.write((value shr 8) and 0xff)
    }

    @ReactMethod
    fun exportToDownloads(jsonString: String, fileNamePrefix: String, promise: Promise) {
        scope.launch {
            val result = PdfExportManager.exportJsonToDownloads(
                context = reactContext,
                jsonString = jsonString,
                fileNamePrefix = fileNamePrefix,
            )
            withContext(Dispatchers.Main) {
                when (result) {
                    is PdfExportResult.Success -> {
                        val uriString = when {
                            result.uri != null -> result.uri.toString()
                            !result.filePath.isNullOrBlank() -> FileProvider.getUriForFile(
                                reactContext,
                                "${reactContext.packageName}.fileprovider",
                                File(result.filePath!!),
                            ).toString()
                            else -> ""
                        }
                        val map = Arguments.createMap().apply {
                            putString("uri", uriString)
                            putString("filePath", result.filePath ?: "")
                            putString("fileName", result.fileName)
                            putInt("pageCount", result.pageCount)
                            putDouble("sizeBytes", result.sizeBytes.toDouble())
                            putDouble("durationMs", result.durationMs.toDouble())
                        }
                        promise.resolve(map)
                    }
                    is PdfExportResult.Failure -> {
                        promise.reject("PDF_EXPORT_ERROR", result.message, result.cause)
                    }
                }
            }
        }
    }

    @ReactMethod
    fun exportToCache(jsonString: String, fileNamePrefix: String, promise: Promise) {
        scope.launch {
            val result = PdfExportManager.exportJsonToCache(
                context = reactContext,
                jsonString = jsonString,
                fileNamePrefix = fileNamePrefix,
            )
            withContext(Dispatchers.Main) {
                when (result) {
                    is PdfExportResult.Success -> {
                        val path = result.filePath
                        val contentUri = if (!path.isNullOrBlank()) {
                            FileProvider.getUriForFile(
                                reactContext,
                                "${reactContext.packageName}.fileprovider",
                                File(path),
                            ).toString()
                        } else {
                            result.uri?.toString() ?: ""
                        }
                        val map = Arguments.createMap().apply {
                            putString("uri", contentUri)
                            putString("filePath", path ?: "")
                            putString("fileName", result.fileName)
                            putInt("pageCount", result.pageCount)
                            putDouble("sizeBytes", result.sizeBytes.toDouble())
                            putDouble("durationMs", result.durationMs.toDouble())
                        }
                        promise.resolve(map)
                    }
                    is PdfExportResult.Failure -> {
                        promise.reject("PDF_EXPORT_ERROR", result.message, result.cause)
                    }
                }
            }
        }
    }

    @ReactMethod
    fun openPdf(targetUriOrPath: String, promise: Promise) {
        try {
            val uri = resolvePdfUri(targetUriOrPath)
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, "application/pdf")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            val activity = reactContext.currentActivity
            if (activity != null) {
                activity.startActivity(intent)
            } else {
                reactContext.startActivity(intent)
            }
            promise.resolve(true)
        } catch (_: ActivityNotFoundException) {
            promise.reject("NO_PDF_VIEWER", "No PDF viewer app installed on this device. Use Save, Print/Preview, or Share instead.")
        } catch (t: Throwable) {
            promise.reject("PDF_OPEN_ERROR", t.message ?: "Failed to open PDF", t)
        }
    }

    @ReactMethod
    fun sharePdf(targetUriOrPath: String, title: String, promise: Promise) {
        try {
            val uri = resolvePdfUri(targetUriOrPath)
            val send = Intent(Intent.ACTION_SEND).apply {
                type = "application/pdf"
                putExtra(Intent.EXTRA_STREAM, uri)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            val chooser = Intent.createChooser(send, title).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            val activity = reactContext.currentActivity
            if (activity != null) {
                activity.startActivity(chooser)
            } else {
                reactContext.startActivity(chooser)
            }
            promise.resolve(true)
        } catch (t: Throwable) {
            promise.reject("PDF_SHARE_ERROR", t.message ?: "Failed to share PDF", t)
        }
    }

    @ReactMethod
    fun printPdf(filePath: String, jobName: String, promise: Promise) {
        scope.launch(Dispatchers.Main) {
            try {
                val activity = reactContext.currentActivity
                if (activity == null) {
                    promise.reject("NO_ACTIVITY", "Cannot open system print preview without an active Activity.")
                    return@launch
                }
                val file = File(filePath)
                if (!file.exists()) {
                    promise.reject("FILE_MISSING", "PDF cache file not found at $filePath")
                    return@launch
                }
                val manager = activity.getSystemService(Context.PRINT_SERVICE) as PrintManager
                val adapter = object : PrintDocumentAdapter() {
                    override fun onLayout(
                        oldAttributes: PrintAttributes?,
                        newAttributes: PrintAttributes,
                        cancellationSignal: CancellationSignal?,
                        callback: LayoutResultCallback,
                        extras: Bundle?,
                    ) {
                        if (cancellationSignal?.isCanceled == true) {
                            callback.onLayoutCancelled()
                            return
                        }
                        val info = PrintDocumentInfo.Builder(file.name)
                            .setContentType(PrintDocumentInfo.CONTENT_TYPE_DOCUMENT)
                            .build()
                        callback.onLayoutFinished(info, true)
                    }

                    override fun onWrite(
                        pages: Array<out PageRange>?,
                        destination: ParcelFileDescriptor,
                        cancellationSignal: CancellationSignal?,
                        callback: WriteResultCallback,
                    ) {
                        try {
                            FileInputStream(file).use { input ->
                                FileOutputStream(destination.fileDescriptor).use { output ->
                                    input.copyTo(output)
                                }
                            }
                            if (cancellationSignal?.isCanceled == true) {
                                callback.onWriteCancelled()
                            } else {
                                callback.onWriteFinished(arrayOf(PageRange.ALL_PAGES))
                            }
                        } catch (t: Throwable) {
                            callback.onWriteFailed(t.message)
                        }
                    }
                }
                manager.print(jobName.ifBlank { file.nameWithoutExtension }, adapter, null)
                promise.resolve(true)
            } catch (t: Throwable) {
                promise.reject("PDF_PRINT_ERROR", t.message ?: "Print preview failed", t)
            }
        }
    }

    @ReactMethod
    fun uploadMultipartFile(
        urlString: String,
        filePath: String,
        fieldName: String,
        fileName: String,
        mimeType: String,
        timeoutMs: Double,
        promise: Promise,
    ) {
        scope.launch {
            var conn: HttpURLConnection? = null
            try {
                val cleaned = filePath.removePrefix("file://").trim()
                val file = File(cleaned)
                if (!file.exists() || !file.isFile) {
                    withContext(Dispatchers.Main) {
                        promise.reject("FILE_MISSING", "Audio file not found at $cleaned")
                    }
                    return@launch
                }

                val boundary = "----MedicScribeBoundary${UUID.randomUUID().toString().replace("-", "")}"
                val safeField = fieldName.replace("\"", "").ifBlank { "file" }
                val safeName = fileName.replace("\"", "").ifBlank { file.name }
                val safeMime = mimeType.ifBlank { "application/octet-stream" }

                val headerBytes = (
                    "--$boundary\r\n" +
                        "Content-Disposition: form-data; name=\"$safeField\"; filename=\"$safeName\"\r\n" +
                        "Content-Type: $safeMime\r\n\r\n"
                    ).toByteArray(Charsets.UTF_8)
                val footerBytes = "\r\n--$boundary--\r\n".toByteArray(Charsets.UTF_8)
                val totalLength = headerBytes.size.toLong() + file.length() + footerBytes.size.toLong()

                val readMs = timeoutMs.toInt().coerceAtLeast(5000)
                conn = (URL(urlString).openConnection() as HttpURLConnection).apply {
                    requestMethod = "POST"
                    doInput = true
                    doOutput = true
                    useCaches = false
                    connectTimeout = 5000
                    readTimeout = readMs
                    setRequestProperty("Content-Type", "multipart/form-data; boundary=$boundary")
                    setRequestProperty("Accept", "application/json")
                    setFixedLengthStreamingMode(totalLength)
                }

                conn.outputStream.use { out ->
                    out.write(headerBytes)
                    FileInputStream(file).use { input ->
                        val buffer = ByteArray(8192)
                        while (true) {
                            val read = input.read(buffer)
                            if (read <= 0) break
                            out.write(buffer, 0, read)
                        }
                    }
                    out.write(footerBytes)
                    out.flush()
                }

                val status = conn.responseCode
                val stream = if (status in 200..299) conn.inputStream else (conn.errorStream ?: conn.inputStream)
                val body = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() } ?: ""

                withContext(Dispatchers.Main) {
                    val map = Arguments.createMap().apply {
                        putInt("status", status)
                        putString("body", body)
                    }
                    promise.resolve(map)
                }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) {
                    promise.reject("UPLOAD_ERROR", t.message ?: t.javaClass.simpleName, t)
                }
            } finally {
                conn?.disconnect()
            }
        }
    }

    @ReactMethod
    fun deleteLocalFile(filePath: String, promise: Promise) {
        scope.launch {
            try {
                val cleaned = filePath.removePrefix("file://").trim()
                if (cleaned.isEmpty()) {
                    withContext(Dispatchers.Main) { promise.resolve(false) }
                    return@launch
                }
                val file = File(cleaned).canonicalFile
                val cacheRoot = reactContext.cacheDir.canonicalPath
                val filesRoot = reactContext.filesDir.canonicalPath
                val externalCacheRoot = reactContext.externalCacheDir?.canonicalPath
                val allowed = file.path.startsWith(cacheRoot) ||
                    file.path.startsWith(filesRoot) ||
                    (externalCacheRoot != null && file.path.startsWith(externalCacheRoot))
                val deleted = allowed && file.exists() && file.delete()
                withContext(Dispatchers.Main) { promise.resolve(deleted) }
            } catch (_: Throwable) {
                withContext(Dispatchers.Main) { promise.resolve(false) }
            }
        }
    }

    private fun resolvePdfUri(target: String): Uri {
        return if (target.startsWith("content://")) {
            Uri.parse(target)
        } else {
            val cleaned = target.removePrefix("file://")
            FileProvider.getUriForFile(
                reactContext,
                "${reactContext.packageName}.fileprovider",
                File(cleaned),
            )
        }
    }

    private companion object {
        const val SAMPLE_RATE = 16000
        const val WAV_HEADER_SIZE = 44
        const val MIN_AUDIO_SAMPLES = 400
        const val FFT_SIZE = 512
        const val FFT_BITS = 9
        const val WINDOW_SIZE = 400
        const val HOP_SIZE = 160
        const val MEL_BIN_COUNT = 128
        const val MEL_POWER_FLOOR = 1e-5
        const val MEDASR_VOCAB_SIZE = 512
        const val MEDASR_MODEL_BYTES = 106530816L
        const val MEDASR_CHUNK_SAMPLES = 30 * SAMPLE_RATE
        const val MEDASR_CHUNK_OVERLAP_SAMPLES = 2 * SAMPLE_RATE
        const val MEDASR_CHUNK_STEP_SAMPLES =
            MEDASR_CHUNK_SAMPLES - MEDASR_CHUNK_OVERLAP_SAMPLES
    }
}
