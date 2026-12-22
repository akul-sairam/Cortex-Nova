package com.fieldtorecord.pdfexport.io

import android.content.Context
import android.content.res.AssetFileDescriptor
import android.net.Uri
import com.fieldtorecord.pdfexport.engine.NativePdfRenderer
import com.fieldtorecord.pdfexport.engine.PdfConfig
import com.fieldtorecord.pdfexport.mapper.JsonToPdfMapper
import com.fieldtorecord.pdfexport.model.PdfBlock
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.io.File
import java.io.OutputStream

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
    ): PdfExportResult = withContext(Dispatchers.IO) {
        val started = System.currentTimeMillis()
        var destination: PdfFileWriter.DownloadDestination? = null
        try {
            val mapper = JsonToPdfMapper(config)
            val blocks = withContext(Dispatchers.Default) {
                mapper.toBlocks(mapper.parse(jsonString))
            }
            val fileName = PdfFileWriter.sanitizeFileName(fileNamePrefix)
            val dest = PdfFileWriter.openDownloadDestination(context, fileName)
            destination = dest
            val result = renderMapped(blocks, dest.stream, config)
            val committedName = dest.onCommit() ?: fileName
            val size = if (dest.uri != null) {
                val rawLen = context.contentResolver.openAssetFileDescriptor(dest.uri, "r")
                    ?.use { it.length } ?: 0L
                if (rawLen == AssetFileDescriptor.UNKNOWN_LENGTH || rawLen < 0L) result.sizeBytes else rawLen
            } else if (!dest.filePath.isNullOrBlank()) {
                File(dest.filePath).length()
            } else {
                result.sizeBytes
            }
            PdfExportResult.Success(
                dest.uri,
                dest.filePath,
                committedName,
                result.pageCount,
                size,
                System.currentTimeMillis() - started,
            )
        } catch (ce: CancellationException) {
            destination?.onAbort()
            throw ce
        } catch (t: Throwable) {
            destination?.onAbort()
            PdfExportResult.Failure("PDF export failed: ${t.message ?: t.javaClass.simpleName}", t)
        }
    }

    suspend fun exportJsonToCache(
        context: Context,
        jsonString: String,
        fileNamePrefix: String = "report",
        config: PdfConfig = PdfConfig(),
    ): PdfExportResult = withContext(Dispatchers.IO) {
        val started = System.currentTimeMillis()
        try {
            val mapper = JsonToPdfMapper(config)
            val blocks = withContext(Dispatchers.Default) {
                mapper.toBlocks(mapper.parse(jsonString))
            }
            val fileName = PdfFileWriter.sanitizeFileName(fileNamePrefix)
            val (file, stream) = PdfFileWriter.writeToCache(context, fileName)
            val result = renderMapped(blocks, stream, config)
            PdfExportResult.Success(
                null,
                file.absolutePath,
                fileName,
                result.pageCount,
                file.length(),
                System.currentTimeMillis() - started,
            )
        } catch (ce: CancellationException) {
            throw ce
        } catch (t: Throwable) {
            PdfExportResult.Failure("PDF export failed: ${t.message ?: t.javaClass.simpleName}", t)
        }
    }

    suspend fun renderJsonToStream(
        jsonString: String,
        outputStream: OutputStream,
        config: PdfConfig = PdfConfig(),
    ) = withContext(Dispatchers.Default) {
        val mapper = JsonToPdfMapper(config)
        val blocks = mapper.toBlocks(mapper.parse(jsonString))
        NativePdfRenderer.render(blocks, outputStream, config)
    }

    private fun renderMapped(
        blocks: List<PdfBlock>,
        stream: OutputStream,
        config: PdfConfig,
    ) = stream.use {
        NativePdfRenderer.render(blocks, it, config)
    }
}
