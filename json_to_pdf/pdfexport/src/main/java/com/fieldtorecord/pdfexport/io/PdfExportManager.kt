package com.fieldtorecord.pdfexport.io

import android.content.Context
import android.net.Uri
import com.fieldtorecord.pdfexport.engine.NativePdfRenderer
import com.fieldtorecord.pdfexport.engine.PdfConfig
import com.fieldtorecord.pdfexport.mapper.JsonToPdfMapper
import com.fieldtorecord.pdfexport.model.PdfBlock
import com.fieldtorecord.pdfexport.model.PdfDocumentInput
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.io.OutputStream
import java.time.ZoneId

sealed interface PdfExportResult {
    data class Success(
        val uri: Uri?,
        val filePath: String?,
        val fileName: String,
        val pageCount: Int,
        val sizeBytes: Long,
        val durationMs: Long,
    ) : PdfExportResult

    data class Failure(val message: String, val cause: Throwable? = null) : PdfExportResult
}

object PdfExportManager {
    suspend fun exportJsonToDownloads(
        context: Context,
        jsonString: String,
        fileNamePrefix: String = "report",
        config: PdfConfig = PdfConfig(),
        zoneId: ZoneId = ZoneId.systemDefault(),
    ): PdfExportResult = withContext(Dispatchers.IO) {
        val started = System.currentTimeMillis()
        try {
            val mapper = JsonToPdfMapper(zoneId)
            val (input, blocks) = withContext(Dispatchers.Default) {
                val parsed = mapper.parse(jsonString)
                parsed to mapper.toBlocks(parsed)
            }
            val fileName = PdfFileWriter.sanitizeFileName(fileNamePrefix)
            val destination = PdfFileWriter.openDownloadDestination(context, fileName)
            val result = renderMapped(input, blocks, destination.stream, config)
            val size = if (destination.uri != null) {
                context.contentResolver.openAssetFileDescriptor(destination.uri, "r")?.use { it.length } ?: 0L
            } else if (!destination.filePath.isNullOrBlank()) {
                File(destination.filePath).length()
            } else 0L
            PdfExportResult.Success(destination.uri, destination.filePath, fileName, result.pageCount, size,
                System.currentTimeMillis() - started)
        } catch (t: Throwable) {
            PdfExportResult.Failure("PDF export failed: ${t.message ?: t.javaClass.simpleName}", t)
        }
    }

    suspend fun exportJsonToCache(
        context: Context,
        jsonString: String,
        fileNamePrefix: String = "report",
        config: PdfConfig = PdfConfig(),
        zoneId: ZoneId = ZoneId.systemDefault(),
    ): PdfExportResult = withContext(Dispatchers.IO) {
        val started = System.currentTimeMillis()
        try {
            val mapper = JsonToPdfMapper(zoneId)
            val (input, blocks) = withContext(Dispatchers.Default) {
                val parsed = mapper.parse(jsonString)
                parsed to mapper.toBlocks(parsed)
            }
            val fileName = PdfFileWriter.sanitizeFileName(fileNamePrefix)
            val (file, stream) = PdfFileWriter.writeToCache(context, fileName)
            val result = renderMapped(input, blocks, stream, config)
            PdfExportResult.Success(null, file.absolutePath, fileName, result.pageCount, file.length(),
                System.currentTimeMillis() - started)
        } catch (t: Throwable) {
            PdfExportResult.Failure("PDF export failed: ${t.message ?: t.javaClass.simpleName}", t)
        }
    }

    suspend fun renderJsonToStream(
        jsonString: String,
        outputStream: OutputStream,
        config: PdfConfig = PdfConfig(),
        zoneId: ZoneId = ZoneId.systemDefault(),
    ) = withContext(Dispatchers.Default) {
        val mapper = JsonToPdfMapper(zoneId)
        val input = mapper.parse(jsonString)
        val blocks = mapper.toBlocks(input)
        NativePdfRenderer.render(
            blocks,
            outputStream,
            config,
            input.documentId,
            input.statusTag,
            input.generatedAt,
        )
    }

    private fun renderMapped(
        input: PdfDocumentInput,
        blocks: List<PdfBlock>,
        stream: OutputStream,
        config: PdfConfig,
    ) = stream.use {
        NativePdfRenderer.render(
            blocks,
            it,
            config,
            input.documentId,
            input.statusTag,
            input.generatedAt,
        )
    }
}
