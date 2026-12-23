package com.fieldtorecord.pdf

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class TwoPassEnsembleHelperTest {

    @Test
    fun triggersPass2ForHighRiskClinicalTerms() {
        assertTrue(TwoPassEnsembleHelper.shouldVerifyChunkWithMedAsr("Given aspirin 325 mg PO", 32000))
        assertTrue(TwoPassEnsembleHelper.shouldVerifyChunkWithMedAsr("BP 145 over 92 and SpO2 96%", 32000))
        assertTrue(TwoPassEnsembleHelper.shouldVerifyChunkWithMedAsr("Started naloxone 2 mg IV", 32000))
    }

    @Test
    fun triggersPass2WhenWhisperBlankOnSpeechChunk() {
        assertTrue(TwoPassEnsembleHelper.shouldVerifyChunkWithMedAsr("", 16000))
        assertTrue(TwoPassEnsembleHelper.shouldVerifyChunkWithMedAsr("  ", 24000))
        assertFalse(TwoPassEnsembleHelper.shouldVerifyChunkWithMedAsr("", 4000))
    }

    @Test
    fun skipsPass2ForPlainNonClinicalSpeech() {
        assertFalse(TwoPassEnsembleHelper.shouldVerifyChunkWithMedAsr("Patient arrived walking calmly with family", 32000))
    }

    @Test
    fun mergesWhisperAndMedAsrPreferringClinicalMatch() {
        val (chosenBlank, altsBlank) = TwoPassEnsembleHelper.mergeChunkTranscript("", "aspirin 325 mg")
        assertEquals("aspirin 325 mg", chosenBlank)
        assertEquals(listOf("aspirin 325 mg"), altsBlank)

        val (chosenClinical, altsClinical) = TwoPassEnsembleHelper.mergeChunkTranscript(
            "given ask prin",
            "given aspirin 325 mg",
        )
        assertEquals("given aspirin 325 mg", chosenClinical)
        assertEquals(2, altsClinical.size)

        val (chosenSame, altsSame) = TwoPassEnsembleHelper.mergeChunkTranscript(
            "BP 120 over 80",
            "bp 120 over 80",
        )
        assertEquals("BP 120 over 80", chosenSame)
        assertEquals(listOf("BP 120 over 80"), altsSame)
    }
}
