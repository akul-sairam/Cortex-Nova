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
import org.json.JSONArray
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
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
    @Volatile private var melFilters: Array<SparseMelFilter>? = null
    @Volatile private var medAsrVocabulary: List<String>? = null
    @Volatile private var medAsrDecoder: MedAsrCtcBeamDecoder? = null
    @Volatile private var fftTables: FftTables? = null

    private data class SparseMelFilter(val indices: IntArray, val weights: DoubleArray)

    private class FftTables(
        val hann: DoubleArray,
        val bitReversal: IntArray,
        val twiddleCos: Array<DoubleArray>,
        val twiddleSin: Array<DoubleArray>,
    )

    private class LiveAudioCapture(
        val recorder: AudioRecord,
        val output: RandomAccessFile,
        val file: File,
    ) {
        @Volatile var running = true
        @Volatile var bytesWritten = 0L
        var thread: Thread? = null
    }

    private data class LiveAudioResult(val audioPath: String)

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
            runCatching {
                if (it.recorder.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
                    it.recorder.stop()
                }
            }
            it.thread?.join(2000)
            runCatching {
                if (it.bytesWritten > 0L) {
                    writeWavHeader(it.output, it.bytesWritten)
                }
            }
            runCatching { it.recorder.release() }
            if (it.thread?.isAlive != true) {
                runCatching { it.output.close() }
            }
        }
        synchronized(liveCaptureLock) { liveCapture = null }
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

            val sampleRate = SAMPLE_RATE
            val minBufferSize = AudioRecord.getMinBufferSize(
                sampleRate,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
            )
            if (minBufferSize <= 0) {
                throw IllegalStateException("Android could not configure 16 kHz microphone capture")
            }
            val recorder = AudioRecord(
                MediaRecorder.AudioSource.VOICE_RECOGNITION,
                sampleRate,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                maxOf(minBufferSize * 2, 8192),
            )
            val file = File(reactContext.cacheDir, "live-${UUID.randomUUID()}.wav")
            if (recorder.state != AudioRecord.STATE_INITIALIZED) {
                recorder.release()
                throw IllegalStateException("Android microphone recorder failed to initialize")
            }

            var output: RandomAccessFile? = null
            try {
                val audioOutput = RandomAccessFile(file, "rw")
                output = audioOutput
                audioOutput.setLength(0)
                writeWavHeader(audioOutput, 0)
                val capture = LiveAudioCapture(recorder, audioOutput, file)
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
                output?.close()
                file.delete()
                throw t
            }
        }
    }

    private fun readLiveAudio(capture: LiveAudioCapture) {
        val buffer = ByteArray(4096)
        try {
            while (capture.running) {
                val count = capture.recorder.read(buffer, 0, buffer.size, AudioRecord.READ_BLOCKING)
                if (count > 0) {
                    capture.output.write(buffer, 0, count)
                    capture.bytesWritten += count
                    emitAudioLevel(buffer, count)
                } else if (capture.running) {
                    throw IllegalStateException("Android microphone read failed ($count)")
                }
            }
        } catch (t: Throwable) {
            if (capture.running) {
                capture.running = false
                emitLiveAudioError(t.message ?: "Microphone capture failed")
            }
        }
    }

    private fun emitAudioLevel(pcm: ByteArray, length: Int) {
        var sumSquares = 0.0
        var sampleCount = 0
        var index = 0
        while (index + 1 < length) {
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

        val rawAudio = readPcm16Wav(recording)
        val audio = MedAsrAudioPreprocessor.prepareAudio(rawAudio) ?: return ""
        val filters = loadMelFilters()
        val vocabulary = loadMedAsrVocabulary()
        val decoder = loadMedAsrDecoder(vocabulary)
        val modelFile = copyMedAsrModel()
        val chunks = MedAsrAudioPreprocessor.splitAudioOnPauses(
            audio = audio,
            maxChunkSamples = MEDASR_CHUNK_SAMPLES,
            overlapSamples = MEDASR_CHUNK_OVERLAP_SAMPLES,
        )
        val environment = OrtEnvironment.getEnvironment()
        val options = OrtSession.SessionOptions()
        options.setIntraOpNumThreads(
            max(1, minOf(4, Runtime.getRuntime().availableProcessors())),
        )
        try {
            environment.createSession(modelFile.absolutePath, options).use { session ->
                val segments = ArrayList<String>(chunks.size)
                for (chunk in chunks) {
                    if (chunk.size < WINDOW_SIZE) {
                        continue
                    }
                    segments.add(runMedAsrChunk(chunk, filters, vocabulary, decoder, environment, session))
                }
                return MedAsrAudioPreprocessor.mergeSegments(segments)
            }
        } finally {
            options.close()
        }
    }

    private fun runMedAsrChunk(
        audio: FloatArray,
        filters: Array<SparseMelFilter>,
        vocabulary: List<String>,
        decoder: MedAsrCtcBeamDecoder,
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
                    return decodeMedAsr(logitsTensor, vocabulary, decoder)
                }
            }
        }
    }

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
        medAsrVocabulary?.let { return it }
        synchronized(this) {
            medAsrVocabulary?.let { return it }
            val json = reactContext.assets.open("medasr/medasr_vocab.json")
                .bufferedReader(Charsets.UTF_8).use { it.readText() }
            val array = JSONArray(json)
            check(array.length() == MEDASR_VOCAB_SIZE) {
                "MedASR vocabulary has an invalid token count"
            }
            return List(array.length()) { array.getString(it) }
                .also { medAsrVocabulary = it }
        }
    }

    private fun loadMedAsrDecoder(vocabulary: List<String>): MedAsrCtcBeamDecoder {
        medAsrDecoder?.let { return it }
        synchronized(this) {
            medAsrDecoder?.let { return it }
            return MedAsrCtcBeamDecoder(vocabulary).also { medAsrDecoder = it }
        }
    }

    private fun getFftTables(): FftTables {
        fftTables?.let { return it }
        synchronized(this) {
            fftTables?.let { return it }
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
            return FftTables(hann, bitReversal, twiddleCos, twiddleSin)
                .also { fftTables = it }
        }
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
        val tables = getFftTables()
        val hann = tables.hann
        val bitReversal = tables.bitReversal
        val twiddleCos = tables.twiddleCos
        val twiddleSin = tables.twiddleSin
        val frameCount = (audio.size - WINDOW_SIZE) / HOP_SIZE + 1
        val features = FloatArray(frameCount * MEL_BIN_COUNT)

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
            var stageSize = 2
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
        decoder: MedAsrCtcBeamDecoder,
    ): String {
        val shape = logitsTensor.info.shape
        check(shape.size == 3 && shape[0] == 1L && shape[2] == vocabulary.size.toLong()) {
            "MedASR returned logits with an unsupported shape"
        }
        val logitsBuffer = logitsTensor.floatBuffer
            ?: throw IllegalStateException("MedASR returned non-float logits")
        val timeSteps = shape[1].toInt()
        val logits = FloatArray(logitsBuffer.remaining())
        logitsBuffer.duplicate().get(logits)
        return decoder.decode(logits, timeSteps)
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
            synchronized(liveCaptureLock) {
                if (liveCapture === capture) {
                    liveCapture = null
                }
            }
        }
        failure?.let {
            throw it
        }
        return LiveAudioResult(capture.file.absolutePath)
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
    fun printPdf(filePathOrUri: String, jobName: String, promise: Promise) {
        scope.launch(Dispatchers.Main) {
            try {
                val activity = reactContext.currentActivity
                if (activity == null) {
                    promise.reject("NO_ACTIVITY", "Cannot open system print preview without an active Activity.")
                    return@launch
                }
                val isContentUri = filePathOrUri.startsWith("content://")
                val targetUri = if (isContentUri) Uri.parse(filePathOrUri) else null
                val file = if (!isContentUri) File(filePathOrUri.removePrefix("file://")) else null
                if (!isContentUri && (file == null || !file.exists())) {
                    promise.reject("FILE_MISSING", "PDF file not found at $filePathOrUri")
                    return@launch
                }
                val displayName = file?.name ?: (jobName.ifBlank { "Handover" } + ".pdf")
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
                        val info = PrintDocumentInfo.Builder(displayName)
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
                            val inputStream = if (targetUri != null) {
                                reactContext.contentResolver.openInputStream(targetUri)
                                    ?: throw IllegalStateException("Could not open PDF URI for printing")
                            } else {
                                FileInputStream(file!!)
                            }
                            inputStream.use { input ->
                                FileOutputStream(destination.fileDescriptor).use { output ->
                                    val buffer = ByteArray(8192)
                                    while (true) {
                                        if (cancellationSignal?.isCanceled == true) {
                                            callback.onWriteCancelled()
                                            return
                                        }
                                        val read = input.read(buffer)
                                        if (read <= 0) break
                                        output.write(buffer, 0, read)
                                    }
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
                manager.print(jobName.ifBlank { displayName.removeSuffix(".pdf") }, adapter, null)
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
                val file = File(cleaned).canonicalFile
                val cacheRoot = reactContext.cacheDir.canonicalPath + File.separator
                val filesRoot = reactContext.filesDir.canonicalPath + File.separator
                val externalCacheRoot = reactContext.externalCacheDir?.canonicalPath?.plus(File.separator)
                val inAppStorage = file.path.startsWith(cacheRoot) ||
                    file.path.startsWith(filesRoot) ||
                    (externalCacheRoot != null && file.path.startsWith(externalCacheRoot))
                if (!inAppStorage || !file.exists() || !file.isFile) {
                    withContext(Dispatchers.Main) {
                        promise.reject("FILE_MISSING", "Audio file not found in app storage: $cleaned")
                    }
                    return@launch
                }

                val boundary = "----FieldToRecordBoundary${UUID.randomUUID().toString().replace("-", "")}"
                val safeField = fieldName.replace(Regex("[\"\r\n]"), "").ifBlank { "file" }
                val safeName = fileName.replace(Regex("[\"\r\n]"), "").ifBlank { file.name }
                val safeMime = mimeType.replace(Regex("[\r\n]"), "").ifBlank { "application/octet-stream" }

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
                val stream = if (status in 200..299) {
                    runCatching { conn.inputStream }.getOrNull()
                } else {
                    conn.errorStream ?: runCatching { conn.inputStream }.getOrNull()
                }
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
                val cacheRoot = reactContext.cacheDir.canonicalPath + File.separator
                val filesRoot = reactContext.filesDir.canonicalPath + File.separator
                val externalCacheRoot = reactContext.externalCacheDir?.canonicalPath?.plus(File.separator)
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
        const val SAMPLE_RATE = MedAsrAudioPreprocessor.SAMPLE_RATE
        const val WAV_HEADER_SIZE = 44
        const val MIN_AUDIO_SAMPLES = MedAsrAudioPreprocessor.MIN_AUDIO_SAMPLES
        const val FFT_SIZE = 512
        const val FFT_BITS = 9
        const val WINDOW_SIZE = 400
        const val HOP_SIZE = 160
        const val MEL_BIN_COUNT = 128
        const val MEL_POWER_FLOOR = 1e-5
        const val MEDASR_VOCAB_SIZE = 512
        const val MEDASR_MODEL_BYTES = 106530816L
        const val MEDASR_CHUNK_SAMPLES = MedAsrAudioPreprocessor.DEFAULT_MAX_CHUNK_SAMPLES
        const val MEDASR_CHUNK_OVERLAP_SAMPLES = MedAsrAudioPreprocessor.DEFAULT_OVERLAP_SAMPLES
    }
}
