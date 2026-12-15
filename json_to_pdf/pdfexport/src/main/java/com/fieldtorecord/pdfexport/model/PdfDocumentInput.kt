package com.fieldtorecord.pdfexport.model

enum class PdfStatusSeverity { NORMAL, WARNING, CRITICAL }

data class PdfTableSection(
    val title: String,
    val columnHeaders: List<String>,
    val columnWeights: List<Float>,
    val rows: List<List<String>>,
)

data class PdfTextSection(
    val heading: String,
    val body: String,
    val monospace: Boolean = false,
)

data class PdfSealSection(
    val title: String = "Verification Seal",
    val entries: List<Pair<String, String>>,
)

data class PdfDocumentInput(
    val documentTitle: String,
    val documentId: String,
    val subtitle: String,
    val generatedAt: String,
    val statusTag: String,
    val statusSeverity: PdfStatusSeverity,
    val alerts: List<String>,
    val metadataPairs: List<Pair<String, String>>,
    val tables: List<PdfTableSection>,
    val textSections: List<PdfTextSection>,
    val sealSection: PdfSealSection?,
)
