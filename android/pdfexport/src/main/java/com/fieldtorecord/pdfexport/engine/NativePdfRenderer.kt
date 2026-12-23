package com.fieldtorecord.pdfexport.engine

import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.graphics.pdf.PdfDocument
import android.text.Layout
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.StaticLayout
import android.text.TextPaint
import android.text.style.StyleSpan
import com.fieldtorecord.pdfexport.model.*
import java.io.OutputStream

data class PdfRenderStats(val pageCount: Int, val sizeBytes: Long)

private data class PaintKey(
    val size: Float,
    val bold: Boolean,
    val color: Int,
)

private class RenderPaintCache(config: PdfConfig) {
    private val textPaints = HashMap<PaintKey, TextPaint>(12)
    val gridPaint = Paint().apply {
        color = config.borderColor
        style = Paint.Style.STROKE
        strokeWidth = 0.4f
        strokeCap = Paint.Cap.ROUND
        strokeJoin = Paint.Join.ROUND
    }
    val whiteFillPaint = Paint().apply {
        color = Color.WHITE
        style = Paint.Style.FILL
    }
    val zebraFillPaint = Paint().apply {
        color = config.zebraRowColor
        style = Paint.Style.FILL
    }
    val headerFillPaints = HashMap<Int, Paint>(4)

    fun fillPaint(color: Int): Paint = headerFillPaints.getOrPut(color) {
        Paint().apply {
            this.color = color
            style = Paint.Style.FILL
        }
    }

    fun textPaint(
        textSize: Float,
        bold: Boolean,
        color: Int,
    ): TextPaint {
        val key = PaintKey(textSize, bold, color)
        return textPaints.getOrPut(key) {
            TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
                this.textSize = textSize
                this.typeface = if (bold) Typeface.create(Typeface.SANS_SERIF, Typeface.BOLD) else Typeface.SANS_SERIF
                this.color = color
            }
        }
    }
}

private class MeasuredStyledRow(
    val layouts: List<StaticLayout>,
    val height: Float,
)

private class PlacedOp(
    val y: Float,
    val draw: (Canvas, Float) -> Unit,
)

/**
 * Tracks vertical cursor and collapses adjacent Spacer / spaceBefore / spaceAfter margins
 * the same way ReportLab's BaseDocTemplate frame flowables do:
 *   gap = max(pendingSpaceAfter, nextSpaceBefore)
 */
private class PageBuilder(
    private val contentTop: Float,
    private val contentBottom: Float,
) {
    val pages = mutableListOf<MutableList<PlacedOp>>(mutableListOf())
    var y: Float = contentTop
        private set
    private var pendingSpaceAfter: Float = 0f

    fun isAtPageTop(): Boolean = y <= contentTop + 0.01f

    fun remaining(): Float = (contentBottom - y - pendingSpaceAfter).coerceAtLeast(0f)

    fun remainingWithSpaceBefore(spaceBefore: Float): Float {
        val gap = if (isAtPageTop()) 0f else maxOf(pendingSpaceAfter, spaceBefore)
        return (contentBottom - y - gap).coerceAtLeast(0f)
    }

    fun startNewPageIfUsed() {
        if (!isAtPageTop()) {
            pages.add(mutableListOf())
            y = contentTop
            pendingSpaceAfter = 0f
        }
    }

    fun reserveSpacer(heightPt: Float) {
        if (heightPt <= 0f || isAtPageTop()) return
        // ReportLab Spacer is additive (flushes pending spaceAfter, advances by heightPt).
        y = minOf(contentBottom, y + pendingSpaceAfter + heightPt)
        pendingSpaceAfter = 0f
    }

    private fun applyPendingGap(spaceBefore: Float) {
        if (!isAtPageTop()) {
            val gap = maxOf(pendingSpaceAfter, spaceBefore)
            y = minOf(contentBottom, y + gap)
        }
        pendingSpaceAfter = 0f
    }

    fun emit(
        height: Float,
        spaceBefore: Float = 0f,
        spaceAfter: Float = 0f,
        draw: (Canvas, Float) -> Unit,
    ) {
        if (remainingWithSpaceBefore(spaceBefore) < height && !isAtPageTop()) {
            startNewPageIfUsed()
        }
        applyPendingGap(spaceBefore)
        pages.last().add(PlacedOp(y, draw))
        y += height
        pendingSpaceAfter = spaceAfter
    }
}

/**
 * Native Android PdfDocument renderer matching the reference ReportLab output
 * (cortex-nova-LOC-TEST-20261222-01.pdf / tools/pdf-reference/pdf_generator.py):
 * - Page margins: 0.6 in (43.2 pt); Letter (612x792 pt) default or A4 (595x842 pt)
 * - ReportLab frame padding: 6 pt (text/headings at x=49.2 pt, tables full width at x=43.2 pt)
 * - Entire title bold 15 pt / 22 pt leading #0F3D5E, spaceAfter 6 pt
 * - Section headings bold 11 pt / 18 pt leading #0F3D5E, spaceBefore 10 pt (collapsed), spaceAfter 4 pt
 * - Grid tables: 0.4 pt #CBD5E1 borders (ROUND cap/join), 20 pt single-line rows, 6 pt H / 4 pt V padding,
 *   #0F3D5E header (#7F1D1D for Allergies), white bold header text for legibility, #FFFFFF / #F8FAFC rows
 * - Repeating table header rows across page breaks + orphan-heading protection
 * - Optional diagonal watermark (used for draft/tamper/unverified states)
 */
object NativePdfRenderer {
    private const val FRAME_PAD_H = 6f
    private const val FRAME_PAD_V = 6f
    private const val CELL_PAD_H = 6f
    private const val CELL_PAD_V = 4f
    private const val MIN_TABLE_ROW_HEIGHT = 20f
    private const val TITLE_FONT_SIZE = 15f
    private const val TITLE_LEADING = 22f
    private const val TITLE_SPACE_AFTER = 6f
    private const val META_FONT_SIZE = 8f
    private const val META_LEADING = 10f
    private const val HEADING_FONT_SIZE = 11f
    private const val HEADING_LEADING = 18f
    private const val HEADING_SPACE_BEFORE = 10f
    private const val HEADING_SPACE_AFTER = 4f
    private const val TABLE_FONT_SIZE = 8.5f
    private const val TABLE_LEADING = 12f
    private const val BODY_FONT_SIZE = 9f
    private const val BODY_LEADING = 12f
    private const val AUDIT_FONT_SIZE = 8f
    private const val AUDIT_LEADING = 10f
    private const val PT_PER_INCH = 72f

    fun render(
        blocks: List<PdfBlock>,
        outputStream: OutputStream,
        config: PdfConfig = PdfConfig(),
    ): PdfRenderStats {
        val paints = RenderPaintCache(config)
        val contentTop = config.marginPt + FRAME_PAD_V
        val contentBottom = config.pageSize.pointsHeight - config.marginPt - FRAME_PAD_V
        val tableWidth = (config.pageSize.pointsWidth - config.marginPt * 2f).coerceAtLeast(40f)
        val textLeft = config.marginPt + FRAME_PAD_H
        val textWidth = (tableWidth - FRAME_PAD_H * 2f).coerceAtLeast(28f)

        val builder = PageBuilder(contentTop, contentBottom)
        layoutBlocks(builder, blocks, config.marginPt, tableWidth, textLeft, textWidth, config, paints)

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
                ops.forEach { op -> op.draw(canvas, op.y) }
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
            return PdfRenderStats(builder.pages.size.coerceAtLeast(1), bytesWritten)
        } finally {
            opened?.let { runCatching { document.finishPage(it) } }
            runCatching { document.close() }
        }
    }

    private fun layoutBlocks(
        builder: PageBuilder,
        blocks: List<PdfBlock>,
        tableLeft: Float,
        tableWidth: Float,
        textLeft: Float,
        textWidth: Float,
        config: PdfConfig,
        paints: RenderPaintCache,
    ) {
        var i = 0
        while (i < blocks.size) {
            when (val block = blocks[i]) {
                is HospitalHeaderBlock -> layoutHospitalHeader(builder, block, textLeft, textWidth, config, paints)
                is SpacerBlock -> builder.reserveSpacer(block.heightPt)
                is SectionHeadingBlock -> {
                    val nextBlock = blocks.getOrNull(i + 1)
                    val keepHeight = estimateMinimumStartHeight(nextBlock, tableWidth, textWidth, config, paints)
                    layoutSectionHeading(builder, block, textLeft, textWidth, config, paints, keepHeight)
                }
                is StyledTableBlock -> layoutStyledTable(builder, block, tableLeft, tableWidth, config, paints)
                is BulletListBlock -> layoutBulletList(builder, block, textLeft, textWidth, config, paints)
                is HandoverSectionBlock -> layoutHandoverSection(builder, block, textLeft, textWidth, config, paints)
                is ParagraphBlock -> layoutParagraph(builder, block, textLeft, textWidth, config, paints)
                is AuditFooterBlock -> layoutAuditFooter(builder, block, textLeft, textWidth, config, paints)
            }
            i++
        }
    }

    private fun estimateMinimumStartHeight(
        nextBlock: PdfBlock?,
        tableWidth: Float,
        textWidth: Float,
        config: PdfConfig,
        paints: RenderPaintCache,
    ): Float = when (nextBlock) {
        is StyledTableBlock -> {
            val colWidths = resolveColumnWidths(nextBlock.colWidthInches, tableWidth)
            val headerH = measureRow(nextBlock.headers, true, colWidths, config, paints).height
            val firstRowH = nextBlock.rows.firstOrNull()
                ?.let { measureRow(it, false, colWidths, config, paints).height }
                ?: 0f
            headerH + firstRowH
        }
        is BulletListBlock -> nextBlock.items.firstOrNull()?.let {
            val color = if (nextBlock.isAlert) config.alertTextColor else config.textColor
            staticLayout("• $it", textWidth, false, BODY_FONT_SIZE, BODY_LEADING, color, paints).height.toFloat()
        } ?: 0f
        is HandoverSectionBlock -> BODY_LEADING + 4f
        is ParagraphBlock -> nextBlock.leading
        is AuditFooterBlock -> AUDIT_LEADING * 3f
        else -> 0f
    }

    private fun layoutHospitalHeader(
        builder: PageBuilder,
        block: HospitalHeaderBlock,
        textLeft: Float,
        textWidth: Float,
        config: PdfConfig,
        paints: RenderPaintCache,
    ) {
        val titleText = "${block.hospitalName} — Clinical Handover Report"
        val titleLayout = staticLayout(
            text = titleText,
            width = textWidth,
            bold = true,
            textSize = TITLE_FONT_SIZE,
            leading = TITLE_LEADING,
            color = config.primaryColor,
            paints = paints,
        )
        val titleHeight = maxOf(titleLayout.height.toFloat(), titleLayout.lineCount * TITLE_LEADING)
        val titleBaselineShift = if (titleLayout.lineCount == 1) {
            ((titleHeight - titleLayout.height) / 2f).coerceAtLeast(0f)
        } else {
            0f
        }
        builder.emit(height = titleHeight, spaceBefore = 0f, spaceAfter = TITLE_SPACE_AFTER) { canvas, top ->
            canvas.save()
            canvas.translate(textLeft, top + titleBaselineShift)
            titleLayout.draw(canvas)
            canvas.restore()
        }
        if (block.hospitalMeta.isNotBlank()) {
            val metaLayout = staticLayout(
                text = block.hospitalMeta,
                width = textWidth,
                bold = false,
                textSize = META_FONT_SIZE,
                leading = META_LEADING,
                color = config.mutedTextColor,
                paints = paints,
            )
            val metaHeight = maxOf(metaLayout.height.toFloat(), metaLayout.lineCount * META_LEADING)
            builder.emit(height = metaHeight, spaceBefore = 0f, spaceAfter = 0f) { canvas, top ->
                canvas.save()
                canvas.translate(textLeft, top)
                metaLayout.draw(canvas)
                canvas.restore()
            }
        }
    }

    private fun layoutSectionHeading(
        builder: PageBuilder,
        block: SectionHeadingBlock,
        textLeft: Float,
        textWidth: Float,
        config: PdfConfig,
        paints: RenderPaintCache,
        keepWithNextHeight: Float,
    ) {
        val layout = staticLayout(
            text = block.title,
            width = textWidth,
            bold = true,
            textSize = HEADING_FONT_SIZE,
            leading = HEADING_LEADING,
            color = config.primaryColor,
            paints = paints,
        )
        val headingHeight = maxOf(layout.height.toFloat(), layout.lineCount * HEADING_LEADING)
        val needed = headingHeight + HEADING_SPACE_AFTER + keepWithNextHeight
        if (builder.remainingWithSpaceBefore(HEADING_SPACE_BEFORE) < needed && !builder.isAtPageTop()) {
            builder.startNewPageIfUsed()
        }
        val baselineShift = if (layout.lineCount == 1) {
            ((headingHeight - layout.height) / 2f).coerceAtLeast(0f)
        } else {
            0f
        }
        builder.emit(
            height = headingHeight,
            spaceBefore = HEADING_SPACE_BEFORE,
            spaceAfter = HEADING_SPACE_AFTER,
        ) { canvas, top ->
            canvas.save()
            canvas.translate(textLeft, top + baselineShift)
            layout.draw(canvas)
            canvas.restore()
        }
    }

    private fun resolveColumnWidths(colWidthInches: List<Float>, availableWidth: Float): List<Float> {
        val rawPts = colWidthInches.map { it.coerceAtLeast(0.2f) * PT_PER_INCH }
        val total = rawPts.sum().coerceAtLeast(1f)
        val scale = availableWidth / total
        return rawPts.map { it * scale }
    }

    private fun layoutStyledTable(
        builder: PageBuilder,
        block: StyledTableBlock,
        tableLeft: Float,
        tableWidth: Float,
        config: PdfConfig,
        paints: RenderPaintCache,
    ) {
        val colWidths = resolveColumnWidths(block.colWidthInches, tableWidth)
        val headerBg = block.headerBgColor ?: config.primaryColor
        val headerRow = measureRow(block.headers, true, colWidths, config, paints)

        val firstDataRow = block.rows.firstOrNull()?.let {
            measureRow(it, false, colWidths, config, paints)
        }
        val minStart = headerRow.height + (firstDataRow?.height ?: 0f)
        if (builder.remaining() < minStart && !builder.isAtPageTop()) {
            builder.startNewPageIfUsed()
        }

        fun emitHeader(includeTopBorder: Boolean) {
            builder.emit(height = headerRow.height, spaceBefore = 0f, spaceAfter = 0f) { canvas, top ->
                drawRow(
                    canvas = canvas,
                    row = headerRow,
                    top = top,
                    left = tableLeft,
                    colWidths = colWidths,
                    bgPaint = paints.fillPaint(headerBg),
                    gridPaint = paints.gridPaint,
                    drawTopBorder = includeTopBorder,
                )
            }
        }

        emitHeader(includeTopBorder = true)

        block.rows.forEachIndexed { index, row ->
            val measured = if (index == 0 && firstDataRow != null) {
                firstDataRow
            } else {
                measureRow(row, false, colWidths, config, paints)
            }
            if (builder.remaining() < measured.height && !builder.isAtPageTop()) {
                builder.startNewPageIfUsed()
                if (block.repeatHeader) {
                    emitHeader(includeTopBorder = true)
                }
            }
            val bgPaint = if (config.zebraStriping && index % 2 == 1) {
                paints.zebraFillPaint
            } else {
                paints.whiteFillPaint
            }
            val drawTop = !block.repeatHeader && index > 0 && builder.isAtPageTop()
            builder.emit(height = measured.height, spaceBefore = 0f, spaceAfter = 0f) { canvas, top ->
                drawRow(
                    canvas = canvas,
                    row = measured,
                    top = top,
                    left = tableLeft,
                    colWidths = colWidths,
                    bgPaint = bgPaint,
                    gridPaint = paints.gridPaint,
                    drawTopBorder = drawTop,
                )
            }
        }
    }

    private fun measureRow(
        values: List<String>,
        isHeader: Boolean,
        colWidths: List<Float>,
        config: PdfConfig,
        paints: RenderPaintCache,
    ): MeasuredStyledRow {
        val textColor = if (isHeader) Color.WHITE else config.textColor
        val layouts = ArrayList<StaticLayout>(colWidths.size)
        var maxTextHeight = 0f
        for (idx in colWidths.indices) {
            val cellText = values.getOrElse(idx) { "" }
            val innerWidth = (colWidths[idx] - CELL_PAD_H * 2f).coerceAtLeast(10f)
            val layout = staticLayout(cellText, innerWidth, isHeader, TABLE_FONT_SIZE, TABLE_LEADING, textColor, paints)
            layouts.add(layout)
            maxTextHeight = maxOf(maxTextHeight, layout.height.toFloat())
        }
        return MeasuredStyledRow(
            layouts = layouts,
            height = maxOf(maxTextHeight + CELL_PAD_V * 2f, MIN_TABLE_ROW_HEIGHT),
        )
    }

    private fun drawRow(
        canvas: Canvas,
        row: MeasuredStyledRow,
        top: Float,
        left: Float,
        colWidths: List<Float>,
        bgPaint: Paint,
        gridPaint: Paint,
        drawTopBorder: Boolean,
    ) {
        val totalWidth = colWidths.sum()
        val bottom = top + row.height
        canvas.drawRect(left, top, left + totalWidth, bottom, bgPaint)

        var x = left
        for (idx in colWidths.indices) {
            val colW = colWidths[idx]
            val layout = row.layouts[idx]
            val textTopOffset = if (layout.lineCount <= 1) {
                ((row.height - layout.height) / 2f).coerceAtLeast(CELL_PAD_V)
            } else {
                CELL_PAD_V
            }
            canvas.save()
            canvas.translate(x + CELL_PAD_H, top + textTopOffset)
            layout.draw(canvas)
            canvas.restore()
            x += colW
        }

        // Draw crisp single-stroke grid (no double-drawn internal borders).
        if (drawTopBorder) {
            canvas.drawLine(left, top, left + totalWidth, top, gridPaint)
        }
        canvas.drawLine(left, bottom, left + totalWidth, bottom, gridPaint)
        var vx = left
        canvas.drawLine(vx, top, vx, bottom, gridPaint)
        for (colW in colWidths) {
            vx += colW
            canvas.drawLine(vx, top, vx, bottom, gridPaint)
        }
    }

    private fun layoutBulletList(
        builder: PageBuilder,
        block: BulletListBlock,
        textLeft: Float,
        textWidth: Float,
        config: PdfConfig,
        paints: RenderPaintCache,
    ) {
        val color = if (block.isAlert) config.alertTextColor else config.textColor
        block.items.forEach { item ->
            val layout = staticLayout("• $item", textWidth, false, BODY_FONT_SIZE, BODY_LEADING, color, paints)
            layoutSliced(builder, layout, textLeft, textWidth)
        }
    }

    private fun layoutHandoverSection(
        builder: PageBuilder,
        block: HandoverSectionBlock,
        textLeft: Float,
        textWidth: Float,
        config: PdfConfig,
        paints: RenderPaintCache,
    ) {
        val text = SpannableStringBuilder().apply {
            val secStart = length
            append("${block.sectionKey}: ")
            setSpan(StyleSpan(Typeface.BOLD), secStart, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            block.fields.forEachIndexed { idx, (label, value) ->
                if (idx > 0) append(" | ")
                val lblStart = length
                append("$label:")
                setSpan(StyleSpan(Typeface.BOLD), lblStart, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                append(" $value")
            }
        }
        val layout = staticLayoutSpanned(text, textWidth, BODY_FONT_SIZE, BODY_LEADING, config.textColor, paints)
        layoutSliced(builder, layout, textLeft, textWidth)
    }

    private fun layoutParagraph(
        builder: PageBuilder,
        block: ParagraphBlock,
        textLeft: Float,
        textWidth: Float,
        config: PdfConfig,
        paints: RenderPaintCache,
    ) {
        val color = if (block.isMuted) config.mutedTextColor else config.textColor
        val layout = staticLayout(block.text, textWidth, false, block.fontSize, block.leading, color, paints)
        layoutSliced(builder, layout, textLeft, textWidth)
    }

    private fun layoutAuditFooter(
        builder: PageBuilder,
        block: AuditFooterBlock,
        textLeft: Float,
        textWidth: Float,
        config: PdfConfig,
        paints: RenderPaintCache,
    ) {
        val span = SpannableStringBuilder().apply {
            fun appendLine(label: String, value: String, trailingNewline: Boolean) {
                val start = length
                append("$label:")
                setSpan(StyleSpan(Typeface.BOLD), start, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                append(" $value")
                if (trailingNewline) append('\n')
            }
            appendLine("Payload Hash", block.payloadHash, true)
            appendLine("Block Hash (v2)", block.blockHash, true)
            appendLine("Previous Hash", block.previousHash, false)
        }
        val layout = staticLayoutSpanned(span, textWidth, AUDIT_FONT_SIZE, AUDIT_LEADING, config.mutedTextColor, paints)
        layoutSliced(builder, layout, textLeft, textWidth)
    }

    private fun layoutSliced(
        builder: PageBuilder,
        layout: StaticLayout,
        left: Float,
        width: Float,
    ) {
        val lineCount = layout.lineCount
        if (lineCount == 0) return
        var lineIdx = 0
        while (lineIdx < lineCount) {
            val firstLineH = (layout.getLineBottom(lineIdx) - layout.getLineTop(lineIdx)).toFloat().coerceAtLeast(1f)
            if (builder.remaining() < firstLineH && !builder.isAtPageTop()) {
                builder.startNewPageIfUsed()
            }
            val avail = builder.remaining().coerceAtLeast(firstLineH)
            val sliceStartTop = layout.getLineTop(lineIdx)
            var endLine = lineIdx
            while (endLine < lineCount) {
                val nextBottom = layout.getLineBottom(endLine)
                if (nextBottom - sliceStartTop > avail && endLine > lineIdx) {
                    break
                }
                endLine++
            }
            val sliceBottom = layout.getLineBottom(endLine - 1)
            val sliceHeight = (sliceBottom - sliceStartTop).toFloat().coerceAtLeast(1f)
            builder.emit(height = sliceHeight, spaceBefore = 0f, spaceAfter = 0f) { canvas, top ->
                canvas.save()
                canvas.translate(left, top - sliceStartTop)
                canvas.clipRect(0f, sliceStartTop.toFloat(), width, sliceBottom.toFloat())
                layout.draw(canvas)
                canvas.restore()
            }
            lineIdx = endLine
        }
    }

    private fun drawWatermark(canvas: Canvas, config: PdfConfig) {
        val text = config.watermark?.trim() ?: return
        if (text.isEmpty()) return
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = 0x1A6B7280
            textSize = 54f
            typeface = Typeface.create(Typeface.SANS_SERIF, Typeface.BOLD)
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

    private fun staticLayout(
        text: String,
        width: Float,
        bold: Boolean,
        textSize: Float,
        leading: Float,
        color: Int,
        paints: RenderPaintCache,
    ): StaticLayout {
        val paint = paints.textPaint(textSize, bold, color)
        val safeWidth = width.toInt().coerceAtLeast(1)
        val spacingAdd = (leading - textSize).coerceAtLeast(0f)
        return StaticLayout.Builder.obtain(text, 0, text.length, paint, safeWidth)
            .setAlignment(Layout.Alignment.ALIGN_NORMAL)
            .setLineSpacing(spacingAdd, 1f)
            .setIncludePad(false)
            .build()
    }

    private fun staticLayoutSpanned(
        text: CharSequence,
        width: Float,
        textSize: Float,
        leading: Float,
        color: Int,
        paints: RenderPaintCache,
    ): StaticLayout {
        val paint = paints.textPaint(textSize, false, color)
        val safeWidth = width.toInt().coerceAtLeast(1)
        val spacingAdd = (leading - textSize).coerceAtLeast(0f)
        return StaticLayout.Builder.obtain(text, 0, text.length, paint, safeWidth)
            .setAlignment(Layout.Alignment.ALIGN_NORMAL)
            .setLineSpacing(spacingAdd, 1f)
            .setIncludePad(false)
            .build()
    }
}
