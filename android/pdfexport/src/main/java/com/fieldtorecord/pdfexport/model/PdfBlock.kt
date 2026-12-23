package com.fieldtorecord.pdfexport.model

sealed interface PdfBlock

data class HospitalHeaderBlock(
    val hospitalName: String,
    val hospitalMeta: String,
) : PdfBlock

data class SpacerBlock(
    val heightPt: Float,
) : PdfBlock

data class SectionHeadingBlock(
    val title: String,
) : PdfBlock

data class StyledTableBlock(
    val headers: List<String>,
    val rows: List<List<String>>,
    val colWidthInches: List<Float>,
    val headerBgColor: Int? = null,
    val repeatHeader: Boolean = true,
) : PdfBlock

data class BulletListBlock(
    val items: List<String>,
    val isAlert: Boolean = false,
) : PdfBlock

data class HandoverSectionBlock(
    val sectionKey: String,
    val fields: List<Pair<String, String>>,
) : PdfBlock

data class ParagraphBlock(
    val text: String,
    val fontSize: Float = 9f,
    val leading: Float = 12f,
    val isMuted: Boolean = false,
) : PdfBlock

data class AuditFooterBlock(
    val payloadHash: String,
    val blockHash: String,
    val previousHash: String,
) : PdfBlock
