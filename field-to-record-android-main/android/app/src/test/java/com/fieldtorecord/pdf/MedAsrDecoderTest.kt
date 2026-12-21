package com.fieldtorecord.pdf

import org.json.JSONArray
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import kotlin.math.PI
import kotlin.math.min
import kotlin.math.sin

class MedAsrDecoderTest {

    private fun findAsset(relPath: String): File {
        val candidates = listOf(
            File("src/main/assets/$relPath"),
            File("app/src/main/assets/$relPath"),
            File("field-to-record-android-main/android/app/src/main/assets/$relPath"),
        )
        return candidates.firstOrNull { it.isFile }
            ?: error("Could not locate asset $relPath from cwd=${File(".").absolutePath}")
    }

    private fun loadVocab(): List<String> {
        val arr = JSONArray(findAsset("medasr/medasr_vocab.json").readText(Charsets.UTF_8))
        return List(arr.length()) { arr.getString(it) }
    }

    private fun loadLexicon(): LoadedMedLexicon =
        MedAsrLexicon.parse(findAsset("medasr/med_lexicon.json").readText(Charsets.UTF_8))

    private fun computeWer(reference: String, hypothesis: String): Double {
        val ref = reference.lowercase().split(Regex("[^a-z0-9]+")).filter { it.isNotEmpty() }
        val hyp = hypothesis.lowercase().split(Regex("[^a-z0-9]+")).filter { it.isNotEmpty() }
        if (ref.isEmpty()) return if (hyp.isEmpty()) 0.0 else 1.0
        val dp = Array(ref.size + 1) { IntArray(hyp.size + 1) }
        for (i in 0..ref.size) dp[i][0] = i
        for (j in 0..hyp.size) dp[0][j] = j
        for (i in 1..ref.size) {
            for (j in 1..hyp.size) {
                val cost = if (ref[i - 1] == hyp[j - 1]) 0 else 1
                dp[i][j] = min(
                    min(dp[i - 1][j] + 1, dp[i][j - 1] + 1),
                    dp[i - 1][j - 1] + cost,
                )
            }
        }
        return dp[ref.size][hyp.size].toDouble() / ref.size.toDouble()
    }

    @Test
    fun loadsSharedMedLexiconAsset() {
        val lexicon = loadLexicon()
        assertTrue(lexicon.brands.contains("dolo"))
        assertTrue(lexicon.brands.contains("calpol"))
        assertTrue(lexicon.brands.contains("ecosprin"))
        assertTrue(lexicon.brands.contains("augmentin"))
        assertTrue(lexicon.brands.contains("combiflam"))
        assertTrue(lexicon.brands.contains("deriphyllin"))
        assertTrue(lexicon.generics.contains("metformin"))
        assertTrue(lexicon.generics.contains("paracetamol"))
        assertFalse(lexicon.brands.contains("pan")) // require_strength_or_cue=true
        assertEquals("Calpol", lexicon.phoneticPhrases["call pole"])
        assertEquals("Ecosprin", lexicon.knownTypos["echosprin"])
    }

    @Test
    fun earlyPrefixAndFuzzyHotwordBoostingWork() {
        val decoder = MedAsrCtcBeamDecoder(
            vocabulary = loadVocab(),
            lexicon = loadLexicon(),
            customTerms = listOf("Apollo Hospital", "Glycomet"),
        )
        // Dead zone removed: 2-char and 3-char prefixes of medical terms now receive positive score.
        assertTrue("2-char prefix 'pa' should boost", decoder.hotwordScore("\u2581pa") > 0.0)
        assertTrue("3-char prefix 'par' should boost", decoder.hotwordScore("\u2581par") > decoder.hotwordScore("\u2581pa"))
        assertTrue("1-edit phonetic slip 'paracetemol' should retain fuzzy boost", decoder.hotwordScore("\u2581paracetemol ") > 0.4)
        assertTrue("1-edit phonetic slip 'ibuprofin' should retain fuzzy boost", decoder.hotwordScore("\u2581ibuprofin ") > 0.4)
        assertTrue("exact word should outscore 1-edit fuzzy slip", decoder.hotwordScore("\u2581paracetamol ") > decoder.hotwordScore("\u2581paracetemol "))
        assertEquals("paracetamol", MedAsrClinicalItn.normalize("paracetomal", loadLexicon()))
        assertTrue("custom term should boost", decoder.hotwordScore("\u2581glycomet ") > 0.7)
    }

    @Test
    fun shortClinicalAbbreviationsBoostWithoutContext() {
        val decoder = MedAsrCtcBeamDecoder(vocabulary = loadVocab(), lexicon = loadLexicon())
        for (abbr in listOf("txa", "spo2", "gcs", "rosc", "ecg", "bp", "hr", "rr", "iv", "po", "sl", "mg", "mcg")) {
            val score = decoder.hotwordScore("\u2581$abbr ")
            assertTrue("Abbrev '$abbr' should boost at sentence start, got $score", score >= 0.40)
        }
        // In-context boost should be strictly higher than standalone.
        assertTrue(decoder.hotwordScore("\u2581given txa ") > decoder.hotwordScore("\u2581txa "))
    }

    @Test
    fun nBestRescoringPrefersMedicalTermsButNeverFlipsLasaPairs() {
        val decoder = MedAsrCtcBeamDecoder(vocabulary = loadVocab(), lexicon = loadLexicon())

        // 1. Clean medical term beats fragmented phonetic spelling.
        val rescored = decoder.rescoreCandidates(
            listOf(
                "given para set a mall 650 mg" to -10.0,
                "given paracetamol 650 mg" to -10.4,
            ),
        )
        assertEquals("given paracetamol 650 mg", rescored[0].first)

        // 2. LASA safety guard: never flip acoustic leader to a competing LASA peer.
        val lasaPairs = listOf(
            "epinephrine" to "ephedrine",
            "morphine" to "hydromorphone",
            "hydralazine" to "hydroxyzine",
            "lorazepam" to "diazepam",
        )
        for ((leader, peer) in lasaPairs) {
            val result = decoder.rescoreCandidates(
                listOf(
                    "given $leader 1 mg IV" to -8.0,
                    "given $peer 1 mg IV" to -8.05,
                ),
            )
            assertTrue(
                "LASA guard must keep acoustic leader '$leader', got '${result[0].first}'",
                result[0].first.contains(leader, ignoreCase = true),
            )
        }
    }

    @Test
    fun benchmarkIndianEmsMedicalTermsBeforeVsAfter() {
        val lexicon = loadLexicon()
        val decoder = MedAsrCtcBeamDecoder(
            vocabulary = loadVocab(),
            lexicon = lexicon,
            customTerms = listOf("Apollo Hospital"),
        )

        data class Case(val rawAsr: String, val reference: String, val targetTerms: List<String>)
        val cases = listOf(
            Case("given dolo-650 mg po", "given Dolo 650 mg PO", listOf("dolo", "650", "po")),
            Case("given call pole 650 mg", "given Calpol 650 mg", listOf("calpol", "650")),
            Case("administered para set a mall six fifty mg", "administered paracetamol 650 mg", listOf("paracetamol", "650")),
            Case("started echosprin 75 mg po", "started Ecosprin 75 mg PO", listOf("ecosprin", "75", "po")),
            Case("started eco sprin 150 mg", "started Ecosprin 150 mg", listOf("ecosprin", "150")),
            Case("given augmentin-625 mg po", "given Augmentin 625 mg PO", listOf("augmentin", "625", "po")),
            Case("given combi flam tablet", "given Combiflam tablet", listOf("combiflam")),
            Case("nebulized duo lin", "nebulized Duolin", listOf("duolin")),
            Case("given sorbitrat 5 mg s l", "given Sorbitrate 5 mg SL", listOf("sorbitrate", "sl")),
            Case("given astalin inhaler", "given Asthalin inhaler", listOf("asthalin")),
            Case("given deriphylin injection", "given Deriphyllin injection", listOf("deriphyllin")),
            Case("given lasix 40 mg i v", "given Lasix 40 mg IV", listOf("lasix", "iv")),
            Case("given avil 25 mg i m", "given Avil 25 mg IM", listOf("avil", "im")),
            Case("takes pan d daily", "takes Pan-D daily", listOf("pan-d")),
            Case("takes glycomit 500 mg", "takes Glycomet 500 mg", listOf("glycomet")),
            Case("given on dan sa tron 4 mg i v", "given ondansetron 4 mg IV", listOf("ondansetron", "iv")),
            Case("given sal but a mol nebulizer", "given salbutamol nebulizer", listOf("salbutamol")),
            Case("given nitroglycerine 0.4 mg s l", "given nitroglycerin 0.4 mg SL", listOf("nitroglycerin", "sl")),
            Case("s p o 2 92 percent", "SpO2 92%", listOf("spo2")),
            Case("g c s 14 and e c g obtained", "GCS 14 and ECG obtained", listOf("gcs", "ecg")),
            Case("t x a 1000 mg i v bolus", "TXA 1000 mg IV bolus", listOf("txa", "iv")),
            Case("r o s c achieved b p 110 over 70", "ROSC achieved BP 110/70", listOf("rosc", "bp")),
            Case("transporting to apollo hospital h r 98 r r 18", "transporting to Apollo Hospital HR 98 RR 18", listOf("apollo", "hr", "rr")),
            Case("given tylenal and zofran and narcan", "given Tylenol and Zofran and Narcan", listOf("tylenol", "zofran", "narcan")),
            Case("given aspirin 325 mg p o and epipen", "given aspirin 325 mg PO and EpiPen", listOf("aspirin", "po", "epipen")),
        )

        var werBeforeSum = 0.0
        var werAfterSum = 0.0
        var totalTerms = 0
        var recallBefore = 0
        var recallAfter = 0
        val startNs = System.nanoTime()

        for (c in cases) {
            val after = MedAsrClinicalItn.normalize(c.rawAsr, lexicon, listOf("Apollo Hospital"))
            werBeforeSum += computeWer(c.reference, c.rawAsr)
            werAfterSum += computeWer(c.reference, after)
            val rawLow = c.rawAsr.lowercase()
            val afterLow = after.lowercase()
            for (term in c.targetTerms) {
                totalTerms++
                if (rawLow.contains(term)) recallBefore++
                if (afterLow.contains(term)) recallAfter++
            }
        }
        val elapsedMs = (System.nanoTime() - startNs) / 1_000_000.0
        val meanWerBefore = werBeforeSum / cases.size
        val meanWerAfter = werAfterSum / cases.size
        val recBeforePct = 100.0 * recallBefore / totalTerms
        val recAfterPct = 100.0 * recallAfter / totalTerms

        println(
            "BENCHMARK (${cases.size} Indian/EMS cases): " +
                "WER %.1f%% -> %.1f%% | Term Recall %.1f%% -> %.1f%% | ITN total %.2f ms"
                    .format(meanWerBefore * 100, meanWerAfter * 100, recBeforePct, recAfterPct, elapsedMs),
        )
        assertTrue("Expected WER to drop sharply ($meanWerBefore -> $meanWerAfter)", meanWerAfter < meanWerBefore * 0.4)
        assertTrue("Expected Term Recall >= 95% (got $recAfterPct%)", recAfterPct >= 95.0)
        // Confirm N-best rescoring latency & accuracy with decoder instance.
        val tRescore = System.nanoTime()
        val rescored = decoder.rescoreCandidates(
            listOf(
                "given para set a mall 650 mg i v" to -9.0,
                "given paracetamol 650 mg IV" to -9.3,
            ),
        )
        val rescoreMs = (System.nanoTime() - tRescore) / 1_000_000.0
        println("RESCORE LATENCY: %.2f ms -> winner='%s'".format(rescoreMs, rescored[0].first))
        assertTrue(rescored[0].first.contains("paracetamol", ignoreCase = true))
    }

    @Test
    fun benchmarkBeamDecoderLatencyLegacyVsUpgraded() {
        val vocab = loadVocab()
        val lexicon = loadLexicon()
        val timeSteps = 80
        val vSize = vocab.size
        val logits = FloatArray(timeSteps * vSize) { -8.0f }
        // Emit blank on most frames, with synthetic token peaks spelling a short sequence.
        val patternIds = listOf(
            vocab.indexOf("\u2581g"),
            vocab.indexOf("i"),
            vocab.indexOf("ve"),
            vocab.indexOf("\u2581pa"),
            vocab.indexOf("ra"),
            vocab.indexOf("ce"),
            vocab.indexOf("t"),
            vocab.indexOf("am"),
            vocab.indexOf("ol"),
        ).filter { it > 0 }
        for (t in 0 until timeSteps) {
            logits[t * vSize] = 4.0f // blank
            if (t >= 4 && (t - 4) % 4 == 0) {
                val pIdx = (t - 4) / 4
                if (pIdx < patternIds.size) {
                    logits[t * vSize] = -2.0f
                    logits[t * vSize + patternIds[pIdx]] = 5.0f
                }
            }
        }

        val legacy = MedAsrCtcBeamDecoder(vocabulary = vocab, lexicon = null, beamWidth = 16, topK = 12)
        val upgraded = MedAsrCtcBeamDecoder(vocabulary = vocab, lexicon = lexicon, beamWidth = 28, topK = 20)

        val t0 = System.nanoTime()
        val legacyRes = legacy.decodeDetailed(logits, timeSteps)
        val legacyMs = (System.nanoTime() - t0) / 1_000_000.0

        val t1 = System.nanoTime()
        val upgradedRes = upgraded.decodeDetailed(logits, timeSteps)
        val upgradedMs = (System.nanoTime() - t1) / 1_000_000.0

        println("BEAM DECODE (T=$timeSteps): legacy(16/12)=%.2f ms '%s' | upgraded(28/20)=%.2f ms '%s'".format(legacyMs, legacyRes.text, upgradedMs, upgradedRes.text))
        assertTrue(upgradedRes.text.isNotBlank())
        assertTrue("Upgraded decode should stay fast on JVM (< 2000 ms), got $upgradedMs", upgradedMs < 2000.0)
    }

    @Test
    fun sileroVadSegmenterGatesSilenceAndSplitsLongAudio() {
        val sr = 16000
        val frame = 512
        // 30 seconds: 2s silence, 10s speech, 3s silence, 10s speech, 5s silence.
        val totalSamples = 30 * sr
        val audio = FloatArray(totalSamples) { 0.01f }
        val speechProbByFrame = BooleanArray(totalSamples / frame) { f ->
            val t = (f * frame).toDouble() / sr
            (t in 2.0..12.0) || (t in 15.0..25.0)
        }
        var cursor = 0
        val fakeVad = object : VadBackend {
            override fun reset() { cursor = 0 }
            override fun speechProbability(frame: FloatArray): Float {
                val p = if (cursor < speechProbByFrame.size && speechProbByFrame[cursor]) 0.92f else 0.05f
                cursor++
                return p
            }
        }
        val segmenter = SileroVadSegmenter(fakeVad, sampleRate = sr, frameSamples = frame)
        val res = segmenter.segment(audio)
        assertEquals(2, res.chunks.size)
        assertEquals(2, res.metrics.segmentCount)
        assertTrue("Should trim > 7s of silence, trimmed=${res.metrics.trimmedSilenceS}", res.metrics.trimmedSilenceS > 7.0)
        assertTrue("Each speech chunk should be ~10-12s", res.chunks.all { it.size in (9 * sr)..(13 * sr) })
    }

    @Test
    fun denoiserProtectsHighFrequencyFricativeSpeechEnergy() {
        val sr = 16000
        val samples = FloatArray(sr * 2) { i ->
            val t = i.toDouble() / sr
            // Simulate speech with strong 4.2 kHz fricative component ('s'/'f'/'t').
            (0.15 * sin(2.0 * PI * 4200.0 * t)).toFloat()
        }
        val res = MedAsrDenoiser.process(samples, sr)
        // With highVocalBin raised to 5000 Hz, 4.2 kHz speech consonants must NOT be flagged as non_vocal_noise.
        assertTrue(
            "4.2 kHz consonant energy should not trigger non_vocal_noise, got ${res.filteredSegments}",
            res.filteredSegments.none { it.reason == "non_vocal_noise" },
        )
    }
}
