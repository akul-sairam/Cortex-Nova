package com.fieldtorecord.pdfexport

import com.fieldtorecord.pdfexport.engine.PdfConfig
import com.fieldtorecord.pdfexport.engine.PdfMeasurePass
import com.fieldtorecord.pdfexport.mapper.JsonToPdfMapper
import com.fieldtorecord.pdfexport.model.TableBlock
import org.junit.Assert.*
import org.junit.Test
import java.time.ZoneOffset

class JsonToPdfMapperTest {
    private val mapper = JsonToPdfMapper(ZoneOffset.UTC)

    @Test fun fullFixtureMapsAndPaginate() {
        val input = mapper.parse(TestJsonFixtures.FULL_STRUCTURED_JSON)
        assertEquals("EMS-2026-000123", input.documentId)
        assertEquals("VERIFIED", input.statusTag)
        assertEquals(2, input.alerts.size)
        assertEquals(6, input.metadataPairs.size)
        assertEquals(2, input.tables.size)
        val blocks = mapper.toBlocks(input)
        val stats = PdfMeasurePass.measure(blocks, PdfConfig())
        assertTrue(stats.totalPages >= 1)
    }

    @Test fun stressFixtureProducesMultiplePages() {
        val input = mapper.parse(TestJsonFixtures.MULTIPAGE_STRESS_JSON)
        val blocks = mapper.toBlocks(input)
        val stats = PdfMeasurePass.measure(blocks)
        assertTrue(stats.totalPages >= 2)
        assertEquals(35, (blocks.filterIsInstance<TableBlock>().first().rows.size))
    }

    @Test fun sparseFixtureUsesFallbacks() {
        val input = mapper.parse(TestJsonFixtures.SPARSE_NULL_JSON)
        assertEquals("Untitled Report", input.documentTitle)
        assertEquals("UNASSIGNED", input.documentId)
        assertEquals("Unspecified time", input.generatedAt)
        assertEquals("UNSPECIFIED", input.statusTag)
        assertEquals("None recorded", input.tables.first().rows.first().first())
    }

    @Test fun malformedJsonFailsClearly() {
        val error = assertThrows(IllegalArgumentException::class.java) {
            mapper.parse("{ definitely not json")
        }
        assertTrue(error.message!!.contains("Malformed JSON"))
    }
}
