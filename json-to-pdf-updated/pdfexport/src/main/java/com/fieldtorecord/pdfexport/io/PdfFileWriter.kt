package com.fieldtorecord.pdfexport.io

import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.provider.MediaStore
import java.io.File
import java.io.FileOutputStream
import java.io.OutputStream

object PdfFileWriter {
    fun sanitizeFileName(fileName: String, defaultName: String = "report"): String {
        val raw = fileName.trim()
        val hadPdfExt = raw.lowercase().endsWith(".pdf")
        val withoutExt = if (hadPdfExt) raw.dropLast(4) else raw
        val sanitized = withoutExt
            .replace(Regex("[^A-Za-z0-9_.-]"), "_")
            .replace(Regex("_+"), "_")
            .trim('_', '.', ' ')
            .take(116)
        val base = sanitized.ifBlank { defaultName }
        return "$base.pdf"
    }

    fun writeToUri(context: Context, uri: Uri): OutputStream =
        context.contentResolver.openOutputStream(uri)
            ?: throw IllegalStateException("Could not open output stream for URI")

    fun writeToCache(context: Context, fileName: String): Pair<File, OutputStream> {
        val dir = File(context.cacheDir, "pdf_exports")
        if (!dir.exists() && !dir.mkdirs()) throw IllegalStateException("Could not create PDF cache directory")
        dir.listFiles()?.filter { it.isFile && it.lastModified() < System.currentTimeMillis() - 24 * 60 * 60 * 1000 }
            ?.forEach { it.delete() }
        val file = File(dir, sanitizeFileName(fileName))
        return file to FileOutputStream(file)
    }

    internal data class DownloadDestination(
        val uri: Uri?,
        val filePath: String?,
        val stream: OutputStream,
        val onCommit: () -> String? = { null },
        val onAbort: () -> Unit = {},
    )

    internal fun openDownloadDestination(context: Context, fileName: String): DownloadDestination {
        val safeName = sanitizeFileName(fileName)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            val values = ContentValues().apply {
                put(MediaStore.Downloads.DISPLAY_NAME, safeName)
                put(MediaStore.Downloads.MIME_TYPE, "application/pdf")
                put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS)
                put(MediaStore.Downloads.IS_PENDING, 1)
            }
            val resolver = context.contentResolver
            val existingUri = runCatching {
                resolver.query(
                    MediaStore.Downloads.EXTERNAL_CONTENT_URI,
                    arrayOf(MediaStore.Downloads._ID),
                    "${MediaStore.Downloads.DISPLAY_NAME} = ? AND ${MediaStore.Downloads.RELATIVE_PATH} = ?",
                    arrayOf(safeName, "${Environment.DIRECTORY_DOWNLOADS}/"),
                    null,
                )?.use { cursor ->
                    if (cursor.moveToFirst()) {
                        val id = cursor.getLong(0)
                        Uri.withAppendedPath(MediaStore.Downloads.EXTERNAL_CONTENT_URI, id.toString())
                    } else {
                        null
                    }
                }
            }.getOrNull()
            val isExisting = existingUri != null
            val uri = existingUri ?: resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values)
                ?: throw IllegalStateException("Could not create MediaStore download")
            val stream = try {
                if (isExisting) {
                    runCatching {
                        resolver.update(uri, ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 1) }, null, null)
                    }
                    resolver.openOutputStream(uri, "wt")
                } else {
                    resolver.openOutputStream(uri)
                } ?: throw IllegalStateException("Could not open MediaStore output stream")
            } catch (t: Throwable) {
                if (!isExisting) {
                    runCatching { resolver.delete(uri, null, null) }
                }
                throw t
            }
            return DownloadDestination(
                uri = uri,
                filePath = null,
                stream = stream,
                onCommit = {
                    val commitValues = ContentValues().apply {
                        put(MediaStore.Downloads.IS_PENDING, 0)
                    }
                    resolver.update(uri, commitValues, null, null)
                    resolver.query(uri, arrayOf(MediaStore.Downloads.DISPLAY_NAME), null, null, null)
                        ?.use { cursor ->
                            if (cursor.moveToFirst()) cursor.getString(0) else null
                        }
                },
                onAbort = {
                    if (!isExisting) {
                        runCatching { resolver.delete(uri, null, null) }
                    } else {
                        runCatching {
                            resolver.update(
                                uri,
                                ContentValues().apply { put(MediaStore.Downloads.IS_PENDING, 0) },
                                null,
                                null,
                            )
                        }
                    }
                },
            )
        }

        val dir = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)
            ?: throw IllegalStateException("External Downloads directory unavailable")
        if (!dir.exists() && !dir.mkdirs()) throw IllegalStateException("Could not create Downloads directory")
        val file = File(dir, safeName)
        return DownloadDestination(
            uri = null,
            filePath = file.absolutePath,
            stream = FileOutputStream(file),
            onCommit = { file.name },
            onAbort = { runCatching { file.delete() } },
        )
    }

    fun writeToDownloads(context: Context, fileName: String): Pair<Uri?, OutputStream> {
        val dest = openDownloadDestination(context, fileName)
        return dest.uri to dest.stream
    }

    fun legacyPublicDownloadPath(context: Context, fileName: String): Pair<File, OutputStream> {
        val dir = context.getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)
            ?: throw IllegalStateException("External Downloads directory unavailable")
        if (!dir.exists() && !dir.mkdirs()) throw IllegalStateException("Could not create Downloads directory")
        val file = File(dir, sanitizeFileName(fileName))
        return file to FileOutputStream(file)
    }
}
