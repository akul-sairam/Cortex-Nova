package com.fieldtorecord.pdfexport

import android.graphics.Bitmap
import android.graphics.pdf.PdfRenderer
import android.os.ParcelFileDescriptor
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.fieldtorecord.pdfexport.engine.PageSize
import com.fieldtorecord.pdfexport.engine.PdfConfig
import com.fieldtorecord.pdfexport.io.PdfExportManager
import com.fieldtorecord.pdfexport.io.PdfExportResult
import com.fieldtorecord.pdfexport.io.PdfFileWriter
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import java.io.File

@RunWith(AndroidJUnit4::class)
class PdfExportInstrumentedTest {
    private val context = ApplicationProvider.getApplicationContext<android.content.Context>()

    @Test
    fun samplePayloadRendersValidPdfWithWatermarkAndA4() = runBlocking {
        val sampleJson = """
            {
              "resourceType": "Bundle",
              "encounterId": "LOC-INST-1",
              "timestamp": "2026-12-22T10:15:00Z",
              "unit": "Medic 1",
              "clinician": "Field Paramedic",
              "chiefComplaint": "Chest pain and nausea",
              "auditHash": "UNSEALED-OFFLINE",
              "entry": [
                {
                  "resource": "MedicationAdministration",
                  "drug": "ondansetron",
                  "dosage": { "value": 4, "unit": "mg", "route": "IV" },
                  "status": "COMPLETED",
                  "effectiveTime": "10:14"
                }
              ],
              "allergiesStructured": [
                { "allergen": "Penicillin", "reaction": "Rash", "severity": "MODERATE" }
              ],
              "recordMeta": { "verification_status": "UNVERIFIED", "schema_version": "v2" }
            }
        """.trimIndent()

        val result = PdfExportManager.exportJsonToCache(
            context = context,
            jsonString = sampleJson,
            fileNamePrefix = "updated-render-check",
            config = PdfConfig(pageSize = PageSize.A4, watermark = "DRAFT - UNSEALED"),
        )
        val success = result as PdfExportResult.Success
        val file = File(success.filePath!!)
        assertTrue(file.exists())
        assertTrue(file.length() > 500)
        assertTrue(file.readBytes().copyOfRange(0, 5).toString(Charsets.US_ASCII).startsWith("%PDF-"))

        val descriptor = ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY)
        descriptor.use {
            PdfRenderer(it).use { renderer ->
                assertTrue(renderer.pageCount >= 1)
                val page = renderer.openPage(0)
                val bitmap = Bitmap.createBitmap(595, 842, Bitmap.Config.ARGB_8888)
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
