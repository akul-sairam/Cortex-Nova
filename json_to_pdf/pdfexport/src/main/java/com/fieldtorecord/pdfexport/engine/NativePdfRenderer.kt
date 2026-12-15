package com.fieldtorecord.pdfexport.engine

import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.pdf.PdfDocument
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import android.util.TypedValue
import com.fieldtorecord.pdfexport.model.*
import java.io.OutputStream
import kotlin.math.ceil

data class PdfRenderStats(val pageCount: Int, val sizeBytes: Long)

object NativePdfRenderer {
    fun render(
        blocks: List<PdfBlock>,
        outputStream: OutputStream,
        config: PdfConfig = PdfConfig(),
        headerDocumentId: String = "UNASSIGNED",
        headerStatus: String = "UNSPECIFIED",
        footerGeneratedAt: String = "Unspecified time",
    ): PdfRenderStats {
        val measured = PdfMeasurePass.measure(blocks, config)
        val document = PdfDocument()
        var opened: PdfDocument.Page? = null
        var canvas: Canvas? = null
        var pageNumber = 0
        var y = 0f
        val contentTop = config.marginPt + config.runningHeaderHeightPt
        val contentBottom = config.pageSize.pointsHeight - config.marginPt - config.runningFooterHeightPt
        val contentWidth = config.pageSize.pointsWidth - config.marginPt * 2f
        val bytesBefore = outputStream

        fun openPage() {
            pageNumber++
            val info = PdfDocument.PageInfo.Builder(
                config.pageSize.pointsWidth.toInt(),
                config.pageSize.pointsHeight.toInt(),
                pageNumber
            ).create()
            val page = document.startPage(info)
            opened = page
            canvas = page.canvas
            y = contentTop
            drawRunningHeader(canvas!!, pageNumber, blocks, config, headerDocumentId, headerStatus)
        }

        fun finishPage() {
            val current = opened ?: return
            drawRunningFooter(current.canvas, pageNumber, config, headerDocumentId,
                footerGeneratedAt, measured.totalPages)
            document.finishPage(current)
            opened = null
            canvas = null
        }

        try {
            openPage()
            blocks.forEach { block ->
                val blockHeight = estimateApproximateHeight(block, contentWidth)
                if (y + blockHeight > contentBottom) {
                    finishPage()
                    openPage()
                }

                when (block) {
                    is HeaderBannerBlock -> drawHeaderBanner(canvas!!, block, y, contentWidth, config)
                        .also { y += it }
                    is CalloutBlock -> drawCallouts(canvas!!, block, y, contentWidth, config)
                        .also { y += it }
                    is KeyValueGridBlock -> drawGrid(canvas!!, block, y, contentWidth, config)
                        .also { y += it }
                    is TableBlock -> y = drawTable(canvas!!, block, y, contentBottom, contentWidth,
                        config, ::finishPage, ::openPage) { canvas!! }
                    is TextSectionBlock -> drawTextSection(canvas!!, block, y, contentWidth, config)
                        .also { y += it }
                    is SealBlock -> drawSeal(canvas!!, block, y, contentWidth, config)
                        .also { y += it }
                }
            }
            if (opened != null) finishPage()

            document.writeTo(outputStream)
            return PdfRenderStats(pageNumber, 0L)
        } finally {
            opened?.let { document.finishPage(it) }
            document.close()
        }
    }

    private fun drawRunningHeader(
        canvas: Canvas,
        pageNumber: Int,
        blocks: List<PdfBlock>,
        config: PdfConfig,
        documentId: String,
        status: String,
    ) {
        val header = blocks.filterIsInstance<HeaderBannerBlock>().firstOrNull()
        val title = header?.title ?: "Document"
        val paint = textPaint(8f, true, config.textColor)
        canvas.drawText(title.take(70), config.marginPt, config.marginPt + 8f, paint)
        paint.textSize = 7f
        paint.isFakeBoldText = false
        canvas.drawText("$documentId  |  $status", config.marginPt,
            config.marginPt + 21f, paint)
        val border = Paint().apply {
            color = config.borderColor
            strokeWidth = 1f
        }
        canvas.drawLine(config.marginPt, config.marginPt + 30f,
            config.pageSize.pointsWidth - config.marginPt, config.marginPt + 30f, border)
    }

    private fun drawRunningFooter(
        canvas: Canvas,
        pageNumber: Int,
        config: PdfConfig,
        documentId: String,
        generatedAt: String,
        totalPages: Int,
    ) {
        val y = config.pageSize.pointsHeight - config.marginPt + 4f
        val paint = textPaint(7f, false, config.mutedTextColor)
        canvas.drawText("$documentId | $generatedAt | Page $pageNumber of $totalPages",
            config.marginPt, y, paint)
    }

    private fun drawHeaderBanner(
        canvas: Canvas,
        block: HeaderBannerBlock,
        startY: Float,
        width: Float,
        config: PdfConfig,
    ): Float {
        val accent = when (block.statusSeverity) {
            PdfStatusSeverity.CRITICAL -> config.criticalColor
            PdfStatusSeverity.WARNING -> config.warningColor
            PdfStatusSeverity.NORMAL -> config.textColor
        }
        val paint = textPaint(16f, true, config.textColor)
        var y = startY
        canvas.drawText(block.title.take(90), config.marginPt, y + 18f, paint)
        y += 28f
        val meta = textPaint(8f, false, config.mutedTextColor)
        canvas.drawText("${block.documentId} | ${block.generatedAt}", config.marginPt, y + 10f, meta)
        y += 18f
        val status = textPaint(8f, true, accent)
        canvas.drawText(block.statusTag.take(40), config.marginPt, y + 10f, status)
        y += 20f
        return y - startY
    }

    private fun drawCallouts(
        canvas: Canvas,
        block: CalloutBlock,
        startY: Float,
        width: Float,
        config: PdfConfig,
    ): Float {
        var y = startY
        block.alerts.forEach { alert ->
            val layout = staticLayout("! $alert", width, false, 9f, config.criticalColor)
            canvas.save()
            canvas.translate(config.marginPt, y)
            layout.draw(canvas)
            canvas.restore()
            y += layout.height + 8f
        }
        return y - startY
    }

    private fun drawGrid(
        canvas: Canvas,
        block: KeyValueGridBlock,
        startY: Float,
        width: Float,
        config: PdfConfig,
    ): Float {
        val columns = block.columns.coerceIn(1, 2)
        val gap = 8f
        val columnWidth = (width - gap * (columns - 1)) / columns
        var y = startY
        block.pairs.chunked(columns).forEach { row ->
            row.forEachIndexed { column, pair ->
                val x = config.marginPt + column * (columnWidth + gap)
                val keyLayout = staticLayout(pair.first, columnWidth, true, 7f, config.mutedTextColor)
                val valueLayout = staticLayout(pair.second, columnWidth, false, 9f, config.textColor)
                canvas.save()
                canvas.translate(x, y)
                keyLayout.draw(canvas)
                canvas.translate(0f, keyLayout.height.toFloat())
                valueLayout.draw(canvas)
                canvas.restore()
            }
            y += 34f
        }
        return y - startY
    }

    private fun drawTable(
        canvas: Canvas,
        block: TableBlock,
        startY: Float,
        bottom: Float,
        width: Float,
        config: PdfConfig,
        finish: () -> Unit,
        open: () -> Unit,
        currentCanvas: () -> Canvas,
    ): Float {
        var y = startY
        var tableCanvas = currentCanvas()
        val titlePaint = textPaint(10f, true, config.textColor)
        tableCanvas.drawText(block.title, config.marginPt, y + 12f, titlePaint)
        y += 22f

        val normalizedWeights = block.columnWeights.ifEmpty {
            List(block.headers.size) { 1f }
        }.let { weights ->
            val padded = weights.toMutableList()
            while (padded.size < block.headers.size) padded += 1f
            padded.take(block.headers.size)
        }
        val totalWeight = normalizedWeights.sum().coerceAtLeast(1f)
        val columnWidths = normalizedWeights.map { width * it / totalWeight }

        var continued = false
        val headerHeight = drawTableRow(tableCanvas, block.headers, y, width, config, true, columnWidths)
        y += headerHeight

        block.rows.forEach { row ->
            val rowHeight = drawTableRowHeight(row, block.headers.size, columnWidths, config)
            if (y + rowHeight > bottom) {
                finish()
                open()
                tableCanvas = currentCanvas()
                y = config.marginPt + config.runningHeaderHeightPt
                if (block.repeatHeader) {
                    tableCanvas.drawText(block.title, config.marginPt, y + 12f, titlePaint)
                    y += 22f
                    y += drawTableRow(tableCanvas, block.headers, y, width, config, true, columnWidths)
                    continued = true
                }
            }
            y += drawTableRow(tableCanvas, row, y, width, config, false, columnWidths)
        }
        return y
    }

    private fun drawTableRow(
        canvas: Canvas,
        values: List<String>,
        y: Float,
        width: Float,
        config: PdfConfig,
        header: Boolean,
        columnWidths: List<Float>? = null,
    ): Float {
        val count = values.size.coerceAtLeast(1)
        val gap = 4f
        val widths = columnWidths ?: List(count) { width / count }
        var maxHeight = 20f
        var x = config.marginPt
        values.forEachIndexed { index, value ->
            val columnWidth = widths.getOrElse(index) { widths.lastOrNull() ?: width }
            val layout = staticLayout(value, columnWidth - 8f, header,
                if (header) 7f else 8f, if (header) config.textColor else config.textColor)
            canvas.save()
            canvas.translate(x, y)
            layout.draw(canvas)
            canvas.restore()
            maxHeight = maxOf(maxHeight, layout.height.toFloat() + 8f)
            x += columnWidth + gap
        }
        val linePaint = Paint().apply { color = config.borderColor; strokeWidth = 0.75f }
        canvas.drawLine(config.marginPt, y + maxHeight - 2f,
            config.marginPt + width, y + maxHeight - 2f, linePaint)
        return maxHeight
    }

    private fun drawTableRowHeight(
        row: List<String>,
        headerCount: Int,
        widths: List<Float>,
        config: PdfConfig,
    ): Float {
        val count = row.size.coerceAtLeast(1)
        var maxHeight = 20f
        for (i in 0 until count) {
            val layout = staticLayout(row.getOrNull(i).orEmpty(),
                (widths.getOrElse(i) { widths.lastOrNull() ?: 100f }) - 8f,
                false, 8f, config.textColor)
            maxHeight = maxOf(maxHeight, layout.height.toFloat() + 8f)
        }
        return maxHeight
    }

    private fun drawTextSection(
        canvas: Canvas,
        block: TextSectionBlock,
        startY: Float,
        width: Float,
        config: PdfConfig,
    ): Float {
        var y = startY
        val heading = textPaint(10f, true, config.textColor)
        canvas.drawText(block.heading, config.marginPt, y + 12f, heading)
        y += 22f
        val layout = staticLayout(block.body, width, false,
            if (block.monospace) 8f else 9f, config.textColor, block.monospace)
        canvas.save()
        canvas.translate(config.marginPt, y)
        layout.draw(canvas)
        canvas.restore()
        y += layout.height
        return y - startY
    }

    private fun drawSeal(
        canvas: Canvas,
        block: SealBlock,
        startY: Float,
        width: Float,
        config: PdfConfig,
    ): Float {
        var y = startY
        val title = textPaint(9f, true, config.textColor)
        canvas.drawText(block.title, config.marginPt, y + 12f, title)
        y += 22f
        block.entries.forEach { (key, value) ->
            val layout = staticLayout("$key: $value", width, false, 7f, config.mutedTextColor, true)
            canvas.save()
            canvas.translate(config.marginPt, y)
            layout.draw(canvas)
            canvas.restore()
            y += layout.height + 4f
        }
        return y - startY
    }

    private fun staticLayout(
        text: String,
        width: Float,
        bold: Boolean,
        textSize: Float,
        color: Int,
        monospace: Boolean = false,
    ): StaticLayout {
        val paint = textPaint(textSize, bold, color, monospace)
        val safeWidth = width.toInt().coerceAtLeast(1)
        return StaticLayout.Builder.obtain(text, 0, text.length, paint, safeWidth)
            .setAlignment(Layout.Alignment.ALIGN_NORMAL)
            .setIncludePad(false)
            .build()
    }

    private fun textPaint(
        textSize: Float,
        bold: Boolean,
        color: Int,
        monospace: Boolean = false,
    ): TextPaint = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
        this.textSize = textSize
        this.typeface = if (monospace) Typeface.MONOSPACE else Typeface.SANS_SERIF
        if (bold) isFakeBoldText = true
        this.color = color
        fontFeatureSettings = "tnum"
    }

    private fun estimateApproximateHeight(block: PdfBlock, width: Float): Float = when (block) {
        is HeaderBannerBlock -> 66f
        is CalloutBlock -> 20f + block.alerts.size * 30f
        is KeyValueGridBlock -> 34f + ceil(block.pairs.size / block.columns.toFloat()).toInt() * 34f
        is TableBlock -> 44f + block.rows.size * 34f
        is TextSectionBlock -> 22f + ceil(block.body.length / (width / 6f)).toInt() * 15f
        is SealBlock -> 22f + block.entries.size * 20f
    }
}
