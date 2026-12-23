package com.fieldtorecord.pdfexport.engine

enum class PageSize(val pointsWidth: Float, val pointsHeight: Float) {
    LETTER(612f, 792f),
    A4(595f, 842f),
}

/**
 * Styling defaults matching tools/pdf-reference/pdf_generator.py exactly:
 * - 0.6 inch (43.2 pt) margins
 * - Primary navy #0F3D5E
 * - Allergy table header crimson #7F1D1D
 * - Slate muted text #475569
 * - Alert crimson #991B1B
 * - Grid border #CBD5E1 (0.4 pt)
 * - Alternating row tint #F8FAFC
 */
data class PdfConfig(
    val pageSize: PageSize = PageSize.LETTER,
    val marginPt: Float = 43.2f,
    val primaryColor: Int = 0xFF0F3D5E.toInt(),
    val allergyHeaderColor: Int = 0xFF7F1D1D.toInt(),
    val textColor: Int = 0xFF000000.toInt(),
    val mutedTextColor: Int = 0xFF475569.toInt(),
    val alertTextColor: Int = 0xFF991B1B.toInt(),
    val borderColor: Int = 0xFFCBD5E1.toInt(),
    val zebraRowColor: Int = 0xFFF8FAFC.toInt(),
    val watermark: String? = null,
    val zebraStriping: Boolean = true,
)
