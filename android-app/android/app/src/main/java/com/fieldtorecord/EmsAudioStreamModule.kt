package com.fieldtorecord

import android.Manifest
import android.annotation.SuppressLint
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import android.os.Process
import android.util.Base64
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.modules.core.DeviceEventManagerModule
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.log10
import kotlin.math.max
import kotlin.math.roundToInt
import kotlin.math.sqrt

/**
 * Captures 16 kHz mono 16-bit signed LE PCM audio via Android's AudioRecord
 * in chunks aligned to Silero VAD's 512-sample frame size (default 3584 = 224 ms).
 * Emits PCM chunks + RMS level events and keeps a bounded in-memory copy
 * for seamless REST /api/process-audio fallback if the WebSocket drops offline.
 */
class EmsAudioStreamModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = "EmsAudioStreamModule"

    private val streaming = AtomicBoolean(false)
    private var audioRecord: AudioRecord? = null
    private var readerThread: Thread? = null

    private val fallbackLock = Any()
    private val fallbackPcmBuffer = ByteArrayOutputStream()
    private val maxFallbackBytes = 16000 * 2 * 300 // 5-minute RAM cap (~9.6 MB)
    private var activeSampleRate = 16000

    @ReactMethod
    fun addListener(@Suppress("UNUSED_PARAMETER") eventName: String) {
        // Required for React Native NativeEventEmitter listener bookkeeping
    }

    @ReactMethod
    fun removeListeners(@Suppress("UNUSED_PARAMETER") count: Int) {
        // Required for React Native NativeEventEmitter listener bookkeeping
    }

    @SuppressLint("MissingPermission")
    @ReactMethod
    fun startStreaming(sampleRate: Int, chunkSamples: Int, promise: Promise) {
        if (ContextCompat.checkSelfPermission(reactContext, Manifest.permission.RECORD_AUDIO)
            != PackageManager.PERMISSION_GRANTED
        ) {
            promise.reject("MIC_PERMISSION_DENIED", "RECORD_AUDIO permission is required.")
            return
        }

        stopInternal()

        val targetRate = if (sampleRate > 0) sampleRate else 16000
        val targetChunkSamples = if (chunkSamples > 0) chunkSamples else 3584
        activeSampleRate = targetRate

        synchronized(fallbackLock) {
            fallbackPcmBuffer.reset()
        }

        val minBufBytes = AudioRecord.getMinBufferSize(
            targetRate,
            AudioFormat.CHANNEL_IN_MONO,
            AudioFormat.ENCODING_PCM_16BIT,
        )
        if (minBufBytes == AudioRecord.ERROR || minBufBytes == AudioRecord.ERROR_BAD_VALUE) {
            promise.reject("AUDIO_INIT_ERROR", "Device rejected 16 kHz mono PCM AudioRecord config.")
            return
        }

        val bufferSizeBytes = max(minBufBytes * 2, targetChunkSamples * 4)
        val recorder = createAudioRecord(targetRate, bufferSizeBytes)
        if (recorder == null || recorder.state != AudioRecord.STATE_INITIALIZED) {
            recorder?.release()
            promise.reject("AUDIO_INIT_ERROR", "Unable to initialize Android AudioRecord microphone.")
            return
        }

        audioRecord = recorder
        streaming.set(true)

        try {
            recorder.startRecording()
        } catch (e: Exception) {
            stopInternal()
            promise.reject("AUDIO_START_ERROR", e.message, e)
            return
        }

        val thread = Thread {
            Process.setThreadPriority(Process.THREAD_PRIORITY_AUDIO)
            val shortBuf = ShortArray(targetChunkSamples)
            val byteBuf = ByteArray(targetChunkSamples * 2)

            while (streaming.get()) {
                val readCount = try {
                    recorder.read(shortBuf, 0, targetChunkSamples)
                } catch (_: Exception) {
                    break
                }
                if (readCount <= 0 || !streaming.get()) {
                    if (readCount < 0) break
                    continue
                }

                var sumSq = 0.0
                for (i in 0 until readCount) {
                    val sample = shortBuf[i].toInt()
                    val norm = sample / 32768.0
                    sumSq += norm * norm
                    byteBuf[i * 2] = (sample and 0xFF).toByte()
                    byteBuf[i * 2 + 1] = ((sample ushr 8) and 0xFF).toByte()
                }

                val byteLen = readCount * 2
                synchronized(fallbackLock) {
                    val remaining = maxFallbackBytes - fallbackPcmBuffer.size()
                    if (remaining > 0) {
                        fallbackPcmBuffer.write(byteBuf, 0, minOf(byteLen, remaining))
                    }
                }

                val rms = sqrt(sumSq / readCount)
                val db = 20.0 * log10(max(rms, 1e-6))
                val levelPercent = (((db.coerceIn(-60.0, 0.0) + 60.0) / 60.0) * 100.0).roundToInt()
                val pcmBase64 = Base64.encodeToString(byteBuf, 0, byteLen, Base64.NO_WRAP)

                emitAudioChunk(pcmBase64, levelPercent, targetRate, readCount)
            }
        }
        thread.name = "EmsAudioStreamReader"
        readerThread = thread
        thread.start()

        promise.resolve(true)
    }

    @ReactMethod
    fun stopStreaming(promise: Promise) {
        stopInternal()
        promise.resolve(true)
    }

    @ReactMethod
    fun clearFallbackBuffer(promise: Promise) {
        synchronized(fallbackLock) {
            fallbackPcmBuffer.reset()
        }
        promise.resolve(true)
    }

    @ReactMethod
    fun exportFallbackWavToCache(promise: Promise) {
        try {
            val pcmBytes = synchronized(fallbackLock) {
                val out = fallbackPcmBuffer.toByteArray()
                fallbackPcmBuffer.reset()
                out
            }
            if (pcmBytes.isEmpty()) {
                promise.resolve(null)
                return
            }

            val outDir = File(reactContext.cacheDir, "fallback_audio")
            if (!outDir.exists()) outDir.mkdirs()
            val wavFile = File(outDir, "ems_fallback_${System.currentTimeMillis()}.wav")
            val wavHeader = buildPcmWavHeader(pcmBytes.size, activeSampleRate, 1, 16)

            FileOutputStream(wavFile).use { fos ->
                fos.write(wavHeader)
                fos.write(pcmBytes)
                fos.flush()
            }
            promise.resolve(wavFile.absolutePath)
        } catch (e: Exception) {
            promise.reject("WAV_EXPORT_ERROR", e.message, e)
        }
    }

    override fun invalidate() {
        stopInternal()
        synchronized(fallbackLock) {
            fallbackPcmBuffer.reset()
        }
        super.invalidate()
    }

    private fun buildPcmWavHeader(
        pcmDataSize: Int,
        sampleRate: Int,
        channels: Int,
        bitsPerSample: Int,
    ): ByteArray {
        val totalDataLen = pcmDataSize + 36
        val byteRate = sampleRate * channels * (bitsPerSample / 8)
        val blockAlign = channels * (bitsPerSample / 8)
        val header = ByteArray(44)

        header[0] = 'R'.code.toByte()
        header[1] = 'I'.code.toByte()
        header[2] = 'F'.code.toByte()
        header[3] = 'F'.code.toByte()
        writeIntLE(header, 4, totalDataLen)
        header[8] = 'W'.code.toByte()
        header[9] = 'A'.code.toByte()
        header[10] = 'V'.code.toByte()
        header[11] = 'E'.code.toByte()
        header[12] = 'f'.code.toByte()
        header[13] = 'm'.code.toByte()
        header[14] = 't'.code.toByte()
        header[15] = ' '.code.toByte()
        writeIntLE(header, 16, 16) // PCM subchunk size
        writeShortLE(header, 20, 1) // AudioFormat = 1 (PCM)
        writeShortLE(header, 22, channels)
        writeIntLE(header, 24, sampleRate)
        writeIntLE(header, 28, byteRate)
        writeShortLE(header, 32, blockAlign)
        writeShortLE(header, 34, bitsPerSample)
        header[36] = 'd'.code.toByte()
        header[37] = 'a'.code.toByte()
        header[38] = 't'.code.toByte()
        header[39] = 'a'.code.toByte()
        writeIntLE(header, 40, pcmDataSize)
        return header
    }

    private fun writeIntLE(buf: ByteArray, offset: Int, value: Int) {
        buf[offset] = (value and 0xFF).toByte()
        buf[offset + 1] = ((value ushr 8) and 0xFF).toByte()
        buf[offset + 2] = ((value ushr 16) and 0xFF).toByte()
        buf[offset + 3] = ((value ushr 24) and 0xFF).toByte()
    }

    private fun writeShortLE(buf: ByteArray, offset: Int, value: Int) {
        buf[offset] = (value and 0xFF).toByte()
        buf[offset + 1] = ((value ushr 8) and 0xFF).toByte()
    }

    @SuppressLint("MissingPermission")
    private fun createAudioRecord(sampleRate: Int, bufferSizeBytes: Int): AudioRecord? {
        val sources = listOf(
            MediaRecorder.AudioSource.VOICE_RECOGNITION,
            MediaRecorder.AudioSource.MIC,
        )
        for (source in sources) {
            try {
                val candidate = AudioRecord(
                    source,
                    sampleRate,
                    AudioFormat.CHANNEL_IN_MONO,
                    AudioFormat.ENCODING_PCM_16BIT,
                    bufferSizeBytes,
                )
                if (candidate.state == AudioRecord.STATE_INITIALIZED) {
                    return candidate
                }
                candidate.release()
            } catch (_: Exception) {
                // Try fallback audio source
            }
        }
        return null
    }

    private fun emitAudioChunk(
        pcmBase64: String,
        levelPercent: Int,
        sampleRate: Int,
        samples: Int,
    ) {
        if (!reactContext.hasActiveReactInstance()) {
            return
        }
        val payload = Arguments.createMap().apply {
            putString("pcmBase64", pcmBase64)
            putInt("levelPercent", levelPercent)
            putInt("sampleRate", sampleRate)
            putInt("samples", samples)
        }
        reactContext
            .getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter::class.java)
            .emit("EmsAudioChunk", payload)
    }

    private fun stopInternal() {
        streaming.set(false)
        val rec = audioRecord
        audioRecord = null
        if (rec != null) {
            try {
                if (rec.recordingState == AudioRecord.RECORDSTATE_RECORDING) {
                    rec.stop()
                }
            } catch (_: Exception) {
                // Ignore if already stopped
            }
            try {
                rec.release()
            } catch (_: Exception) {
                // Ignore release errors
            }
        }
        val t = readerThread
        readerThread = null
        if (t != null && t !== Thread.currentThread()) {
            try {
                t.join(1500)
            } catch (_: InterruptedException) {
                Thread.currentThread().interrupt()
            }
        }
    }
}
