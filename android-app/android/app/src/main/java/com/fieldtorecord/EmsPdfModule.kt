package com.fieldtorecord

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.os.Bundle
import android.os.CancellationSignal
import android.os.ParcelFileDescriptor
import android.print.PageRange
import android.print.PrintAttributes
import android.print.PrintDocumentAdapter
import android.print.PrintDocumentInfo
import android.print.PrintManager
import android.util.Base64
import androidx.core.content.FileProvider
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.UiThreadUtil
import java.io.File
import java.io.FileInputStream
import java.io.FileOutputStream

/**
 * Native Android module providing:
 * - Handover PDF persistence in app cache
 * - Native PdfRenderer page-by-page preview bitmaps
 * - FileProvider Share Sheet (ACTION_SEND) & external PDF viewer (ACTION_VIEW)
 * - Android PrintManager integration for wireless triage / ED printers
 * - Secure cleanup of temporary recorded audio files
 */
class EmsPdfModule(private val reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = "EmsPdfModule"

    private fun resolveFile(uriOrPath: String): File {
        val clean = if (uriOrPath.startsWith("file://")) uriOrPath.removePrefix("file://") else uriOrPath
        return File(clean)
    }

    @ReactMethod
    fun savePdfBase64(base64Data: String, fileName: String, promise: Promise) {
        try {
            val safeName = fileName.replace(Regex("[^a-zA-Z0-9._-]"), "_")
            val outDir = File(reactContext.cacheDir, "handovers")
            if (!outDir.exists()) outDir.mkdirs()
            val outFile = File(outDir, safeName)
            val pdfBytes = Base64.decode(base64Data, Base64.DEFAULT)
            FileOutputStream(outFile).use { fos ->
                fos.write(pdfBytes)
                fos.flush()
            }
            promise.resolve(outFile.absolutePath)
        } catch (e: Exception) {
            promise.reject("PDF_SAVE_ERROR", e.message, e)
        }
    }

    @ReactMethod
    fun renderPdfPages(filePath: String, promise: Promise) {
        try {
            val file = resolveFile(filePath)
            if (!file.exists()) {
                promise.reject("PDF_NOT_FOUND", "PDF file does not exist at $filePath")
                return
            }

            val pagesDir = File(reactContext.cacheDir, "pdf_pages")
            if (pagesDir.exists()) {
                pagesDir.listFiles()?.forEach { it.delete() }
            } else {
                pagesDir.mkdirs()
            }

            val result = Arguments.createArray()
            ParcelFileDescriptor.open(file, ParcelFileDescriptor.MODE_READ_ONLY).use { pfd ->
                PdfRenderer(pfd).use { renderer ->
                    val scale = 2.0f
                    for (i in 0 until renderer.pageCount) {
                        renderer.openPage(i).use { page ->
                            val width = (page.width * scale).toInt().coerceAtLeast(1)
                            val height = (page.height * scale).toInt().coerceAtLeast(1)
                            val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
                            val canvas = Canvas(bitmap)
                            canvas.drawColor(Color.WHITE)
                            page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)

                            val imgFile = File(pagesDir, "page_${i + 1}_${System.currentTimeMillis()}.png")
                            FileOutputStream(imgFile).use { fos ->
                                bitmap.compress(Bitmap.CompressFormat.PNG, 95, fos)
                            }
                            bitmap.recycle()

                            val entry = Arguments.createMap().apply {
                                putInt("page", i + 1)
                                putString("uri", "file://${imgFile.absolutePath}")
                                putInt("width", width)
                                putInt("height", height)
                            }
                            result.pushMap(entry)
                        }
                    }
                }
            }
            promise.resolve(result)
        } catch (e: Exception) {
            promise.reject("PDF_RENDER_ERROR", e.message, e)
        }
    }

    @ReactMethod
    fun openExternalPdf(filePath: String, promise: Promise) {
        try {
            val file = resolveFile(filePath)
            if (!file.exists()) {
                promise.reject("PDF_NOT_FOUND", "PDF file missing: $filePath")
                return
            }
            val authority = "${reactContext.packageName}.fileprovider"
            val uri = FileProvider.getUriForFile(reactContext, authority, file)
            val intent = Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(uri, "application/pdf")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            reactContext.startActivity(intent)
            promise.resolve(true)
        } catch (e: ActivityNotFoundException) {
            promise.reject("NO_PDF_VIEWER", "No external PDF viewer installed on device.", e)
        } catch (e: Exception) {
            promise.reject("PDF_OPEN_ERROR", e.message, e)
        }
    }

    @ReactMethod
    fun sharePdf(filePath: String, title: String, promise: Promise) {
        try {
            val file = resolveFile(filePath)
            if (!file.exists()) {
                promise.reject("PDF_NOT_FOUND", "PDF file missing: $filePath")
                return
            }
            val authority = "${reactContext.packageName}.fileprovider"
            val uri = FileProvider.getUriForFile(reactContext, authority, file)
            val sendIntent = Intent(Intent.ACTION_SEND).apply {
                type = "application/pdf"
                putExtra(Intent.EXTRA_STREAM, uri)
                putExtra(Intent.EXTRA_SUBJECT, title)
                putExtra(Intent.EXTRA_TEXT, "MedicScribe EMS Clinical Handover PDF: $title")
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            }
            val chooser = Intent.createChooser(sendIntent, title).apply {
                addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
            }
            reactContext.startActivity(chooser)
            promise.resolve(true)
        } catch (e: Exception) {
            promise.reject("PDF_SHARE_ERROR", e.message, e)
        }
    }

    @ReactMethod
    fun printPdf(filePath: String, jobName: String, promise: Promise) {
        val file = resolveFile(filePath)
        if (!file.exists()) {
            promise.reject("PDF_NOT_FOUND", "PDF file missing: $filePath")
            return
        }
        val activity = reactContext.currentActivity
        if (activity == null) {
            promise.reject("NO_ACTIVITY", "Active Android Activity required for PrintManager.")
            return
        }

        UiThreadUtil.runOnUiThread {
            try {
                val printManager = activity.getSystemService(Context.PRINT_SERVICE) as PrintManager
                val adapter = object : PrintDocumentAdapter() {
                    override fun onLayout(
                        oldAttributes: PrintAttributes?,
                        newAttributes: PrintAttributes,
                        cancellationSignal: CancellationSignal?,
                        callback: LayoutResultCallback,
                        extras: Bundle?
                    ) {
                        if (cancellationSignal?.isCanceled == true) {
                            callback.onLayoutCancelled()
                            return
                        }
                        val info = PrintDocumentInfo.Builder(file.name)
                            .setContentType(PrintDocumentInfo.CONTENT_TYPE_DOCUMENT)
                            .setPageCount(PrintDocumentInfo.PAGE_COUNT_UNKNOWN)
                            .build()
                        callback.onLayoutFinished(info, newAttributes != oldAttributes)
                    }

                    override fun onWrite(
                        pages: Array<out PageRange>,
                        destination: ParcelFileDescriptor,
                        cancellationSignal: CancellationSignal?,
                        callback: WriteResultCallback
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
                        } catch (e: Exception) {
                            callback.onWriteFailed(e.message)
                        }
                    }
                }
                printManager.print(jobName, adapter, PrintAttributes.Builder().build())
                promise.resolve(true)
            } catch (e: Exception) {
                promise.reject("PDF_PRINT_ERROR", e.message, e)
            }
        }
    }

    @ReactMethod
    fun deleteFileIfExists(uriOrPath: String, promise: Promise) {
        try {
            val file = resolveFile(uriOrPath)
            val deleted = if (file.exists()) file.delete() else false
            promise.resolve(deleted)
        } catch (e: Exception) {
            promise.resolve(false)
        }
    }
}
