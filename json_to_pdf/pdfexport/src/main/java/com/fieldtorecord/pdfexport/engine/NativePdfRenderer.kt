package com.fieldtorecord.pdfexport.engine

import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.pdf.PdfDocument
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import com.fieldtorecord.pdfexport.model.*
import java.io.OutputStream

data class PdfRenderStats(val pageCount: Int, val sizeBytes: Long)

private data class PaintKey(
    val size: Float,
    val bold: Boolean,
    val color: Int,
    val monospace: Boolean,
)

private class RenderPaintCache(config: PdfConfig) {
    private val textPaints = HashMap<PaintKey, TextPaint>(12)
    val headerBorderPaint = Paint().apply {
        color = config.borderColor
        strokeWidth = 1f
    }
    val rowBorderPaint = Paint().apply {
        color = config.borderColor
        strokeWidth = 0.75f
    }

    fun textPaint(
        textSize: Float,
        bold: Boolean,
        color: Int,
        monospace: Boolean = false,
    ): TextPaint {
        val key = PaintKey(textSize, bold, color, monospace)
        return textPaints.getOrPut(key) {
            TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
                this.textSize = textSize
                this.typeface = if (monospace) Typeface.MONOSPACE else Typeface.SANS_SERIF
                if (bold) isFakeBoldText = true
                this.color = color
                fontFeatureSettings = "tnum"
            }
        }
    }
}

private class MeasuredRow(val layouts: List<StaticLayout>, val height: Float)

private class PlacedOp(
    val y: Float,
    val draw: (Canvas, Float) -> Unit,
)

private class PageBuilder(
    private val contentTop: Float,
    private val contentBottom: Float,
) {
    val pages = mutableListOf<MutableList<PlacedOp>>(mutableListOf())
    var y: Float = contentTop
        private set

    fun remaining(): Float = contentBottom - y

    fun startNewPageIfUsed() {
        if (y > contentTop) {
            pages.add(mutableListOf())
            y = contentTop
        }
    }

    fun ensureSpace(height: Float) {
        if (y + height > contentBottom && y > contentTop) {
            startNewPageIfUsed()
        }
    }

    fun emit(height: Float, draw: (Canvas, Float) -> Unit) {
        ensureSpace(height)
        pages.last().add(PlacedOp(y, draw))
        y += height
    }

    fun advance(gap: Float) {
        y = minOf(contentBottom, y + gap)
    }
}

object NativePdfRenderer {
    fun render(
        blocks: List<PdfBlock>,
        outputStream: OutputStream,
        config: PdfConfig = PdfConfig(),
        headerDocumentId: String = "UNASSIGNED",
        headerStatus: String = "UNSPECIFIED",
        footerGeneratedAt: String = "Unspecified time",
    ): PdfRenderStats {
        val paints = RenderPaintCache(config)
        val contentTop = config.marginPt + config.runningHeaderHeightPt
        val contentBottom = config.pageSize.pointsHeight - config.marginPt - config.runningFooterHeightPt
        val contentWidth = (config.pageSize.pointsWidth - config.marginPt * 2f).coerceAtLeast(40f)

        val builder = PageBuilder(contentTop, contentBottom)
        layoutBlocks(builder, blocks, contentWidth, config, paints)
        val totalPages = builder.pages.size.coerceAtLeast(1)

        val document = PdfDocument()
        var opened: PdfDocument.Page? = null
        try {
            builder.pages.forEachIndexed { index, ops ->
                val pageNumber = index + 1
                val info = PdfDocument.PageInfo.Builder(
                    config.pageSize.pointsWidth.toInt(),
                    config.pageSize.pointsHeight.toInt(),
                    pageNumber,
                ).create()
                val page = document.startPage(info)
                opened = page
                val canvas = page.canvas
                drawWatermark(canvas, config)
                drawRunningHeader(canvas, blocks, config, headerDocumentId, headerStatus, paints)
                ops.forEach { op -> op.draw(canvas, op.y) }
                drawRunningFooter(
                    canvas,
                    pageNumber,
                    config,
                    headerDocumentId,
                    footerGeneratedAt,
                    totalPages,
                    paints,
                )
                document.finishPage(page)
                opened = null
            }

            var bytesWritten = 0L
            val counting = object : OutputStream() {
                override fun write(b: Int) {
                    outputStream.write(b)
                    bytesWritten++
                }
                override fun write(b: ByteArray, off: Int, len: Int) {
                    outputStream.write(b, off, len)
                    bytesWritten += len
                }
                override fun flush() = outputStream.flush()
            }
            document.writeTo(counting)
            counting.flush()
            return PdfRenderStats(totalPages, bytesWritten)
        } finally {
            opened?.let { runCatching { document.finishPage(it) } }
            runCatching { document.close() }
        }
    }

    private fun layoutBlocks(
        builder: PageBuilder,
        blocks: List<PdfBlock>,
        width: Float,
        config: PdfConfig,
        paints: RenderPaintCache,
    ) {
        blocks.forEach { block ->
            when (block) {
                is HeaderBannerBlock -> {
                    val bannerHeight = if (block.subtitle.isNotBlank()) 84f else 72f
                    builder.emit(bannerHeight) { canvas, top ->
                        drawHeaderBanner(canvas, block, top, config, paints)
                    }
                }
                is CalloutBlock -> {
                    block.alerts.forEach { alert ->
                        val layout = staticLayout("! $alert", width, false, 9f, config.criticalColor, paints)
                        val opHeight = layout.height + 8f
                        builder.emit(opHeight) { canvas, top ->
                            canvas.save()
                            canvas.translate(config.marginPt, top)
                            layout.draw(canvas)
                            canvas.restore()
                        }
                    }
                    builder.advance(4f)
                }
                is KeyValueGridBlock -> {
                    val columns = block.columns.coerceIn(1, 2)
                    val gap = 10f
                    val columnWidth = (width - gap * (columns - 1)) / columns
                    block.pairs.chunked(columns).forEach { row ->
                        val measured = row.map { pair ->
                            val keyL = staticLayout(pair.first, columnWidth, true, 7f, config.mutedTextColor, paints)
                            val valL = staticLayout(pair.second, columnWidth, false, 9f, config.textColor, paints)
                            keyL to valL
                        }
                        val rowHeight = maxOf(
                            34f,
                            (measured.maxOfOrNull { it.first.height + it.second.height } ?: 24) + 10f,
                        )
                        builder.emit(rowHeight) { canvas, top ->
                            measured.forEachIndexed { colIndex, (keyL, valL) ->
                                val x = config.marginPt + colIndex * (columnWidth + gap)
                                canvas.save()
                                canvas.translate(x, top)
                                keyL.draw(canvas)
                                canvas.translate(0f, keyL.height.toFloat())
                                valL.draw(canvas)
                                canvas.restore()
                            }
                        }
                    }
                    builder.advance(6f)
                }
                is TableBlock -> layoutTable(builder, block, width, config, paints)
                is TextSectionBlock -> layoutTextSection(builder, block, width, config, paints)
                is SealBlock -> layoutSeal(builder, block, width, config, paints)
            }
        }
    }

    private fun layoutTable(
        builder: PageBuilder,
        block: TableBlock,
        width: Float,
        config: PdfConfig,
        paints: RenderPaintCache,
    ) {
        val columnCount = block.headers.size.coerceAtLeast(1)
        val gap = 4f
        val totalGap = gap * (columnCount - 1)
        val availableColWidth = (width - totalGap).coerceAtLeast(24f)

        val normalizedWeights = block.columnWeights.ifEmpty {
            List(columnCount) { 1f }
        }.let { weights ->
            val padded = weights.toMutableList()
            while (padded.size < columnCount) padded += 1f
            padded.take(columnCount)
        }
        val totalWeight = normalizedWeights.sum().coerceAtLeast(1f)
        val columnWidths = normalizedWeights.map { availableColWidth * it / totalWeight }

        val titlePaint = paints.textPaint(10f, true, config.textColor)
        val measuredHeader = measureTableRow(block.headers, true, width, columnWidths, config, paints)
        val headerBlockHeight = 22f + measuredHeader.height

        fun emitTableHeader(titleText: String) {
            builder.emit(headerBlockHeight) { canvas, top ->
                canvas.drawText(titleText, config.marginPt, top + 12f, titlePaint)
                drawMeasuredRow(canvas, measuredHeader, top + 22f, width, gap, config, columnWidths, paints)
            }
        }

        val firstRow = block.rows.firstOrNull()?.let {
            measureTableRow(it, false, width, columnWidths, config, paints)
        }
        val minStartHeight = headerBlockHeight + (firstRow?.height ?: 0f)
        if (builder.remaining() < minStartHeight) {
            builder.startNewPageIfUsed()
        }
        emitTableHeader(block.title)

        block.rows.forEachIndexed { index, row ->
            val measuredRow = if (index == 0 && firstRow != null) {
                firstRow
            } else {
                measureTableRow(row, false, width, columnWidths, config, paints)
            }
            if (builder.remaining() < measuredRow.height) {
                builder.startNewPageIfUsed()
                if (block.repeatHeader) {
                    emitTableHeader("${block.title} (cont.)")
                }
            }
            builder.emit(measuredRow.height) { canvas, top ->
                drawMeasuredRow(
                    canvas,
                    measuredRow,
                    top,
                    width,
                    gap,
                    config,
                    columnWidths,
                    paints,
                    isShaded = config.zebraStriping && index % 2 == 1,
                )
            }
        }
        builder.advance(10f)
    }

    private fun layoutTextSection(
        builder: PageBuilder,
        block: TextSectionBlock,
        width: Float,
        config: PdfConfig,
        paints: RenderPaintCache,
    ) {
        val headingPaint = paints.textPaint(10f, true, config.textColor)
        val layout = staticLayout(
            block.body,
            width,
            false,
            if (block.monospace) 8f else 9f,
            config.textColor,
            paints,
            block.monospace,
        )
        val lineCount = layout.lineCount
        if (lineCount == 0) {
            builder.emit(24f) { canvas, top ->
                canvas.drawText(block.heading, config.marginPt, top + 12f, headingPaint)
            }
            return
        }

        val firstLineHeight = (layout.getLineBottom(0) - layout.getLineTop(0)).toFloat()
        if (builder.remaining() < 22f + firstLineHeight) {
            builder.startNewPageIfUsed()
        }

        var lineIdx = 0
        var isFirstSlice = true
        while (lineIdx < lineCount) {
            val headingHeight = 22f
            val headingText = if (isFirstSlice) block.heading else "${block.heading} (cont.)"
            if (builder.remaining() < headingHeight + firstLineHeight) {
                builder.startNewPageIfUsed()
            }

            val availForText = (builder.remaining() - headingHeight).coerceAtLeast(firstLineHeight)
            val sliceStartTop = layout.getLineTop(lineIdx)
            var endLine = lineIdx
            while (endLine < lineCount) {
                val nextBottom = layout.getLineBottom(endLine)
                if (nextBottom - sliceStartTop > availForText && endLine > lineIdx) {
                    break
                }
                endLine++
            }
            val sliceBottom = layout.getLineBottom(endLine - 1)
            val sliceHeight = (sliceBottom - sliceStartTop).toFloat().coerceAtLeast(1f)
            val capturedStartTop = sliceStartTop
            val capturedBottom = sliceBottom

            builder.emit(headingHeight + sliceHeight + 8f) { canvas, top ->
                canvas.drawText(headingText, config.marginPt, top + 12f, headingPaint)
                val textTop = top + headingHeight
                canvas.save()
                canvas.translate(config.marginPt, textTop - capturedStartTop)
                canvas.clipRect(0f, capturedStartTop.toFloat(), width, capturedBottom.toFloat())
                layout.draw(canvas)
                canvas.restore()
            }
            lineIdx = endLine
            isFirstSlice = false
        }
    }

    private fun layoutSeal(
        builder: PageBuilder,
        block: SealBlock,
        width: Float,
        config: PdfConfig,
        paints: RenderPaintCache,
    ) {
        val titlePaint = paints.textPaint(9f, true, config.textColor)
        val qrPayload = buildSealQrPayload(block)
        val qrMatrix = runCatching { QrCodeEncoder.encode(qrPayload) }.getOrNull()
        val qrBoxSize = if (qrMatrix != null) 78f else 0f
        val textWidth = if (qrMatrix != null) (width - qrBoxSize - 14f).coerceAtLeast(120f) else width

        val layouts = block.entries.map { (key, value) ->
            staticLayout("$key: $value", textWidth, false, 7f, config.mutedTextColor, paints, true)
        }
        val entriesHeight = layouts.sumOf { (it.height + 4).toDouble() }.toFloat()
        val sectionHeight = maxOf(entriesHeight, qrBoxSize) + 28f
        val sigHeight = 56f
        if (builder.remaining() < sectionHeight + sigHeight) {
            builder.startNewPageIfUsed()
        }
        builder.emit(sectionHeight) { canvas, top ->
            val cardTop = top
            val cardBottom = top + sectionHeight - 6f
            val bgPaint = Paint().apply {
                color = 0xFFF8FAFC.toInt()
                style = Paint.Style.FILL
            }
            val borderPaint = Paint().apply {
                color = config.borderColor
                style = Paint.Style.STROKE
                strokeWidth = 0.8f
            }
            canvas.drawRect(config.marginPt, cardTop, config.marginPt + width, cardBottom, bgPaint)
            canvas.drawRect(config.marginPt, cardTop, config.marginPt + width, cardBottom, borderPaint)

            canvas.drawText(block.title, config.marginPt + 8f, cardTop + 14f, titlePaint)
            var cursor = cardTop + 22f
            layouts.forEach { layout ->
                canvas.save()
                canvas.translate(config.marginPt + 8f, cursor)
                layout.draw(canvas)
                canvas.restore()
                cursor += layout.height + 4f
            }
            if (qrMatrix != null) {
                drawQrOnCanvas(
                    canvas = canvas,
                    matrix = qrMatrix,
                    left = config.marginPt + width - qrBoxSize - 8f,
                    top = cardTop + 8f,
                    size = qrBoxSize,
                )
            }
        }
        // Dedicated clinician sign-off & receiving nurse handover lines.
        builder.emit(sigHeight) { canvas, top ->
            val labelPaint = paints.textPaint(7f, true, config.mutedTextColor)
            val linePaint = paints.rowBorderPaint
            val colGap = 24f
            val colW = (width - colGap) / 2f
            val lineY = top + 34f
            canvas.drawText("HANDOVER SIGN-OFF · CLINICIAN", config.marginPt, top + 12f, labelPaint)
            canvas.drawLine(config.marginPt, lineY, config.marginPt + colW, lineY, linePaint)
            canvas.drawText("Name / Signature / Time", config.marginPt, lineY + 11f, paints.textPaint(6.5f, false, config.mutedTextColor))

            val rightX = config.marginPt + colW + colGap
            canvas.drawText("RECEIVED BY · TRIAGE / ED RN", rightX, top + 12f, labelPaint)
            canvas.drawLine(rightX, lineY, rightX + colW, lineY, linePaint)
            canvas.drawText("Name / Signature / Time", rightX, lineY + 11f, paints.textPaint(6.5f, false, config.mutedTextColor))
        }
    }

    private fun buildSealQrPayload(block: SealBlock): String {
        val entries = block.entries.toMap()
        val hash = entries.entries.firstOrNull { it.key.contains("Block Hash", ignoreCase = true) }?.value ?: ""
        val status = entries.entries.firstOrNull { it.key.contains("Status", ignoreCase = true) }?.value ?: ""
        return "CORTEX_NOVA|${hash.take(32)}|${status.take(40)}"
    }

    private fun drawQrOnCanvas(
        canvas: Canvas,
        matrix: Array<BooleanArray>,
        left: Float,
        top: Float,
        size: Float,
    ) {
        val whitePaint = Paint().apply {
            color = 0xFFFFFFFF.toInt()
            style = Paint.Style.FILL
        }
        val darkPaint = Paint().apply {
            color = 0xFF000000.toInt()
            style = Paint.Style.FILL
        }
        canvas.drawRect(left, top, left + size, top + size, whitePaint)
        val n = matrix.size
        val quiet = 2f
        val moduleSize = size / (n + quiet * 2f)
        val startX = left + quiet * moduleSize
        val startY = top + quiet * moduleSize
        for (r in 0 until n) {
            for (c in 0 until n) {
                if (matrix[r][c]) {
                    val x = startX + c * moduleSize
                    val y = startY + r * moduleSize
                    canvas.drawRect(x, y, x + moduleSize + 0.1f, y + moduleSize + 0.1f, darkPaint)
                }
            }
        }
    }

    private fun drawWatermark(canvas: Canvas, config: PdfConfig) {
        val text = config.watermark?.trim() ?: return
        if (text.isEmpty()) return
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = 0x1A6B7280
            textSize = 54f
            isFakeBoldText = true
            textAlign = Paint.Align.CENTER
        }
        canvas.save()
        canvas.rotate(-35f, config.pageSize.pointsWidth / 2f, config.pageSize.pointsHeight / 2f)
        canvas.drawText(
            text.take(28).uppercase(),
            config.pageSize.pointsWidth / 2f,
            config.pageSize.pointsHeight / 2f,
            paint,
        )
        canvas.restore()
    }

    private fun drawRunningHeader(
        canvas: Canvas,
        blocks: List<PdfBlock>,
        config: PdfConfig,
        documentId: String,
        status: String,
        paints: RenderPaintCache,
    ) {
        val header = blocks.filterIsInstance<HeaderBannerBlock>().firstOrNull()
        val title = header?.title ?: "Cortex Nova Document"
        val displayTitle = if (title.contains("Cortex Nova", ignoreCase = true)) title else "Cortex Nova · $title"
        val titlePaint = paints.textPaint(8f, true, config.textColor)
        canvas.drawText(displayTitle.take(78), config.marginPt, config.marginPt + 8f, titlePaint)
        val statusAccent = when (header?.statusSeverity) {
            PdfStatusSeverity.CRITICAL -> config.criticalColor
            PdfStatusSeverity.WARNING -> config.warningColor
            else -> config.textColor
        }
        val subPaint = paints.textPaint(7f, header?.statusSeverity != PdfStatusSeverity.NORMAL, statusAccent)
        canvas.drawText(
            "$documentId  |  $status",
            config.marginPt,
            config.marginPt + 21f,
            subPaint,
        )
        canvas.drawLine(
            config.marginPt,
            config.marginPt + 30f,
            config.pageSize.pointsWidth - config.marginPt,
            config.marginPt + 30f,
            paints.headerBorderPaint,
        )
    }

    private fun drawRunningFooter(
        canvas: Canvas,
        pageNumber: Int,
        config: PdfConfig,
        documentId: String,
        generatedAt: String,
        totalPages: Int,
        paints: RenderPaintCache,
    ) {
        val y = config.pageSize.pointsHeight - config.marginPt + 4f
        val paint = paints.textPaint(7f, false, config.mutedTextColor)
        canvas.drawText(
            "Cortex Nova | $documentId | $generatedAt | Page $pageNumber of $totalPages",
            config.marginPt,
            y,
            paint,
        )
    }

    private fun drawHeaderBanner(
        canvas: Canvas,
        block: HeaderBannerBlock,
        startY: Float,
        config: PdfConfig,
        paints: RenderPaintCache,
    ) {
        val accent = when (block.statusSeverity) {
            PdfStatusSeverity.CRITICAL -> config.criticalColor
            PdfStatusSeverity.WARNING -> config.warningColor
            PdfStatusSeverity.NORMAL -> 0xFF059669.toInt()
        }
        val bannerW = config.pageSize.pointsWidth - config.marginPt * 2f
        val barPaint = Paint().apply {
            color = accent
            style = Paint.Style.FILL
        }
        canvas.drawRect(config.marginPt, startY, config.marginPt + 5f, startY + 68f, barPaint)
        val tintPaint = Paint().apply {
            color = when (block.statusSeverity) {
                PdfStatusSeverity.CRITICAL -> 0xFFFEF2F2.toInt()
                PdfStatusSeverity.WARNING -> 0xFFFFFBEB.toInt()
                PdfStatusSeverity.NORMAL -> 0xFFECFDF5.toInt()
            }
            style = Paint.Style.FILL
        }
        canvas.drawRect(config.marginPt + 5f, startY, config.marginPt + bannerW, startY + 68f, tintPaint)

        val textX = config.marginPt + 12f
        val paint = paints.textPaint(15f, true, config.textColor)
        canvas.drawText(block.title.take(72), textX, startY + 20f, paint)
        var cursorY = startY + 34f
        if (block.subtitle.isNotBlank()) {
            val subtitlePaint = paints.textPaint(8f, false, config.mutedTextColor)
            canvas.drawText(block.subtitle.take(100), textX, cursorY, subtitlePaint)
            cursorY += 13f
        }
        val meta = paints.textPaint(8f, false, config.mutedTextColor)
        canvas.drawText("${block.documentId} | ${block.generatedAt}", textX, cursorY, meta)
        val status = paints.textPaint(8f, true, accent)
        canvas.drawText(block.statusTag.take(40), textX, cursorY + 15f, status)
    }

    private fun measureTableRow(
        values: List<String>,
        header: Boolean,
        width: Float,
        columnWidths: List<Float>,
        config: PdfConfig,
        paints: RenderPaintCache,
    ): MeasuredRow {
        val textSize = if (header) 7f else 8f
        val layouts = ArrayList<StaticLayout>(values.size)
        var maxHeight = 20f
        values.forEachIndexed { index, value ->
            val columnWidth = columnWidths.getOrElse(index) { columnWidths.lastOrNull() ?: width }
            val layout = staticLayout(value, (columnWidth - 4f).coerceAtLeast(16f), header, textSize, config.textColor, paints)
            layouts += layout
            maxHeight = maxOf(maxHeight, layout.height.toFloat() + 8f)
        }
        return MeasuredRow(layouts, maxHeight)
    }

    private fun drawMeasuredRow(
        canvas: Canvas,
        measuredRow: MeasuredRow,
        y: Float,
        width: Float,
        gap: Float,
        config: PdfConfig,
        columnWidths: List<Float>,
        paints: RenderPaintCache,
        isShaded: Boolean = false,
    ) {
        if (isShaded) {
            val bgPaint = Paint().apply {
                color = 0xFFF3F4F6.toInt()
                style = Paint.Style.FILL
            }
            canvas.drawRect(
                config.marginPt,
                y,
                config.marginPt + width,
                y + measuredRow.height - 2f,
                bgPaint,
            )
        }
        var x = config.marginPt
        measuredRow.layouts.forEachIndexed { index, layout ->
            val columnWidth = columnWidths.getOrElse(index) { columnWidths.lastOrNull() ?: width }
            canvas.save()
            canvas.translate(x, y + 2f)
            layout.draw(canvas)
            canvas.restore()
            x += columnWidth + gap
        }
        canvas.drawLine(
            config.marginPt,
            y + measuredRow.height - 2f,
            config.marginPt + width,
            y + measuredRow.height - 2f,
            paints.rowBorderPaint,
        )
    }

    private fun staticLayout(
        text: String,
        width: Float,
        bold: Boolean,
        textSize: Float,
        color: Int,
        paints: RenderPaintCache,
        monospace: Boolean = false,
    ): StaticLayout {
        val paint = paints.textPaint(textSize, bold, color, monospace)
        val safeWidth = width.toInt().coerceAtLeast(1)
        return StaticLayout.Builder.obtain(text, 0, text.length, paint, safeWidth)
            .setAlignment(Layout.Alignment.ALIGN_NORMAL)
            .setIncludePad(false)
            .build()
    }
}
