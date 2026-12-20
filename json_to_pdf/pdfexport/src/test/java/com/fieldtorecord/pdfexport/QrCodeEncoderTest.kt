package com.fieldtorecord.pdfexport

import com.fieldtorecord.pdfexport.engine.QrCodeEncoder
import com.fieldtorecord.pdfexport.mapper.JsonToPdfMapper
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class QrCodeEncoderTest {
    @Test
    fun formatAndVersionBitsMatchIso18004Vectors() {
        assertEquals(0x77C4, QrCodeEncoder.computeFormatBitsEcL(0))
        assertEquals(0x07C94, QrCodeEncoder.computeVersionBits(7))
    }

    @Test
    fun encodesFinderPatternsAndDarkModule() {
        val m = QrCodeEncoder.encode("CORTEX_NOVA|0123456789abcdef|LOCALLY SEALED")
        val n = m.size
        assertTrue(n >= 29)
        assertTrue(m[0][0])
        assertTrue(m[0][n - 1])
        assertTrue(m[n - 1][0])
        assertTrue(m[n - 8][8])
    }

    @Test
    fun mapperHandlesSpecialCharsEmptyArraysAndLongHashes() {
        val longHash = "a".repeat(64)
        val json = """
            {
              "documentTitle": "Cortex Nova · Emergency Handover",
              "documentId": "ENC-<42>&\"1\"",
              "statusTag": "LOCAL SEAL",
              "statusSeverity": "CRITICAL",
              "alerts": ["SpO2 < 90% & BP > 180/120"],
              "metadataPairs": [],
              "tables": [],
              "textSections": [
                {"heading": "Prior Conditions", "body": "Diabetes & HTN <controlled>"},
                {"heading": "Raw Dictation", "body": "Given Calpol 650 PO"}
              ],
              "sealSection": {
                "title": "Audit Seal",
                "entries": [{"key": "Block Hash", "value": "$longHash"}]
              }
            }
        """.trimIndent()
        val mapper = JsonToPdfMapper()
        val parsed = mapper.parse(json)
        val blocks = mapper.toBlocks(parsed)
        assertTrue(parsed.alerts[0].contains("< 90%"))
        assertTrue(blocks.isNotEmpty())
        assertEquals(64, parsed.sealSection?.entries?.first()?.second?.length)
    }
}
