package com.fieldtorecord.pdfexport.engine

enum class PageSize(val pointsWidth: Float, val pointsHeight: Float) {
    LETTER(612f, 792f),
    A4(595f, 842f)
}

data class PdfConfig(
    val pageSize: PageSize = PageSize.LETTER,
    val marginPt: Float = 36f,
    val runningHeaderHeightPt: Float = 42f,
    val runningFooterHeightPt: Float = 30f,
    val textColor: Int = 0xFF111827.toInt(),
    val mutedTextColor: Int = 0xFF4B5563.toInt(),
    val borderColor: Int = 0xFFD1D5DB.toInt(),
    val warningColor: Int = 0xFF92400E.toInt(),
    val criticalColor: Int = 0xFF991B1B.toInt(),
    val watermark: String? = null,
    val zebraStriping: Boolean = true,
)
