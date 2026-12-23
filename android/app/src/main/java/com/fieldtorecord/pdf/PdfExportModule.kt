package com.fieldtorecord.pdf

import android.Manifest
import android.app.Activity
import android.app.KeyguardManager
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.Uri
import android.os.Bundle
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.print.PageRange
import android.print.PrintAttributes
import android.print.PrintDocumentAdapter
import android.print.PrintDocumentInfo
import android.print.PrintManager
import android.provider.Settings
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import com.facebook.react.bridge.ActivityEventListener
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.fieldtorecord.pdfexport.engine.PageSize
import com.fieldtorecord.pdfexport.engine.PdfConfig
import com.fieldtorecord.pdfexport.io.PdfExportManager
import com.fieldtorecord.pdfexport.io.PdfExportResult
import com.fieldtorecord.whisper.WhisperEngine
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
import java.security.MessageDigest
import java.util.UUID
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.ln
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.sin

class PdfExportModule(
    private val reactContext: ReactApplicationContext,
) : ReactContextBaseJavaModule(reactContext), ActivityEventListener {

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val liveCaptureLock = Any()
    private val medAsrSessionLock = Any()
    private val bundledWhisperModelLock = Any()
    private val networkLock = Any()
    @Volatile private var networkCallback: ConnectivityManager.NetworkCallback? = null
    @Volatile private var connectivityManager: ConnectivityManager? = null
    @Volatile private var lastNetworkSignature: String? = null
    private var networkMonitorCount = 0
    @Volatile private var pendingAuthPromise: Promise? = null
    @Volatile private var pendingWhisperImportPromise: Promise? = null
    @Volatile private var verifiedWhisperPath: String? = null
    @Volatile private var verifiedWhisperSha256: String? = null
    @Volatile private var whisperModelProvisioningError: String? = null
    @Volatile private var liveCapture: LiveAudioCapture? = null
    @Volatile private var melFilters: Array<SparseMelFilter>? = null
    @Volatile private var medAsrVocabulary: List<String>? = null
    @Volatile private var medAsrLexicon: LoadedMedLexicon? = null
    @Volatile private var medAsrDecoder: MedAsrCtcBeamDecoder? = null
    @Volatile private var medAsrDecoderTermsKey: String = ""
    @Volatile private var medAsrSession: OrtSession? = null
    @Volatile private var medAsrSessionOptions: OrtSession.SessionOptions? = null
    @Volatile private var sileroVad: SileroVadOnnx? = null
    private val whisperEngine = WhisperEngine()
    @Volatile private var medAsrModelVerified = false
    @Volatile private var medAsrCancelRequested = false
    @Volatile private var fftTables: FftTables? = null

    init {
        reactContext.addActivityEventListener(this)
        scope.launch { cleanupStaleCacheRecordings() }
    }

    private data class SparseMelFilter(val indices: IntArray, val weights: DoubleArray)

    private class WhisperModelStorageException(message: String) : Exception(message)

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
        @Volatile var paused = false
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
        pendingAuthPromise?.reject("MODULE_INVALIDATED", "App reloaded before authentication finished")
        pendingAuthPromise = null
        pendingWhisperImportPromise?.reject("MODULE_INVALIDATED", "App reloaded before model import finished")
        pendingWhisperImportPromise = null
        reactContext.removeActivityEventListener(this)
        synchronized(networkLock) { unregisterNetworkCallbackLocked() }
        medAsrCancelRequested = true
        releaseMedAsrSession()
        scope.cancel()
        super.invalidate()
    }

    override fun onNewIntent(intent: Intent) {
    }

    override fun onActivityResult(activity: Activity, requestCode: Int, resultCode: Int, data: Intent?) {
        if (requestCode == DEVICE_CREDENTIAL_REQUEST_CODE) {
            val authPromise = pendingAuthPromise ?: return
            pendingAuthPromise = null
            authPromise.resolve(resultCode == Activity.RESULT_OK)
            return
        }
        if (requestCode == WHISPER_IMPORT_REQUEST_CODE) {
            val importPromise = pendingWhisperImportPromise ?: return
            pendingWhisperImportPromise = null
            if (resultCode != Activity.RESULT_OK || data?.data == null) {
                importPromise.resolve(null)
                return
            }
            val uri = data.data!!
            scope.launch {
                copyAndVerifyWhisperModel(uri, importPromise)
            }
        }
    }

    private fun releaseMedAsrSession() {
        synchronized(medAsrSessionLock) {
            runCatching { medAsrSession?.close() }
            runCatching { medAsrSessionOptions?.close() }
            runCatching { sileroVad?.close() }
            runCatching { whisperEngine.close() }
            medAsrSession = null
            medAsrSessionOptions = null
            sileroVad = null
        }
    }

    private fun cleanupStaleCacheRecordings() {
        runCatching {
            val cutoff = System.currentTimeMillis() - STALE_RECORDING_MAX_AGE_MS
            val activeFile = synchronized(liveCaptureLock) { liveCapture?.file?.canonicalPath }
            reactContext.cacheDir.listFiles()?.forEach { file ->
                if (
                    file.isFile &&
                    file.name.startsWith("live-") &&
                    file.name.endsWith(".wav") &&
                    file.lastModified() < cutoff &&
                    file.canonicalPath != activeFile
                ) {
                    file.delete()
                }
            }
        }
    }

    @ReactMethod
    fun pauseLiveAudioCapture(promise: Promise) {
        val capture = synchronized(liveCaptureLock) { liveCapture }
        if (capture == null || !capture.running) {
            promise.reject("LIVE_AUDIO_PAUSE_ERROR", "No active recording to pause")
            return
        }
        capture.paused = true
        promise.resolve(true)
    }

    @ReactMethod
    fun resumeLiveAudioCapture(promise: Promise) {
        val capture = synchronized(liveCaptureLock) { liveCapture }
        if (capture == null || !capture.running) {
            promise.reject("LIVE_AUDIO_RESUME_ERROR", "No active recording to resume")
            return
        }
        capture.paused = false
        promise.resolve(true)
    }

    @ReactMethod
    fun cancelMedicalTranscription(promise: Promise) {
        medAsrCancelRequested = true
        promise.resolve(true)
    }

    @ReactMethod
    fun persistAudioFile(audioPath: String, targetId: String, promise: Promise) {
        scope.launch {
            try {
                val cleaned = audioPath.removePrefix("file://").trim()
                val source = File(cleaned).canonicalFile
                check(isInAllowedAudioStorage(source)) {
                    "Recording must be in app storage"
                }
                check(source.isFile) { "Recording file does not exist" }
                val audioDir = File(reactContext.filesDir, "audio")
                check(audioDir.isDirectory || audioDir.mkdirs()) {
                    "Could not create persistent audio directory"
                }
                val safeId = targetId.replace(Regex("[^A-Za-z0-9_-]"), "_").take(80)
                    .ifBlank { UUID.randomUUID().toString() }
                val dest = File(audioDir, "$safeId.wav")
                val digest = MessageDigest.getInstance("SHA-256")
                if (source.canonicalPath != dest.canonicalPath) {
                    val tmp = File(audioDir, "$safeId.wav.tmp")
                    try {
                        FileInputStream(source).use { input ->
                            FileOutputStream(tmp).use { output ->
                                val buf = ByteArray(16384)
                                while (true) {
                                    val read = input.read(buf)
                                    if (read <= 0) break
                                    digest.update(buf, 0, read)
                                    output.write(buf, 0, read)
                                }
                            }
                        }
                        if (dest.exists()) {
                            dest.delete()
                        }
                        check(tmp.renameTo(dest)) { "Could not save audio copy" }
                    } finally {
                        tmp.delete()
                    }
                } else {
                    FileInputStream(source).use { input ->
                        val buf = ByteArray(16384)
                        while (true) {
                            val read = input.read(buf)
                            if (read <= 0) break
                            digest.update(buf, 0, read)
                        }
                    }
                }
                val shaHex = digest.digest().joinToString("") { "%02x".format(it) }
                withContext(Dispatchers.Main) {
                    promise.resolve(Arguments.createMap().apply {
                        putString("audioPath", dest.absolutePath)
                        putString("audioSha256", shaHex)
                        putDouble("sizeBytes", dest.length().toDouble())
                    })
                }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) {
                    promise.reject("AUDIO_PERSIST_ERROR", t.message ?: "Could not persist audio file", t)
                }
            }
        }
    }

    @ReactMethod
    fun startLiveAudioCapture(promise: Promise) {
        startLiveAudioCaptureWithSource("VOICE_RECOGNITION", promise)
    }

    @ReactMethod
    fun startLiveAudioCaptureWithSource(audioSourceMode: String, promise: Promise) {
        scope.launch {
            try {
                val path = startLiveCapture(audioSourceMode)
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
                val detailed = transcribeMedicalAudioFileDetailed(audioPath)
                withContext(Dispatchers.Main) {
                    promise.resolve(detailed.text)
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

    @ReactMethod
    fun transcribeMedicalAudioDetailed(audioPath: String, promise: Promise) {
        transcribeMedicalAudioDetailedWithOptions(audioPath, null, promise)
    }

    @ReactMethod
    fun getAsrEngineStatus(promise: Promise) {
        scope.launch {
            try {
                val whisperFile = findWhisperModelFile()
                val medAsrPresent = runCatching {
                    reactContext.assets.list("medasr")?.contains("medasr_int8.onnx") == true
                }.getOrDefault(false)
                val whisperSha = whisperFile?.let { file ->
                    if (verifiedWhisperPath == file.absolutePath && verifiedWhisperSha256 != null) {
                        verifiedWhisperSha256
                    } else {
                        computeFileSha256(file).also {
                            verifiedWhisperPath = file.absolutePath
                            verifiedWhisperSha256 = it
                        }
                    }
                } ?: ""
                val shaVerified = whisperFile != null &&
                    whisperFile.length() == WHISPER_SMALL_MODEL_BYTES &&
                    whisperSha.equals(WHISPER_SMALL_MODEL_SHA256, ignoreCase = true)
                val location = when {
                    whisperFile == null -> ""
                    whisperFile.absolutePath.startsWith(reactContext.filesDir.absolutePath) -> "internal"
                    else -> "external"
                }
                val whisperReady = WhisperEngine.nativeLoaded && whisperFile != null
                withContext(Dispatchers.Main) {
                    promise.resolve(Arguments.createMap().apply {
                        putBoolean("whisperNativeLoaded", WhisperEngine.nativeLoaded)
                        putBoolean("whisperModelPresent", whisperFile != null)
                        putString("whisperModelName", whisperFile?.name ?: "")
                        putDouble("whisperModelBytes", (whisperFile?.length() ?: 0L).toDouble())
                        putString("whisperSha256", whisperSha)
                        putBoolean("whisperSha256Verified", shaVerified)
                        putString("whisperLocation", location)
                        putString("whisperModelError", whisperModelProvisioningError ?: "")
                        putBoolean("medAsrReady", medAsrPresent)
                        putString("activeDefaultEngine", if (whisperReady) "WHISPER" else "MEDASR")
                    })
                }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) {
                    promise.reject("ASR_STATUS_ERROR", t.message ?: "Could not check ASR status", t)
                }
            }
        }
    }

    @ReactMethod
    fun importWhisperModel(promise: Promise) {
        scope.launch(Dispatchers.Main) {
            val activity = reactContext.currentActivity
            if (activity == null) {
                promise.reject("NO_ACTIVITY", "Cannot open file picker without an active Activity.")
                return@launch
            }
            if (pendingWhisperImportPromise != null) {
                promise.reject("BUSY", "A model import is already in progress.")
                return@launch
            }
            val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
                addCategory(Intent.CATEGORY_OPENABLE)
                type = "*/*"
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            pendingWhisperImportPromise = promise
            try {
                activity.startActivityForResult(intent, WHISPER_IMPORT_REQUEST_CODE)
            } catch (t: Throwable) {
                pendingWhisperImportPromise = null
                promise.reject("PICKER_ERROR", t.message ?: "Could not open system file picker.", t)
            }
        }
    }

    private suspend fun copyAndVerifyWhisperModel(uri: Uri, promise: Promise) {
        val modelDir = File(reactContext.filesDir, "whisper")
        val targetFile = File(modelDir, WhisperEngine.DEFAULT_MODEL_FILENAME)
        val tmpFile = File(modelDir, "${WhisperEngine.DEFAULT_MODEL_FILENAME}.tmp")
        try {
            check(modelDir.isDirectory || modelDir.mkdirs()) {
                "Could not create private Whisper model directory."
            }

            // Query declared file size if the document provider exposes it.
            val declaredSize: Long = runCatching {
                reactContext.contentResolver.query(
                    uri,
                    arrayOf(android.provider.OpenableColumns.SIZE),
                    null,
                    null,
                    null,
                )?.use { cursor ->
                    if (cursor.moveToFirst() && !cursor.isNull(0)) cursor.getLong(0) else -1L
                } ?: -1L
            }.getOrDefault(-1L)

            if (declaredSize > 0L && declaredSize != WHISPER_SMALL_MODEL_BYTES) {
                val gotMb = "%.1f".format(declaredSize / 1048576.0)
                val expMb = "%.1f".format(WHISPER_SMALL_MODEL_BYTES / 1048576.0)
                throw IllegalArgumentException(
                    "Wrong file selected ($gotMb MB). Expected ggml-small.en-q5_1.bin ($expMb MB / $WHISPER_SMALL_MODEL_BYTES bytes).",
                )
            }

            val requiredBytes = WHISPER_SMALL_MODEL_BYTES + WHISPER_FREE_SPACE_MARGIN_BYTES
            val freeBytes = modelDir.usableSpace
            if (freeBytes < requiredBytes) {
                val needMb = "%.0f".format(requiredBytes / 1048576.0)
                val availMb = "%.0f".format(freeBytes / 1048576.0)
                throw IllegalStateException(
                    "Insufficient storage space: need ~$needMb MB free, only $availMb MB available.",
                )
            }

            val digest = MessageDigest.getInstance("SHA-256")
            var totalCopied = 0L
            var lastEmittedPct = -1
            val expectedTotal = WHISPER_SMALL_MODEL_BYTES

            emitDeviceEvent("WhisperImportProgress", Arguments.createMap().apply {
                putDouble("bytesCopied", 0.0)
                putDouble("totalBytes", expectedTotal.toDouble())
                putDouble("fraction", 0.0)
            })

            val inputStream = reactContext.contentResolver.openInputStream(uri)
                ?: throw IllegalStateException("Could not read the selected file.")
            inputStream.use { input ->
                FileOutputStream(tmpFile).use { output ->
                    val buffer = ByteArray(65536)
                    while (true) {
                        val read = input.read(buffer)
                        if (read <= 0) break
                        totalCopied += read
                        if (totalCopied > WHISPER_SMALL_MODEL_BYTES + 1024L * 1024L) {
                            throw IllegalArgumentException(
                                "Selected file is larger than ggml-small.en-q5_1.bin (181.3 MB). Import aborted.",
                            )
                        }
                        digest.update(buffer, 0, read)
                        output.write(buffer, 0, read)
                        val pct = ((totalCopied * 100L) / expectedTotal).toInt().coerceIn(0, 100)
                        if (pct >= lastEmittedPct + 2 || totalCopied == expectedTotal) {
                            lastEmittedPct = pct
                            emitDeviceEvent("WhisperImportProgress", Arguments.createMap().apply {
                                putDouble("bytesCopied", totalCopied.toDouble())
                                putDouble("totalBytes", expectedTotal.toDouble())
                                putDouble("fraction", (totalCopied.toDouble() / expectedTotal.toDouble()).coerceIn(0.0, 1.0))
                            })
                        }
                    }
                    output.fd.sync()
                }
            }

            if (totalCopied != WHISPER_SMALL_MODEL_BYTES) {
                val gotMb = "%.2f".format(totalCopied / 1048576.0)
                throw IllegalArgumentException(
                    "File size mismatch: copied $gotMb MB ($totalCopied bytes), expected $WHISPER_SMALL_MODEL_BYTES bytes.",
                )
            }

            val actualSha = digest.digest().joinToString("") { "%02x".format(it) }.uppercase()
            if (actualSha != WHISPER_SMALL_MODEL_SHA256) {
                throw IllegalStateException(
                    "SHA-256 verification failed. The file may be corrupted or not ggml-small.en-q5_1.bin.\nGot: ${actualSha.take(16)}…",
                )
            }

            synchronized(medAsrSessionLock) {
                runCatching { whisperEngine.close() }
                if (targetFile.exists()) {
                    check(targetFile.delete()) { "Could not replace existing Whisper model file." }
                }
                check(tmpFile.renameTo(targetFile)) { "Could not finalize Whisper model import." }
                verifiedWhisperPath = targetFile.absolutePath
                verifiedWhisperSha256 = actualSha
            }

            withContext(Dispatchers.Main) {
                promise.resolve(Arguments.createMap().apply {
                    putString("modelName", targetFile.name)
                    putDouble("modelBytes", totalCopied.toDouble())
                    putString("sha256", actualSha)
                    putBoolean("verified", true)
                    putString("modelPath", targetFile.absolutePath)
                })
            }
        } catch (t: Throwable) {
            runCatching { tmpFile.delete() }
            withContext(Dispatchers.Main) {
                promise.reject("WHISPER_IMPORT_ERROR", t.message ?: "Failed to import Whisper model.", t)
            }
        }
    }

    @ReactMethod
    fun removeWhisperModel(promise: Promise) {
        scope.launch {
            try {
                var freedBytes = 0L
                var removedAny = false
                synchronized(medAsrSessionLock) {
                    runCatching { whisperEngine.close() }
                    val dirs = listOfNotNull(
                        File(reactContext.filesDir, "whisper"),
                        reactContext.getExternalFilesDir("whisper"),
                    )
                    for (dir in dirs) {
                        if (!dir.isDirectory) continue
                        dir.listFiles()?.forEach { file ->
                            if (file.isFile && (file.name.endsWith(".bin") || file.name.endsWith(".tmp"))) {
                                val size = file.length()
                                if (file.delete()) {
                                    freedBytes += size
                                    removedAny = true
                                }
                            }
                        }
                    }
                    verifiedWhisperPath = null
                    verifiedWhisperSha256 = null
                }
                withContext(Dispatchers.Main) {
                    promise.resolve(Arguments.createMap().apply {
                        putBoolean("removed", removedAny)
                        putDouble("freedBytes", freedBytes.toDouble())
                    })
                }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) {
                    promise.reject("WHISPER_REMOVE_ERROR", t.message ?: "Could not remove Whisper model.", t)
                }
            }
        }
    }

    @ReactMethod
    fun transcribeMedicalAudioDetailedWithOptions(
        audioPath: String,
        customTermsArray: ReadableArray?,
        promise: Promise,
    ) {
        transcribeMedicalAudioWithEngine(audioPath, customTermsArray, "AUTO", promise)
    }

    @ReactMethod
    fun transcribeMedicalAudioWithEngine(
        audioPath: String,
        customTermsArray: ReadableArray?,
        engineMode: String,
        promise: Promise,
    ) {
        val customTerms = if (customTermsArray == null) {
            emptyList()
        } else {
            buildList {
                for (i in 0 until customTermsArray.size()) {
                    val value = customTermsArray.getString(i)?.trim()
                    if (!value.isNullOrEmpty()) add(value)
                }
            }
        }
        scope.launch {
            try {
                val detailed = transcribeMedicalAudioFileDetailed(audioPath, customTerms, engineMode)
                val nBestArr = Arguments.createArray()
                for (alt in detailed.nBest) {
                    nBestArr.pushMap(Arguments.createMap().apply {
                        putString("text", alt.text)
                        putDouble("score", alt.score)
                        putDouble("scoreGap", alt.scoreGap)
                    })
                }
                val uncertainArr = Arguments.createArray()
                for (span in detailed.uncertainWords) {
                    val altList = Arguments.createArray()
                    for (candidate in span.alternatives) {
                        altList.pushString(candidate)
                    }
                    uncertainArr.pushMap(Arguments.createMap().apply {
                        putString("word", span.word)
                        putInt("start", span.start)
                        putInt("end", span.end)
                        putArray("alternatives", altList)
                        putDouble("confidence", span.confidence)
                    })
                }
                val dspMap = detailed.dspMetrics?.let { dsp ->
                    val segs = Arguments.createArray()
                    for (seg in dsp.filteredSegments) {
                        segs.pushMap(Arguments.createMap().apply {
                            putDouble("startS", seg.startS)
                            putDouble("endS", seg.endS)
                            putString("reason", seg.reason)
                            putDouble("rms", seg.rms.toDouble())
                            putDouble("peakRatio", seg.peakRatio.toDouble())
                        })
                    }
                    Arguments.createMap().apply {
                        putDouble("snrBeforeDb", dsp.snrBeforeDb)
                        putDouble("snrAfterDb", dsp.snrAfterDb)
                        putDouble("snrGainDb", dsp.snrGainDb)
                        putDouble("rawDurationS", dsp.rawDurationS)
                        putDouble("keptDurationS", dsp.keptDurationS)
                        putDouble("filteredDurationS", dsp.filteredDurationS)
                        putArray("filteredSegments", segs)
                    }
                }
                val vadMap = detailed.vadMetrics?.let { vad ->
                    Arguments.createMap().apply {
                        putDouble("rawDurationS", vad.rawDurationS)
                        putDouble("speechDurationS", vad.speechDurationS)
                        putDouble("trimmedSilenceS", vad.trimmedSilenceS)
                        putInt("segmentCount", vad.segmentCount)
                        putString("backend", vad.backend)
                    }
                }
                withContext(Dispatchers.Main) {
                    promise.resolve(Arguments.createMap().apply {
                        putString("text", detailed.text)
                        putArray("nBest", nBestArr)
                        putArray("uncertainWords", uncertainArr)
                        if (dspMap != null) {
                            putMap("dspMetrics", dspMap)
                        }
                        if (vadMap != null) {
                            putMap("vadMetrics", vadMap)
                        }
                        putString("engineUsed", detailed.engineUsed)
                    })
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

    private fun resolveAudioSource(mode: String): Int = when (mode.trim().uppercase()) {
        "MIC" -> MediaRecorder.AudioSource.MIC
        "UNPROCESSED" -> if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.N) {
            MediaRecorder.AudioSource.UNPROCESSED
        } else {
            MediaRecorder.AudioSource.VOICE_RECOGNITION
        }
        else -> MediaRecorder.AudioSource.VOICE_RECOGNITION
    }

    private fun startLiveCapture(audioSourceMode: String = "VOICE_RECOGNITION"): String {
        val granted = ContextCompat.checkSelfPermission(
            reactContext,
            Manifest.permission.RECORD_AUDIO,
        ) == PackageManager.PERMISSION_GRANTED
        check(granted) { "Microphone permission (RECORD_AUDIO) is not granted" }
        check(reactContext.cacheDir.usableSpace >= MIN_FREE_DISK_BYTES) {
            "Insufficient free storage to record audio (need at least 5 MB)"
        }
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
            val preferredSource = resolveAudioSource(audioSourceMode)
            val bufferSize = maxOf(minBufferSize * 2, 8192)
            var recorder = AudioRecord(
                preferredSource,
                sampleRate,
                AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,
                bufferSize,
            )
            // Graceful hardware fallback if UNPROCESSED or MIC fails to initialize on device.
            if (recorder.state != AudioRecord.STATE_INITIALIZED && preferredSource != MediaRecorder.AudioSource.VOICE_RECOGNITION) {
                recorder.release()
                recorder = AudioRecord(
                    MediaRecorder.AudioSource.VOICE_RECOGNITION,
                    sampleRate,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    bufferSize,
                )
            }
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
                    if (capture.paused) {
                        continue
                    }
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
        var clipping = false
        var index = 0
        while (index + 1 < length) {
            val unsignedSample = (pcm[index].toInt() and 0xFF) or
                ((pcm[index + 1].toInt() and 0xFF) shl 8)
            val sample = if (unsignedSample >= 0x8000) unsignedSample - 0x10000 else unsignedSample
            if (abs(sample) >= 32400) {
                clipping = true
            }
            sumSquares += sample.toDouble() * sample
            sampleCount++
            index += 2
        }
        val rms = if (sampleCount == 0) 0.0 else
            kotlin.math.sqrt(sumSquares / sampleCount) / 32768.0
        val db = if (rms <= 1e-6) -96.0 else (20.0 * log10(rms)).coerceIn(-96.0, 0.0)
        emitDeviceEvent("LiveAudioLevel", Arguments.createMap().apply {
            putDouble("level", rms.coerceIn(0.0, 1.0))
            putDouble("db", db)
            putBoolean("clipping", clipping)
        })
    }

    private fun isInAllowedAudioStorage(file: File): Boolean {
        val cacheRoot = reactContext.cacheDir.canonicalPath + File.separator
        val filesRoot = reactContext.filesDir.canonicalPath + File.separator
        val externalCacheRoot = reactContext.externalCacheDir?.canonicalPath?.plus(File.separator)
        return file.path.startsWith(cacheRoot) ||
            file.path.startsWith(filesRoot) ||
            (externalCacheRoot != null && file.path.startsWith(externalCacheRoot))
    }

    private fun findWhisperModelFile(): File? {
        val bundledModel = try {
            ensureBundledWhisperModel()
        } catch (e: WhisperModelStorageException) {
            whisperModelProvisioningError = e.message
            return null
        }
        val candidateDirs = listOfNotNull(
            File(reactContext.filesDir, "whisper"),
            reactContext.getExternalFilesDir("whisper"),
            File("/sdcard/Download/cortex_models"),
        )
        for (dir in candidateDirs) {
            for (name in WhisperEngine.FALLBACK_MODEL_FILENAMES) {
                val f = File(dir, name)
                if (f.isFile && f.length() > 10_000_000L && f.canRead()) {
                    return f
                }
            }
        }
        return bundledModel
    }

    private fun ensureBundledWhisperModel(): File {
        val modelDir = File(reactContext.filesDir, "whisper")
        val targetFile = File(modelDir, WhisperEngine.DEFAULT_MODEL_FILENAME)
        synchronized(bundledWhisperModelLock) {
            if (targetFile.isFile && targetFile.length() == WHISPER_SMALL_MODEL_BYTES) {
                val sha256 = if (
                    verifiedWhisperPath == targetFile.absolutePath &&
                    verifiedWhisperSha256 != null
                ) {
                    verifiedWhisperSha256!!
                } else {
                    computeFileSha256(targetFile).also {
                        verifiedWhisperPath = targetFile.absolutePath
                        verifiedWhisperSha256 = it
                    }
                }
                if (sha256.equals(WHISPER_SMALL_MODEL_SHA256, ignoreCase = true)) {
                    whisperModelProvisioningError = null
                    return targetFile
                }
            }

            check(modelDir.isDirectory || modelDir.mkdirs()) {
                "Could not create private Whisper model directory."
            }
            val tmpFile = File(modelDir, "${WhisperEngine.DEFAULT_MODEL_FILENAME}.tmp")
            try {
                check(!tmpFile.exists() || tmpFile.delete()) {
                    "Could not remove an incomplete Whisper model copy."
                }
                if (targetFile.exists()) {
                    check(targetFile.delete()) { "Could not replace the invalid Whisper model copy." }
                }
                if (
                    modelDir.usableSpace <
                    WHISPER_SMALL_MODEL_BYTES + WHISPER_FREE_SPACE_MARGIN_BYTES
                ) {
                    throw WhisperModelStorageException(
                        "Insufficient storage space to prepare the bundled Whisper model (~213 MB required).",
                    )
                }
                val digest = MessageDigest.getInstance("SHA-256")
                var totalCopied = 0L
                reactContext.assets.open(WHISPER_MODEL_ASSET_PATH).use { input ->
                    FileOutputStream(tmpFile).use { output ->
                        val buffer = ByteArray(65536)
                        while (true) {
                            val read = input.read(buffer)
                            if (read < 0) break
                            totalCopied += read
                            check(totalCopied <= WHISPER_SMALL_MODEL_BYTES) {
                                "Bundled Whisper model is larger than expected."
                            }
                            digest.update(buffer, 0, read)
                            output.write(buffer, 0, read)
                        }
                        output.fd.sync()
                    }
                }
                check(totalCopied == WHISPER_SMALL_MODEL_BYTES) {
                    "Bundled Whisper model size mismatch: expected $WHISPER_SMALL_MODEL_BYTES bytes, got $totalCopied."
                }
                val actualSha = digest.digest().joinToString("") { "%02x".format(it) }
                check(actualSha.equals(WHISPER_SMALL_MODEL_SHA256, ignoreCase = true)) {
                    "Bundled Whisper model failed SHA-256 verification."
                }

                check(tmpFile.renameTo(targetFile)) { "Could not finalize the bundled Whisper model copy." }
                verifiedWhisperPath = targetFile.absolutePath
                verifiedWhisperSha256 = actualSha
                whisperModelProvisioningError = null
                return targetFile
            } finally {
                tmpFile.delete()
            }
        }
    }

    private fun transcribeMedicalAudioFileDetailed(
        audioPath: String,
        customTerms: List<String> = emptyList(),
        engineMode: String = "AUTO",
    ): MedAsrDecodeResult {
        synchronized(liveCaptureLock) {
            check(liveCapture == null) { "Stop microphone recording before transcribing" }
        }
        medAsrCancelRequested = false
        val recording = File(audioPath.removePrefix("file://").trim()).canonicalFile
        check(isInAllowedAudioStorage(recording)) {
            "Recording must be in the app's private storage"
        }
        check(recording.isFile) { "The recording file no longer exists" }

        val rawAudio = readPcm16Wav(recording)
        val conditioned = MedAsrAudioPreprocessor.prepareAudio(rawAudio)
            ?: return MedAsrDecodeResult("", emptyList(), emptyList())
        // Pure-Kotlin 0 KB spectral denoiser + narrowband siren gate + soft proximity expander.
        val dspResult = MedAsrDenoiser.process(conditioned)
        val audio = MedAsrAudioPreprocessor.applyGentleProximityGate(dspResult.audio)
        val filters = loadMelFilters()
        val vocabulary = loadMedAsrVocabulary()
        val lexicon = loadMedAsrLexicon()
        val environment = OrtEnvironment.getEnvironment()

        // Prefer Silero VAD v5 for speech gating & natural-boundary chunking; fallback cleanly to pause splitter.
        var vadMetrics: VadMetrics? = null
        val chunks: List<FloatArray> = synchronized(medAsrSessionLock) {
            val vadRunner = runCatching { getOrCreateSileroVad(environment) }.getOrNull()
            if (vadRunner != null) {
                val segResult = runCatching {
                    SileroVadSegmenter(
                        vad = vadRunner,
                        sampleRate = SAMPLE_RATE,
                        maxChunkSamples = MEDASR_VAD_MAX_CHUNK_SAMPLES,
                    ).segment(audio)
                }.getOrNull()
                if (segResult != null) {
                    vadMetrics = segResult.metrics
                    if (segResult.chunks.isNotEmpty()) {
                        segResult.chunks
                    } else {
                        // Guard against very soft speech being completely dropped by VAD on quiet mics.
                        MedAsrAudioPreprocessor.splitAudioOnPauses(
                            audio = audio,
                            maxChunkSamples = MEDASR_CHUNK_SAMPLES,
                            overlapSamples = MEDASR_CHUNK_OVERLAP_SAMPLES,
                        )
                    }
                } else {
                    MedAsrAudioPreprocessor.splitAudioOnPauses(
                        audio = audio,
                        maxChunkSamples = MEDASR_CHUNK_SAMPLES,
                        overlapSamples = MEDASR_CHUNK_OVERLAP_SAMPLES,
                    )
                }
            } else {
                MedAsrAudioPreprocessor.splitAudioOnPauses(
                    audio = audio,
                    maxChunkSamples = MEDASR_CHUNK_SAMPLES,
                    overlapSamples = MEDASR_CHUNK_OVERLAP_SAMPLES,
                )
            }
        }
        // Release Silero VAD immediately after segmentation so peak RAM stays minimal.
        synchronized(medAsrSessionLock) {
            runCatching { sileroVad?.close() }
            sileroVad = null
        }

        // Branch B: On-device Whisper small.en (GGML Q5_1 via whisper.cpp) with EMS initial_prompt.
        // In AUTO mode, Option 3 runs sequential two-pass: Whisper Pass 1 -> whisper_free() ->
        // targeted MedASR Pass 2 on flagged clinical/empty chunks -> close ONNX session.
        val normalizedMode = engineMode.trim().uppercase()
        val whisperFile = if (normalizedMode == "MEDASR") null else findWhisperModelFile()
        if (whisperFile != null && WhisperEngine.nativeLoaded) {
            val promptTerms = ArrayList<String>()
            if (lexicon != null) {
                promptTerms.addAll(lexicon.displayNames.values)
                promptTerms.addAll(lexicon.generics)
            }
            val initialPrompt = WhisperEngine.buildEmsInitialPrompt(promptTerms, customTerms)
            val totalChunks = max(1, chunks.size)
            val whisperSegments = ArrayList<String>(chunks.size)
            val verifyIndices = ArrayList<Int>()
            var whisperSucceeded = false

            synchronized(medAsrSessionLock) {
                if (whisperEngine.loadModel(whisperFile)) {
                    whisperSucceeded = true
                    try {
                        for ((index, chunk) in chunks.withIndex()) {
                            if (medAsrCancelRequested) {
                                throw IllegalStateException("Transcription cancelled by user")
                            }
                            var rawText = ""
                            if (chunk.size >= WINDOW_SIZE) {
                                val leveled = MedAsrAudioPreprocessor.normalizeChunkAudio(chunk)
                                rawText = whisperEngine.transcribe(leveled, initialPrompt)
                            }
                            whisperSegments.add(rawText)
                            if (
                                normalizedMode == "AUTO" &&
                                TwoPassEnsembleHelper.shouldVerifyChunkWithMedAsr(rawText, chunk.size, SAMPLE_RATE)
                            ) {
                                verifyIndices.add(index)
                            }
                            emitDeviceEvent("MedAsrProgress", Arguments.createMap().apply {
                                putInt("chunkIndex", index + 1)
                                putInt("totalChunks", totalChunks)
                                putDouble("fraction", (index + 1).toDouble() / totalChunks.toDouble())
                            })
                        }
                    } finally {
                        // Free Whisper context BEFORE Pass-2 MedASR loads (peak RAM = max, never sum).
                        runCatching { whisperEngine.close() }
                    }
                }
            }

            if (whisperSucceeded) {
                val finalSegments = whisperSegments.toMutableList()
                val alternateTexts = ArrayList<String>()
                var ranPass2 = false

                if (verifyIndices.isNotEmpty()) {
                    runCatching {
                        val decoder = loadMedAsrDecoder(vocabulary, lexicon, customTerms)
                        val modelFile = copyMedAsrModel()
                        synchronized(medAsrSessionLock) {
                            val session = getOrCreateMedAsrSession(environment, modelFile)
                            try {
                                for (idx in verifyIndices) {
                                    if (medAsrCancelRequested) {
                                        throw IllegalStateException("Transcription cancelled by user")
                                    }
                                    val chunk = chunks[idx]
                                    if (chunk.size < WINDOW_SIZE) continue
                                    val leveledChunk = MedAsrAudioPreprocessor.normalizeChunkAudio(chunk)
                                    val medRes = runMedAsrChunkDetailed(
                                        leveledChunk, filters, vocabulary, decoder, environment, session,
                                    )
                                    val (chosen, alts) = TwoPassEnsembleHelper.mergeChunkTranscript(
                                        finalSegments[idx], medRes.text,
                                    )
                                    finalSegments[idx] = chosen
                                    alternateTexts.addAll(alts)
                                    ranPass2 = true
                                }
                            } finally {
                                // Release ONNX session immediately after targeted slice verification.
                                runCatching { medAsrSession?.close() }
                                runCatching { medAsrSessionOptions?.close() }
                                medAsrSession = null
                                medAsrSessionOptions = null
                            }
                        }
                    }
                }

                val merged = MedAsrClinicalItn.normalize(
                    MedAsrAudioPreprocessor.mergeSegments(finalSegments.filter { it.isNotBlank() }),
                    lexicon,
                    customTerms,
                )
                val nBest = linkedSetOf(merged).apply {
                    alternateTexts.filter { it.isNotBlank() && !it.equals(merged, ignoreCase = true) }.forEach { add(it) }
                }.mapIndexed { idx, txt ->
                    MedAsrAlternative(text = txt, score = 0.0, scoreGap = idx.toDouble())
                }
                return MedAsrDecodeResult(
                    text = merged,
                    nBest = nBest,
                    uncertainWords = emptyList(),
                    dspMetrics = dspResult,
                    vadMetrics = vadMetrics,
                    engineUsed = if (ranPass2) "ensemble:whisper+medasr" else "whisper:${whisperFile.name}",
                )
            }
        }

        // Fallback / explicit MEDASR mode: bundled MedASR Conformer CTC INT8 ONNX.
        val decoder = loadMedAsrDecoder(vocabulary, lexicon, customTerms)
        val modelFile = copyMedAsrModel()
        val totalChunks = max(1, chunks.size)
        synchronized(medAsrSessionLock) {
            val session = getOrCreateMedAsrSession(environment, modelFile)
            val chunkResults = ArrayList<MedAsrDecodeResult>(chunks.size)
            for ((index, chunk) in chunks.withIndex()) {
                if (medAsrCancelRequested) {
                    throw IllegalStateException("Transcription cancelled by user")
                }
                if (chunk.size >= WINDOW_SIZE) {
                    val leveledChunk = MedAsrAudioPreprocessor.normalizeChunkAudio(chunk)
                    chunkResults.add(
                        runMedAsrChunkDetailed(leveledChunk, filters, vocabulary, decoder, environment, session),
                    )
                }
                emitDeviceEvent("MedAsrProgress", Arguments.createMap().apply {
                    putInt("chunkIndex", index + 1)
                    putInt("totalChunks", totalChunks)
                    putDouble("fraction", (index + 1).toDouble() / totalChunks.toDouble())
                })
            }
            if (chunkResults.isEmpty()) {
                return MedAsrDecodeResult("", emptyList(), emptyList(), dspMetrics = dspResult, vadMetrics = vadMetrics, engineUsed = "medasr_int8")
            }
            if (chunkResults.size == 1) {
                return chunkResults[0].copy(dspMetrics = dspResult, vadMetrics = vadMetrics, engineUsed = "medasr_int8")
            }
            val mergedText = MedAsrClinicalItn.normalize(
                MedAsrAudioPreprocessor.mergeSegments(chunkResults.map { it.text }),
                lexicon,
                customTerms,
            )
            // Reconcile per-chunk uncertain spans against exact positions in mergedText.
            val reconciled = ArrayList<MedAsrUncertainSpan>()
            val claimed = HashSet<IntRange>()
            var searchCursor = 0
            for (chunkRes in chunkResults) {
                for (span in chunkRes.uncertainWords) {
                    val pattern = Regex("\\b${Regex.escape(span.word)}\\b", RegexOption.IGNORE_CASE)
                    val match = pattern.find(mergedText, searchCursor) ?: pattern.find(mergedText)
                    if (match != null && claimed.none { it.first <= match.range.last && match.range.first <= it.last }) {
                        claimed.add(match.range)
                        reconciled.add(
                            span.copy(
                                word = match.value,
                                start = match.range.first,
                                end = match.range.last + 1,
                            ),
                        )
                        searchCursor = minOf(mergedText.length, match.range.last + 1)
                    }
                }
            }
            reconciled.sortBy { it.start }
            return MedAsrDecodeResult(
                text = mergedText,
                nBest = listOf(MedAsrAlternative(text = mergedText, score = chunkResults[0].nBest.firstOrNull()?.score ?: 0.0, scoreGap = 0.0)),
                uncertainWords = reconciled,
                dspMetrics = dspResult,
                vadMetrics = vadMetrics,
                engineUsed = "medasr_int8",
            )
        }
    }

    private fun copySileroVadModel(): File? {
        val dir = File(reactContext.filesDir, "vad")
        val target = File(dir, "silero_vad.onnx")
        if (target.isFile && target.length() > 100_000L) {
            return target
        }
        return runCatching {
            check(dir.isDirectory || dir.mkdirs())
            val tmp = File(dir, "silero_vad.onnx.tmp")
            reactContext.assets.open("vad/silero_vad.onnx").use { input ->
                FileOutputStream(tmp).use { output -> input.copyTo(output) }
            }
            if (target.exists()) target.delete()
            check(tmp.renameTo(target))
            target
        }.getOrNull()
    }

    private fun getOrCreateSileroVad(environment: OrtEnvironment): SileroVadOnnx? {
        sileroVad?.let { return it }
        val file = copySileroVadModel() ?: return null
        return runCatching {
            SileroVadOnnx(file, environment, SAMPLE_RATE).also { sileroVad = it }
        }.getOrNull()
    }

    private fun getOrCreateMedAsrSession(environment: OrtEnvironment, modelFile: File): OrtSession {
        medAsrSession?.let { return it }
        val options = OrtSession.SessionOptions()
        options.setIntraOpNumThreads(
            max(1, minOf(4, Runtime.getRuntime().availableProcessors())),
        )
        return try {
            val session = environment.createSession(modelFile.absolutePath, options)
            medAsrSessionOptions = options
            medAsrSession = session
            session
        } catch (t: Throwable) {
            runCatching { options.close() }
            throw t
        }
    }

    private fun runMedAsrChunkDetailed(
        audio: FloatArray,
        filters: Array<SparseMelFilter>,
        vocabulary: List<String>,
        decoder: MedAsrCtcBeamDecoder,
        environment: OrtEnvironment,
        session: OrtSession,
    ): MedAsrDecodeResult {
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
                    return decodeMedAsrDetailed(logitsTensor, vocabulary, decoder)
                }
            }
        }
    }

    private fun readPcm16Wav(file: File): FloatArray {
        RandomAccessFile(file, "r").use { input ->
            val fileLength = input.length()
            check(fileLength >= 12L) { "The recording is too short to transcribe" }
            val riff = ByteArray(12)
            input.readFully(riff)
            val riffId = String(riff, 0, 4, Charsets.US_ASCII)
            val waveId = String(riff, 8, 4, Charsets.US_ASCII)
            check(riffId == "RIFF" && waveId == "WAVE") {
                "The recording is not a valid WAV file"
            }

            var audioFormat = -1
            var channels = -1
            var sampleRate = -1
            var bitsPerSample = -1
            var dataOffset = -1L
            var dataLength = -1L
            val chunkHeader = ByteArray(8)
            val headerBuf = ByteBuffer.wrap(chunkHeader).order(ByteOrder.LITTLE_ENDIAN)
            var offset = 12L

            while (offset + 8L <= fileLength) {
                input.seek(offset)
                input.readFully(chunkHeader)
                val chunkId = String(chunkHeader, 0, 4, Charsets.US_ASCII)
                val chunkSize = headerBuf.getInt(4).toLong() and 0xFFFFFFFFL
                val payloadStart = offset + 8L
                val payloadEnd = payloadStart + chunkSize
                check(payloadEnd <= fileLength) { "The WAV recording is incomplete" }

                if (chunkId == "fmt ") {
                    check(chunkSize >= 16L) { "Invalid WAV fmt chunk" }
                    val fmtBytes = ByteArray(minOf(chunkSize, 40L).toInt())
                    input.readFully(fmtBytes)
                    val fmt = ByteBuffer.wrap(fmtBytes).order(ByteOrder.LITTLE_ENDIAN)
                    val rawFormat = fmt.getShort(0).toInt() and 0xFFFF
                    audioFormat = if (rawFormat == 0xFFFE && fmtBytes.size >= 26) {
                        fmt.getShort(24).toInt() and 0xFFFF
                    } else {
                        rawFormat
                    }
                    channels = fmt.getShort(2).toInt() and 0xFFFF
                    sampleRate = fmt.getInt(4)
                    bitsPerSample = fmt.getShort(14).toInt() and 0xFFFF
                } else if (chunkId == "data") {
                    dataOffset = payloadStart
                    dataLength = chunkSize
                    if (audioFormat != -1) {
                        break
                    }
                }
                val paddedSize = chunkSize + (chunkSize and 1L)
                offset = payloadStart + paddedSize
            }

            check(audioFormat == 1) { "Only uncompressed PCM WAV recordings are supported for on-device MedASR" }
            check(channels in 1..2) { "Only mono or stereo WAV recordings are supported" }
            check(sampleRate in 8000..96000) { "Unsupported WAV sample rate ($sampleRate Hz)" }
            check(bitsPerSample == 16) { "Only 16-bit PCM WAV recordings are supported" }
            check(dataOffset >= 0L && dataLength >= 0L && dataLength % (2L * channels) == 0L) {
                "The recording has an invalid WAV data chunk"
            }
            check(dataLength <= MAX_WAV_DATA_BYTES * channels * maxOf(1, sampleRate / SAMPLE_RATE)) {
                "Recording is too long for on-device transcription (max ~30 minutes)"
            }
            check(dataLength >= 16L * channels) {
                "Recording is too short to transcribe"
            }

            input.seek(dataOffset)
            val pcmBytes = ByteArray(dataLength.toInt())
            input.readFully(pcmBytes)
            val pcm = ByteBuffer.wrap(pcmBytes).order(ByteOrder.LITTLE_ENDIAN)
            val frameCount = (dataLength / (2L * channels)).toInt()
            val mono = FloatArray(frameCount) {
                if (channels == 1) {
                    pcm.short.toFloat() / 32768.0f
                } else {
                    val left = pcm.short.toFloat() / 32768.0f
                    val right = pcm.short.toFloat() / 32768.0f
                    (left + right) * 0.5f
                }
            }
            if (sampleRate == SAMPLE_RATE) {
                check(mono.size >= MIN_AUDIO_SAMPLES) { "Recording is too short to transcribe" }
                return mono
            }
            // Linear resampling to 16 kHz allows 44.1/48 kHz WAV inputs to work cleanly.
            val outLen = ((mono.size.toLong() * SAMPLE_RATE.toLong()) / sampleRate.toLong()).toInt()
            check(outLen >= MIN_AUDIO_SAMPLES) { "Recording is too short to transcribe" }
            val step = sampleRate.toDouble() / SAMPLE_RATE.toDouble()
            return FloatArray(outLen) { idx ->
                val srcPos = idx * step
                val i0 = srcPos.toInt().coerceIn(0, mono.size - 1)
                val i1 = minOf(i0 + 1, mono.size - 1)
                val frac = (srcPos - i0).toFloat()
                mono[i0] + (mono[i1] - mono[i0]) * frac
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

    private fun loadMedAsrLexicon(): LoadedMedLexicon? {
        medAsrLexicon?.let { return it }
        synchronized(this) {
            medAsrLexicon?.let { return it }
            return runCatching {
                val json = reactContext.assets.open("medasr/med_lexicon.json")
                    .bufferedReader(Charsets.UTF_8).use { it.readText() }
                MedAsrLexicon.parse(json).also { medAsrLexicon = it }
            }.getOrNull()
        }
    }

    private fun loadMedAsrDecoder(
        vocabulary: List<String>,
        lexicon: LoadedMedLexicon?,
        customTerms: List<String>,
    ): MedAsrCtcBeamDecoder {
        val termsKey = customTerms
            .map { it.trim().lowercase() }
            .filter { it.isNotEmpty() }
            .sorted()
            .joinToString("\u0000")
        medAsrDecoder?.let { existing ->
            if (medAsrDecoderTermsKey == termsKey) return existing
        }
        synchronized(this) {
            medAsrDecoder?.let { existing ->
                if (medAsrDecoderTermsKey == termsKey) return existing
            }
            return MedAsrCtcBeamDecoder(
                vocabulary = vocabulary,
                lexicon = lexicon,
                customTerms = customTerms,
            ).also {
                medAsrDecoder = it
                medAsrDecoderTermsKey = termsKey
            }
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

    private fun computeFileSha256(file: File): String {
        val digest = MessageDigest.getInstance("SHA-256")
        FileInputStream(file).use { input ->
            val buf = ByteArray(32768)
            while (true) {
                val read = input.read(buf)
                if (read <= 0) break
                digest.update(buf, 0, read)
            }
        }
        return digest.digest().joinToString("") { "%02x".format(it) }.uppercase()
    }

    private fun copyMedAsrModel(): File {
        val modelDirectory = File(reactContext.filesDir, "medasr")
        val modelFile = File(modelDirectory, "medasr_int8.onnx")
        if (modelFile.isFile && modelFile.length() == MEDASR_MODEL_BYTES) {
            if (medAsrModelVerified) {
                return modelFile
            }
            if (computeFileSha256(modelFile) == MEDASR_MODEL_SHA256) {
                medAsrModelVerified = true
                return modelFile
            }
        }
        releaseMedAsrSession()
        check(modelDirectory.isDirectory || modelDirectory.mkdirs()) {
            "Could not prepare MedASR model storage"
        }
        val temporaryFile = File(modelDirectory, "medasr_int8.onnx.tmp")
        try {
            val digest = MessageDigest.getInstance("SHA-256")
            reactContext.assets.open("medasr/medasr_int8.onnx").use { input ->
                FileOutputStream(temporaryFile).use { output ->
                    val buf = ByteArray(32768)
                    while (true) {
                        val read = input.read(buf)
                        if (read <= 0) break
                        digest.update(buf, 0, read)
                        output.write(buf, 0, read)
                    }
                }
            }
            val shaHex = digest.digest().joinToString("") { "%02x".format(it) }.uppercase()
            check(temporaryFile.length() == MEDASR_MODEL_BYTES && shaHex == MEDASR_MODEL_SHA256) {
                "The bundled MedASR model failed integrity verification"
            }
            check(!modelFile.exists() || modelFile.delete()) {
                "Could not replace the previous MedASR model"
            }
            check(temporaryFile.renameTo(modelFile)) {
                "Could not finish preparing the MedASR model"
            }
            medAsrModelVerified = true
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

    private fun decodeMedAsrDetailed(
        logitsTensor: OnnxTensor,
        vocabulary: List<String>,
        decoder: MedAsrCtcBeamDecoder,
    ): MedAsrDecodeResult {
        val shape = logitsTensor.info.shape
        check(shape.size == 3 && shape[0] == 1L && shape[2] == vocabulary.size.toLong()) {
            "MedASR returned logits with an unsupported shape"
        }
        val logitsBuffer = logitsTensor.floatBuffer
            ?: throw IllegalStateException("MedASR returned non-float logits")
        val timeSteps = shape[1].toInt()
        val logits = FloatArray(logitsBuffer.remaining())
        logitsBuffer.duplicate().get(logits)
        return decoder.decodeDetailed(logits, timeSteps, nBestCount = 5)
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
        exportToDownloadsWithConfig(jsonString, fileNamePrefix, "LETTER", null, promise)
    }

    @ReactMethod
    fun exportToDownloadsWithConfig(
        jsonString: String,
        fileNamePrefix: String,
        pageSizeName: String,
        watermark: String?,
        promise: Promise,
    ) {
        val pageSize = if (pageSizeName.equals("A4", ignoreCase = true)) PageSize.A4 else PageSize.LETTER
        val config = PdfConfig(
            pageSize = pageSize,
            watermark = watermark?.trim()?.takeIf { it.isNotEmpty() },
        )
        scope.launch {
            val result = PdfExportManager.exportJsonToDownloads(
                context = reactContext,
                jsonString = jsonString,
                fileNamePrefix = fileNamePrefix,
                config = config,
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
        exportToCacheWithConfig(jsonString, fileNamePrefix, "LETTER", null, promise)
    }

    @ReactMethod
    fun exportToCacheWithConfig(
        jsonString: String,
        fileNamePrefix: String,
        pageSizeName: String,
        watermark: String?,
        promise: Promise,
    ) {
        val pageSize = if (pageSizeName.equals("A4", ignoreCase = true)) PageSize.A4 else PageSize.LETTER
        val config = PdfConfig(
            pageSize = pageSize,
            watermark = watermark?.trim()?.takeIf { it.isNotEmpty() },
        )
        scope.launch {
            val result = PdfExportManager.exportJsonToCache(
                context = reactContext,
                jsonString = jsonString,
                fileNamePrefix = fileNamePrefix,
                config = config,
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
                putExtra(Intent.EXTRA_SUBJECT, title)
                clipData = ClipData.newUri(reactContext.contentResolver, title, uri)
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
        } catch (_: ActivityNotFoundException) {
            promise.reject("NO_SHARE_APP", "No app available to share this PDF.")
        } catch (t: Throwable) {
            promise.reject("PDF_SHARE_ERROR", t.message ?: "Failed to share PDF", t)
        }
    }

    @ReactMethod
    fun shareTextContent(content: String, subject: String, mimeType: String, promise: Promise) {
        try {
            val safeMime = mimeType.ifBlank { "text/plain" }
            val send = Intent(Intent.ACTION_SEND).apply {
                type = safeMime
                putExtra(Intent.EXTRA_SUBJECT, subject)
                putExtra(Intent.EXTRA_TEXT, content)
            }
            val chooser = Intent.createChooser(send, subject).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            val activity = reactContext.currentActivity
            if (activity != null) {
                activity.startActivity(chooser)
            } else {
                reactContext.startActivity(chooser)
            }
            promise.resolve(true)
        } catch (_: ActivityNotFoundException) {
            promise.reject("NO_SHARE_APP", "No app available to share this export.")
        } catch (t: Throwable) {
            promise.reject("TEXT_SHARE_ERROR", t.message ?: "Failed to share text export", t)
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
    fun encryptSensitiveText(plainText: String, promise: Promise) {
        scope.launch {
            try {
                val encrypted = SecureKeystoreCrypto.encrypt(reactContext, plainText)
                withContext(Dispatchers.Main) { promise.resolve(encrypted) }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) {
                    promise.reject("CRYPTO_ENCRYPT_ERROR", t.message ?: "Encryption failed", t)
                }
            }
        }
    }

    @ReactMethod
    fun decryptSensitiveText(envelope: String, promise: Promise) {
        scope.launch {
            try {
                val plain = SecureKeystoreCrypto.decrypt(reactContext, envelope)
                withContext(Dispatchers.Main) { promise.resolve(plain) }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) {
                    promise.reject("CRYPTO_DECRYPT_ERROR", t.message ?: "Decryption failed", t)
                }
            }
        }
    }

    @ReactMethod
    fun getNetworkStatus(promise: Promise) {
        try {
            promise.resolve(buildNetworkStatusMap(readNetworkSnapshot()))
        } catch (t: Throwable) {
            promise.reject("NETWORK_STATUS_ERROR", t.message ?: "Could not read network status", t)
        }
    }

    @ReactMethod
    fun startNetworkMonitoring(promise: Promise) {
        try {
            val snapshot = readNetworkSnapshot()
            synchronized(networkLock) {
                networkMonitorCount += 1
                if (networkCallback == null) {
                    val cm = reactContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
                    if (cm != null) {
                        val callback = object : ConnectivityManager.NetworkCallback() {
                            override fun onAvailable(network: Network) {
                                publishConnectivityIfChanged()
                            }

                            override fun onLost(network: Network) {
                                publishConnectivityIfChanged(lostNetwork = network)
                            }

                            override fun onCapabilitiesChanged(
                                network: Network,
                                networkCapabilities: NetworkCapabilities,
                            ) {
                                publishConnectivityIfChanged()
                            }

                            override fun onBlockedStatusChanged(network: Network, blocked: Boolean) {
                                publishConnectivityIfChanged()
                            }
                        }
                        cm.registerDefaultNetworkCallback(callback)
                        connectivityManager = cm
                        networkCallback = callback
                    }
                }
                lastNetworkSignature = snapshot.signature()
            }
            promise.resolve(buildNetworkStatusMap(snapshot))
        } catch (t: Throwable) {
            promise.reject("NETWORK_MONITOR_ERROR", t.message ?: "Could not monitor network status", t)
        }
    }

    @ReactMethod
    fun stopNetworkMonitoring(promise: Promise) {
        synchronized(networkLock) {
            if (networkMonitorCount > 0) {
                networkMonitorCount -= 1
            }
            if (networkMonitorCount == 0) {
                unregisterNetworkCallbackLocked()
            }
        }
        promise.resolve(true)
    }

    @ReactMethod
    fun showOfflineNotification(title: String, message: String, promise: Promise) {
        try {
            val posted = OfflineNotificationHelper.showOfflineAlert(reactContext, title, message)
            promise.resolve(posted)
        } catch (t: Throwable) {
            promise.reject("NOTIFICATION_ERROR", t.message ?: "Could not post offline notification", t)
        }
    }

    @ReactMethod
    fun cancelOfflineNotification(promise: Promise) {
        try {
            OfflineNotificationHelper.cancelOfflineAlert(reactContext)
            promise.resolve(true)
        } catch (t: Throwable) {
            promise.reject("NOTIFICATION_ERROR", t.message ?: "Could not cancel offline notification", t)
        }
    }

    private data class NetworkSnapshot(
        val connected: Boolean,
        val hasInternetCapability: Boolean,
        val validated: Boolean,
        val transport: String,
        val airplaneMode: Boolean,
        val internetPermissionDeclared: Boolean,
        val checkedAtMs: Long,
    ) {
        fun signature(): String = "$connected|$hasInternetCapability|$validated|$transport|$airplaneMode"
    }

    private fun readNetworkSnapshot(lostNetwork: Network? = null): NetworkSnapshot {
        val cm = reactContext.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager
        val activeNetwork = cm?.activeNetwork
        val network = if (activeNetwork != null && activeNetwork == lostNetwork) null else activeNetwork
        val caps = if (network != null) cm?.getNetworkCapabilities(network) else null
        val hasInternet = caps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
        val validated = caps?.hasCapability(NetworkCapabilities.NET_CAPABILITY_VALIDATED) == true
        val transport = when {
            caps == null -> "None"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN) -> "VPN"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) -> "Wi-Fi"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR) -> "Cellular"
            caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET) -> "Ethernet"
            else -> "Other"
        }
        val airplaneMode = runCatching {
            Settings.Global.getInt(reactContext.contentResolver, Settings.Global.AIRPLANE_MODE_ON, 0) != 0
        }.getOrDefault(false)
        val declaredInternet = runCatching {
            val pkgInfo = reactContext.packageManager.getPackageInfo(
                reactContext.packageName,
                PackageManager.GET_PERMISSIONS,
            )
            pkgInfo.requestedPermissions?.contains(Manifest.permission.INTERNET) == true
        }.getOrDefault(false)
        return NetworkSnapshot(
            connected = hasInternet && validated,
            hasInternetCapability = hasInternet,
            validated = validated,
            transport = transport,
            airplaneMode = airplaneMode,
            internetPermissionDeclared = declaredInternet,
            checkedAtMs = System.currentTimeMillis(),
        )
    }

    private fun buildNetworkStatusMap(snapshot: NetworkSnapshot) = Arguments.createMap().apply {
        putBoolean("connected", snapshot.connected)
        putBoolean("hasInternetCapability", snapshot.hasInternetCapability)
        putBoolean("validated", snapshot.validated)
        putString("transport", snapshot.transport)
        putBoolean("airplaneMode", snapshot.airplaneMode)
        putBoolean("internetPermissionDeclared", snapshot.internetPermissionDeclared)
        putDouble("checkedAtMs", snapshot.checkedAtMs.toDouble())
    }

    private fun publishConnectivityIfChanged(lostNetwork: Network? = null) {
        val snapshot = runCatching { readNetworkSnapshot(lostNetwork) }.getOrNull() ?: return
        val sig = snapshot.signature()
        val shouldEmit = synchronized(networkLock) {
            if (lastNetworkSignature == sig) {
                false
            } else {
                lastNetworkSignature = sig
                true
            }
        }
        if (shouldEmit) {
            emitDeviceEvent("NetworkStatusChanged", buildNetworkStatusMap(snapshot))
        }
    }

    private fun unregisterNetworkCallbackLocked() {
        val cb = networkCallback
        val cm = connectivityManager
        networkCallback = null
        connectivityManager = null
        lastNetworkSignature = null
        networkMonitorCount = 0
        if (cb != null && cm != null) {
            runCatching { cm.unregisterNetworkCallback(cb) }
        }
    }

    @ReactMethod
    fun getSecurityPosture(promise: Promise) {
        try {
            val km = reactContext.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
            val hasInternet = ContextCompat.checkSelfPermission(
                reactContext,
                Manifest.permission.INTERNET,
            ) == PackageManager.PERMISSION_GRANTED
            val declaredInternet = runCatching {
                val pkgInfo = reactContext.packageManager.getPackageInfo(
                    reactContext.packageName,
                    PackageManager.GET_PERMISSIONS,
                )
                pkgInfo.requestedPermissions?.contains(Manifest.permission.INTERNET) == true
            }.getOrDefault(false)
            val isDebuggable = (reactContext.applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0
            promise.resolve(Arguments.createMap().apply {
                putString("encryptionAlgorithm", "AES-256-GCM")
                putString("keyBacking", if (SecureKeystoreCrypto.isStrongBoxAvailable(reactContext)) "Android Keystore (StrongBox)" else "Android Keystore (TEE)")
                putBoolean("strongBox", SecureKeystoreCrypto.isStrongBoxAvailable(reactContext))
                putBoolean("deviceLockConfigured", km?.isDeviceSecure == true)
                putBoolean("internetPermissionDeclared", declaredInternet || hasInternet)
                putBoolean("flagSecureEnabled", !isDebuggable)
                putString("auditAlgorithm", "SHA-256 Hash Chain v2")
            })
        } catch (t: Throwable) {
            promise.reject("SECURITY_INFO_ERROR", t.message ?: "Could not inspect security posture", t)
        }
    }

    @ReactMethod
    fun confirmDeviceCredential(title: String, description: String, promise: Promise) {
        val activity = reactContext.currentActivity
        if (activity == null) {
            promise.resolve(true)
            return
        }
        val km = reactContext.getSystemService(Context.KEYGUARD_SERVICE) as? KeyguardManager
        if (km == null || !km.isDeviceSecure) {
            promise.resolve(true)
            return
        }
        if (pendingAuthPromise != null) {
            promise.reject("BUSY", "Authentication prompt already open")
            return
        }
        @Suppress("DEPRECATION")
        val intent = km.createConfirmDeviceCredentialIntent(title, description)
        if (intent == null) {
            promise.resolve(true)
            return
        }
        pendingAuthPromise = promise
        try {
            activity.startActivityForResult(intent, DEVICE_CREDENTIAL_REQUEST_CODE)
        } catch (t: Throwable) {
            pendingAuthPromise = null
            promise.reject("AUTH_ERROR", t.message ?: "Could not launch device lock", t)
        }
    }

    @ReactMethod
    fun compressQrPayload(rawJson: String, promise: Promise) {
        try {
            promise.resolve(SecureKeystoreCrypto.compressQrPayload(rawJson))
        } catch (t: Throwable) {
            promise.reject("QR_COMPRESS_ERROR", t.message ?: "QR compression failed", t)
        }
    }

    @ReactMethod
    fun decompressQrPayload(payload: String, promise: Promise) {
        try {
            promise.resolve(SecureKeystoreCrypto.decompressQrPayload(payload))
        } catch (t: Throwable) {
            promise.reject("QR_DECOMPRESS_ERROR", t.message ?: "QR decompression failed", t)
        }
    }

    @ReactMethod
    fun listBundledLicenses(promise: Promise) {
        scope.launch {
            try {
                val files = reactContext.assets.list("licenses")?.sorted() ?: emptyList()
                val arr = Arguments.createArray()
                files.forEach { arr.pushString(it) }
                withContext(Dispatchers.Main) { promise.resolve(arr) }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) {
                    promise.reject("LICENSE_LIST_ERROR", t.message ?: "Could not list licenses", t)
                }
            }
        }
    }

    @ReactMethod
    fun getBundledLicenseText(fileName: String, promise: Promise) {
        scope.launch {
            try {
                val safeName = File(fileName).name
                check(safeName.isNotEmpty() && !safeName.contains("..")) { "Invalid license filename" }
                val text = reactContext.assets.open("licenses/$safeName")
                    .bufferedReader(Charsets.UTF_8).use { it.readText() }
                withContext(Dispatchers.Main) { promise.resolve(text) }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) {
                    promise.reject("LICENSE_READ_ERROR", t.message ?: "Could not read license file", t)
                }
            }
        }
    }

    @ReactMethod
    fun getLocalStorageStats(promise: Promise) {
        scope.launch {
            try {
                fun dirBytes(dir: File?): Long {
                    if (dir == null || !dir.exists()) return 0L
                    return dir.walkTopDown().filter { it.isFile }.sumOf { it.length() }
                }
                val modelBytes = dirBytes(File(reactContext.filesDir, "medasr"))
                val audioBytes = dirBytes(File(reactContext.filesDir, "audio"))
                val cacheBytes = dirBytes(reactContext.cacheDir)
                withContext(Dispatchers.Main) {
                    promise.resolve(Arguments.createMap().apply {
                        putDouble("modelBytes", modelBytes.toDouble())
                        putDouble("audioBytes", audioBytes.toDouble())
                        putDouble("cacheBytes", cacheBytes.toDouble())
                    })
                }
            } catch (t: Throwable) {
                withContext(Dispatchers.Main) {
                    promise.reject("STORAGE_STATS_ERROR", t.message ?: "Could not read storage usage", t)
                }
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
        const val MIN_AUDIO_SAMPLES = MedAsrAudioPreprocessor.MIN_AUDIO_SAMPLES
        const val MIN_FREE_DISK_BYTES = 5L * 1024L * 1024L
        const val MAX_WAV_DATA_BYTES = 16000L * 2L * 1800L
        const val DEVICE_CREDENTIAL_REQUEST_CODE = 4208
        const val WHISPER_IMPORT_REQUEST_CODE = 4209
        const val STALE_RECORDING_MAX_AGE_MS = 24L * 60L * 60L * 1000L
        const val WHISPER_MODEL_ASSET_PATH = "whisper/ggml-small.en-q5_1.bin"
        const val WHISPER_SMALL_MODEL_BYTES = 190098681L
        const val WHISPER_SMALL_MODEL_SHA256 = "BFDFF4894DCB76BBF647D56263EA2A96645423F1669176F4844A1BF8E478AD30"
        const val WHISPER_FREE_SPACE_MARGIN_BYTES = 32L * 1024L * 1024L
        const val FFT_SIZE = 512
        const val FFT_BITS = 9
        const val WINDOW_SIZE = 400
        const val HOP_SIZE = 160
        const val MEL_BIN_COUNT = 128
        const val MEL_POWER_FLOOR = 1e-5
        const val MEDASR_VOCAB_SIZE = 512
        const val MEDASR_MODEL_BYTES = 106530816L
        const val MEDASR_MODEL_SHA256 = "11DE0FB59CAC1BFE89ABC43A685408A6EBA8CD29826B761BE0991F27E5A0441B"
        const val MEDASR_CHUNK_SAMPLES = MedAsrAudioPreprocessor.DEFAULT_MAX_CHUNK_SAMPLES
        const val MEDASR_CHUNK_OVERLAP_SAMPLES = MedAsrAudioPreprocessor.DEFAULT_OVERLAP_SAMPLES
        const val MEDASR_VAD_MAX_CHUNK_SAMPLES = 28 * SAMPLE_RATE
    }
}
