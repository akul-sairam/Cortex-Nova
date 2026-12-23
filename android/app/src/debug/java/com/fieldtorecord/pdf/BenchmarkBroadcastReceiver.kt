package com.fieldtorecord.pdf

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.util.Log
import ai.onnxruntime.OnnxTensor
import ai.onnxruntime.OrtEnvironment
import ai.onnxruntime.OrtSession
import com.fieldtorecord.pdfexport.engine.PageSize
import com.fieldtorecord.pdfexport.engine.PdfConfig
import com.fieldtorecord.pdfexport.io.PdfExportManager
import com.fieldtorecord.whisper.WhisperEngine
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.RandomAccessFile
import java.nio.ByteBuffer
import java.nio.ByteOrder
import kotlin.concurrent.thread
import kotlin.math.cos
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.sin

/**
 * DEBUG-ONLY automated on-device benchmark receiver (never compiled into release APKs).
 *
 * Trigger via adb:
 *   adb shell am broadcast -a com.fieldtorecord.DEBUG_BENCH \
 *     --es engine WHISPER --es dir /sdcard/Download/cortex_bench/bench_wavs
 */
class BenchmarkBroadcastReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != ACTION_BENCH) return
        val engine = intent.getStringExtra("engine") ?: "WHISPER"
        val dirPath = intent.getStringExtra("dir") ?: "/sdcard/Download/cortex_bench/bench_wavs"
        val outName = intent.getStringExtra("out") ?: "bench_${engine.lowercase()}.json"
        // Launch on background thread without holding goAsync() open for minutes (avoids broadcast ANR).
        thread(name = "CortexDebugBench") {
            try {
                runSuite(context.applicationContext, File(dirPath), engine.uppercase(), outName)
            } catch (t: Throwable) {
                Log.e(TAG, "Benchmark failed", t)
            }
        }
    }

    private fun runSuite(context: Context, dir: File, engine: String, outName: String) {
        val manifestFile = File(dir, "manifest.json")
        if (!manifestFile.isFile) {
            Log.e(TAG, "manifest.json not found at ${manifestFile.absolutePath}")
            return
        }
        val manifest = JSONArray(manifestFile.readText(Charsets.UTF_8))
        val lexicon = MedAsrLexicon.parse(
            context.assets.open("medasr/med_lexicon.json").bufferedReader(Charsets.UTF_8).use { it.readText() },
        )
        val env = OrtEnvironment.getEnvironment()
        val vadFile = ensureAssetCopied(context, "vad/silero_vad.onnx", File(context.filesDir, "vad/silero_vad.onnx"))
        val vad = runCatching { SileroVadOnnx(vadFile, env, 16000) }.getOrNull()

        var whisper: WhisperEngine? = null
        var medSession: OrtSession? = null
        var medOpts: OrtSession.SessionOptions? = null
        var medVocab: List<String>? = null
        var medFilters: Array<Pair<IntArray, DoubleArray>>? = null
        var medDecoder: MedAsrCtcBeamDecoder? = null
        var whisperPrompt = ""
        var activeEngineName = engine

        if (engine == "WHISPER") {
            val candidates = listOfNotNull(
                context.getExternalFilesDir("whisper")?.let { File(it, WhisperEngine.DEFAULT_MODEL_FILENAME) },
                File(context.filesDir, "whisper/${WhisperEngine.DEFAULT_MODEL_FILENAME}"),
                File("/sdcard/Download/cortex_models/${WhisperEngine.DEFAULT_MODEL_FILENAME}"),
            )
            val modelFile = candidates.firstOrNull { it.isFile && it.canRead() } ?: candidates.first()
            val w = WhisperEngine()
            if (WhisperEngine.nativeLoaded && modelFile.isFile && w.loadModel(modelFile)) {
                whisper = w
                activeEngineName = "whisper:${modelFile.name}"
                whisperPrompt = WhisperEngine.buildEmsInitialPrompt(
                    lexicon.displayNames.values + lexicon.generics,
                    emptyList(),
                )
            } else {
                Log.e(TAG, "Whisper unavailable: nativeLoaded=${WhisperEngine.nativeLoaded} exists=${modelFile.isFile}")
                w.close()
                return
            }
        } else {
            val modelFile = ensureAssetCopied(
                context,
                "medasr/medasr_int8.onnx",
                File(context.filesDir, "medasr/medasr_int8.onnx"),
            )
            medOpts = OrtSession.SessionOptions().apply {
                setIntraOpNumThreads(max(1, minOf(4, Runtime.getRuntime().availableProcessors())))
            }
            medSession = env.createSession(modelFile.absolutePath, medOpts)
            val vArr = JSONArray(context.assets.open("medasr/medasr_vocab.json").bufferedReader(Charsets.UTF_8).use { it.readText() })
            medVocab = List(vArr.length()) { vArr.getString(it) }
            medDecoder = MedAsrCtcBeamDecoder(vocabulary = medVocab, lexicon = lexicon)
            medFilters = loadFilters(context)
            activeEngineName = "medasr_int8"
        }

        val results = JSONArray()
        try {
            for (i in 0 until manifest.length()) {
                val item = manifest.getJSONObject(i)
                val id = item.getString("id")
                val wavFile = File(dir, "$id.wav")
                if (!wavFile.isFile) continue
                val t0 = System.nanoTime()
                val raw = readPcm16Mono(wavFile)
                val conditioned = MedAsrAudioPreprocessor.prepareAudio(raw) ?: FloatArray(0)
                val dsp = MedAsrDenoiser.process(conditioned)
                val gated = MedAsrAudioPreprocessor.applyGentleProximityGate(dsp.audio)
                val chunks = if (vad != null) {
                    val seg = SileroVadSegmenter(vad = vad, sampleRate = 16000, maxChunkSamples = 28 * 16000).segment(gated)
                    if (seg.chunks.isNotEmpty()) seg.chunks else listOf(gated)
                } else {
                    MedAsrAudioPreprocessor.splitAudioOnPauses(gated)
                }

                val textParts = ArrayList<String>()
                if (whisper != null) {
                    for (ch in chunks) {
                        val leveled = MedAsrAudioPreprocessor.normalizeChunkAudio(ch)
                        val t = whisper.transcribe(leveled, whisperPrompt)
                        if (t.isNotBlank()) textParts.add(t)
                    }
                } else {
                    for (ch in chunks) {
                        val leveled = MedAsrAudioPreprocessor.normalizeChunkAudio(ch)
                        if (leveled.size >= 400) {
                            val feats = computeMel(leveled, medFilters!!)
                            val nFrames = feats.size / 128
                            val buf = ByteBuffer.allocateDirect(feats.size * 4).order(ByteOrder.nativeOrder()).asFloatBuffer()
                            buf.put(feats); buf.rewind()
                            OnnxTensor.createTensor(env, buf, longArrayOf(1, nFrames.toLong(), 128)).use { inT ->
                                val mask = Array(1) { BooleanArray(nFrames) { true } }
                                OnnxTensor.createTensor(env, mask).use { mT ->
                                    medSession!!.run(mapOf("input_features" to inT, "attention_mask" to mT)).use { r ->
                                        val lt = r[0] as OnnxTensor
                                        val shape = lt.info.shape
                                        val logits = FloatArray(lt.floatBuffer.remaining())
                                        lt.floatBuffer.duplicate().get(logits)
                                        val decoded = medDecoder!!.decodeDetailed(logits, shape[1].toInt(), 5)
                                        if (decoded.text.isNotBlank()) textParts.add(decoded.text)
                                    }
                                }
                            }
                        }
                    }
                }
                val finalText = MedAsrClinicalItn.normalize(
                    MedAsrAudioPreprocessor.mergeSegments(textParts),
                    lexicon,
                )
                val latencyMs = (System.nanoTime() - t0) / 1_000_000.0
                val obj = JSONObject().apply {
                    put("id", id)
                    put("engine", activeEngineName)
                    put("text", finalText)
                    put("latencyMs", latencyMs)
                    put("durationS", raw.size.toDouble() / 16000.0)
                    put("snrBeforeDb", dsp.snrBeforeDb)
                    put("snrAfterDb", dsp.snrAfterDb)
                    put("chunks", chunks.size)
                }
                results.put(obj)
                Log.i(TAG, "[$activeEngineName] $id (${"%.0f".format(latencyMs)}ms): $finalText")
            }

            // Also verify native Kotlin PDF export runs cleanly inside emulator!
            val samplePdfJson = JSONObject().apply {
                put("title", "Cortex Nova E2E Benchmark")
                put("patient", JSONObject().put("age", 45).put("sex", "M"))
                put("alerts", JSONArray().put("CRITICAL: Possible allergy conflict — amoxicillin vs penicillin"))
                put("entry", JSONArray())
            }.toString()
            val pdfRes = runBlocking {
                PdfExportManager.exportJsonToCache(context, samplePdfJson, "bench_e2e", PdfConfig(pageSize = PageSize.A4))
            }
            Log.i(TAG, "PDF_EXPORT_CHECK: $pdfRes")
        } finally {
            whisper?.close()
            vad?.close()
            runCatching { medSession?.close() }
            runCatching { medOpts?.close() }
        }

        val outFile = File(context.getExternalFilesDir(null) ?: context.filesDir, outName)
        outFile.writeText(results.toString(2), Charsets.UTF_8)
        Log.i(TAG, "BENCH_DONE out=${outFile.absolutePath} count=${results.length()}")
    }

    private fun ensureAssetCopied(context: Context, assetPath: String, target: File): File {
        if (target.isFile && target.length() > 10_000L) return target
        target.parentFile?.mkdirs()
        val tmp = File(target.parentFile, "${target.name}.tmp")
        context.assets.open(assetPath).use { input ->
            FileOutputStream(tmp).use { output -> input.copyTo(output) }
        }
        if (target.exists()) target.delete()
        tmp.renameTo(target)
        return target
    }

    private fun readPcm16Mono(file: File): FloatArray {
        RandomAccessFile(file, "r").use { raf ->
            val len = raf.length().toInt()
            raf.seek(44)
            val dataLen = max(0, len - 44)
            val bytes = ByteArray(dataLen)
            raf.readFully(bytes)
            val buf = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN)
            val n = dataLen / 2
            return FloatArray(n) { buf.short.toFloat() / 32768.0f }
        }
    }

    private fun loadFilters(context: Context): Array<Pair<IntArray, DoubleArray>> {
        val json = context.assets.open("medasr/mel_filters.json").bufferedReader(Charsets.UTF_8).use { it.readText() }
        val matrix = JSONArray(json)
        val idx = Array(128) { ArrayList<Int>() }
        val wt = Array(128) { ArrayList<Double>() }
        for (f in 0 until matrix.length()) {
            val row = matrix.getJSONArray(f)
            for (m in 0 until 128) {
                val w = row.getDouble(m)
                if (w != 0.0) { idx[m].add(f); wt[m].add(w) }
            }
        }
        return Array(128) { m -> idx[m].toIntArray() to wt[m].toDoubleArray() }
    }

    private fun computeMel(audio: FloatArray, filters: Array<Pair<IntArray, DoubleArray>>): FloatArray {
        val win = 400; val hop = 160; val nfft = 512; val bits = 9
        val hann = DoubleArray(win) { i -> 0.5 * (1.0 - cos(2.0 * Math.PI * i / (win - 1))) }
        val br = IntArray(nfft) { i ->
            var s = i; var r = 0; repeat(bits) { r = (r shl 1) or (s and 1); s = s shr 1 }; r
        }
        val tc = Array(bits) { st -> DoubleArray(nfft / 2) { k -> cos(-2.0 * Math.PI * k / (2 shl st)) } }
        val ts = Array(bits) { st -> DoubleArray(nfft / 2) { k -> sin(-2.0 * Math.PI * k / (2 shl st)) } }
        val frames = (audio.size - win) / hop + 1
        val out = FloatArray(frames * 128)
        val pad = DoubleArray(nfft); val re = DoubleArray(nfft); val im = DoubleArray(nfft); val pow = DoubleArray(nfft / 2 + 1)
        for (f in 0 until frames) {
            pad.fill(0.0); im.fill(0.0)
            val st = f * hop
            for (i in 0 until win) pad[i] = audio[st + i].toDouble() * hann[i]
            for (i in 0 until nfft) re[br[i]] = pad[i]
            var stage = 0; var size = 2
            while (size <= nfft) {
                val half = size / 2
                for (g in 0 until nfft step size) {
                    for (k in 0 until half) {
                        val e = g + k; val o = e + half
                        val tr = tc[stage][k] * re[o] - ts[stage][k] * im[o]
                        val ti = tc[stage][k] * im[o] + ts[stage][k] * re[o]
                        re[o] = re[e] - tr; im[o] = im[e] - ti
                        re[e] += tr; im[e] += ti
                    }
                }
                stage++; size *= 2
            }
            for (k in pow.indices) pow[k] = re[k] * re[k] + im[k] * im[k]
            val off = f * 128
            for (m in 0 until 128) {
                val (fi, fw) = filters[m]
                var s = 0.0
                for (j in fi.indices) s += pow[fi[j]] * fw[j]
                out[off + m] = ln(max(s, 1e-5)).toFloat()
            }
        }
        return out
    }

    companion object {
        const val TAG = "CortexBench"
        const val ACTION_BENCH = "com.fieldtorecord.DEBUG_BENCH"
    }
}
