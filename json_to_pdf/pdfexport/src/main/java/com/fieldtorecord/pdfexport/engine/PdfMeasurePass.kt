package com.fieldtorecord.pdfexport.engine

import com.fieldtorecord.pdfexport.model.*
import kotlin.math.ceil
import kotlin.math.max

data class PdfMeasureStats(
    val totalPages: Int,
    val blockHeights: List<Float>,
)

object PdfMeasurePass {
    fun measure(blocks: List<PdfBlock>, config: PdfConfig = PdfConfig()): PdfMeasureStats {
        val contentWidth = config.pageSize.pointsWidth - config.marginPt * 2f
        val contentHeight = config.pageSize.pointsHeight -
            config.marginPt * 2f - config.runningHeaderHeightPt - config.runningFooterHeightPt
        var pages = 1
        var used = 0f
        val heights = mutableListOf<Float>()

        blocks.forEach { block ->
            val height = estimateBlockHeight(block, contentWidth)
            heights += height
            val orphanBreak = block is TextSectionBlock &&
                used + height > contentHeight &&
                used > 0f
            val tableBreak = block is TableBlock &&
                used + estimateTableHeader(block, contentWidth) > contentHeight &&
                used > 0f
            if (orphanBreak || tableBreak || used + height > contentHeight) {
                if (used > 0f) {
                    pages++
                    used = 0f
                }
            }
            if (height > contentHeight) {
                pages += ceil(height / contentHeight).toInt().coerceAtLeast(1) - 1
            }
            used = minOf(contentHeight, used + height)
        }
        return PdfMeasureStats(max(1, pages), heights)
    }

    private fun estimateBlockHeight(block: PdfBlock, width: Float): Float = when (block) {
        is HeaderBannerBlock -> 88f
        is CalloutBlock -> 34f + block.alerts.size * 22f
        is KeyValueGridBlock -> 28f + ceil(block.pairs.size / block.columns.coerceAtLeast(1).toFloat()).toInt() * 34f
        is TableBlock -> estimateTableHeader(block, width) +
            block.rows.sumOf { row ->
                val rowHeight = row.mapIndexed { i, cell ->
                    estimateWrappedLines(cell, max(24f, width * block.columnFraction(i))) * 16f
                }.maxOrNull() ?: 24f
                rowHeight.toDouble()
            }.toFloat() + 18f
        is TextSectionBlock -> 30f +
            estimateWrappedLines(block.body, width) * 15f
        is SealBlock -> 30f + block.entries.size * 26f
    }

    private fun estimateTableHeader(block: TableBlock, width: Float): Float =
        30f + (block.headers.maxOfOrNull { header ->
            estimateWrappedLines(header, width / block.headers.size.coerceAtLeast(1)) * 14f
        } ?: 30f)

    private fun estimateWrappedLines(text: String, width: Float): Int {
        val averageCharacterWidth = 7f
        val charactersPerLine = max(8, (width / averageCharacterWidth).toInt())
        val words = text.split(Regex("\\s+")).filter { it.isNotEmpty() }
        var lines = 1
        var lineLength = 0
        for (word in words) {
            val needed = if (lineLength == 0) word.length else lineLength + 1 + word.length
            if (needed > charactersPerLine) {
                val unbrokenParts = ceil(word.length.toFloat() / charactersPerLine).toInt()
                lines += unbrokenParts
                lineLength = word.length % charactersPerLine
            } else {
                lineLength = needed
            }
        }
        return lines.coerceAtLeast(1)
    }

    private fun TableBlock.columnFraction(index: Int): Float {
        val weights = columnWeights.ifEmpty { List(headers.size) { 1f } }
        val total = weights.sum().coerceAtLeast(1f)
        return weights.getOrElse(index) { 1f } / total
    }
}
