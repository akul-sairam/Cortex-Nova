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
import org.json.JSONObject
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
import java.util.zip.ZipInputStream
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID

class PdfExportModule(
    private val reactContext: ReactApplicationContext,
) : ReactContextBaseJavaModule(reactContext) {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val liveCaptureLock = Any()
    @Volatile private var liveCapture: LiveAudioCapture? = null
    @Volatile private var speechModel: Model? = null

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
}
