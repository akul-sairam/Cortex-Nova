package com.fieldtorecord.pdfexport.model

sealed interface PdfBlock

data class HeaderBannerBlock(
    val title: String,
    val documentId: String,
    val subtitle: String,
    val generatedAt: String,
    val statusTag: String,
    val statusSeverity: PdfStatusSeverity,
) : PdfBlock

data class CalloutBlock(val alerts: List<String>) : PdfBlock

data class KeyValueGridBlock(
    val pairs: List<Pair<String, String>>,
    val columns: Int = 2,
) : PdfBlock

data class TableBlock(
    val title: String,
    val headers: List<String>,
    val columnWeights: List<Float>,
    val rows: List<List<String>>,
    val repeatHeader: Boolean = true,
) : PdfBlock

data class TextSectionBlock(
    val heading: String,
    val body: String,
    val monospace: Boolean = false,
) : PdfBlock

data class SealBlock(
    val title: String,
    val entries: List<Pair<String, String>>,
) : PdfBlock
