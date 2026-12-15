package com.fieldtorecord.pdfexport

import android.graphics.Bitmap
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.fieldtorecord.pdfexport.engine.PdfMeasurePass
import com.fieldtorecord.pdfexport.io.PdfExportManager
import com.fieldtorecord.pdfexport.io.PdfExportResult
import com.fieldtorecord.pdfexport.io.PdfFileWriter
import com.fieldtorecord.pdfexport.mapper.JsonToPdfMapper
import kotlinx.coroutines.runBlocking
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

@RunWith(AndroidJUnit4::class)
class PdfExportInstrumentedTest {
    private val context = ApplicationProvider.getApplicationContext<android.content.Context>()

    @Test
    fun allFixturesRenderValidPdf() = runBlocking {
        val fixtures = listOf(
            AndroidTestFixtures.FULL_STRUCTURED_JSON,
            AndroidTestFixtures.MULTIPAGE_STRESS_JSON,
            AndroidTestFixtures.SPARSE_NULL_JSON,
        )
        fixtures.forEachIndexed { index, json ->
            val result = PdfExportManager.exportJsonToCache(context, json, "test_$index")
            assertTrue(result is PdfExportResult.Success)
        }
    }

    @Test
    fun cachePdfHasMagicHeaderAndRendersPageZero() = runBlocking {
        val result = PdfExportManager.exportJsonToCache(
            context,
            AndroidTestFixtures.FULL_STRUCTURED_JSON,
            "render-check",
        )
        val success = result as PdfExportResult.Success
        val file = File(success.filePath!!)
        assertTrue(file.exists())
        assertTrue(file.length() > 0)
        assertEquals('%'.code.toByte(), file.readBytes().first())
        assertTrue(file.readBytes().copyOfRange(0, 5).toString(Charsets.US_ASCII).startsWith("%PDF-"))

        val descriptor = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
        descriptor.use {
            PdfRenderer(it).use { renderer ->
                val mapper = JsonToPdfMapper()
                val blocks = mapper.toBlocks(mapper.parse(AndroidTestFixtures.FULL_STRUCTURED_JSON))
                val expected = PdfMeasurePass.measure(blocks).totalPages
                assertTrue(renderer.pageCount >= 1)
                assertEquals(expected, renderer.pageCount)
                val page = renderer.openPage(0)
                val bitmap = Bitmap.createBitmap(612, 792, Bitmap.Config.ARGB_8888)
                page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                page.close()
                bitmap.recycle()
            }
        }
    }

    @Test
    fun filenameSanitizationIsStrict() {
        assertEquals("safe_name-1.pdf", PdfFileWriter.sanitizeFileName(" safe/name-1!? "))
        assertEquals("report.pdf", PdfFileWriter.sanitizeFileName("   ", "report"))
    }
}
