package com.fieldtorecord.pdfexport.model

/**
 * Standalone hospital header metadata matching json-to-pdf-updated/pdf_generator.py HospitalInfo.
 */
data class HospitalInfo(
    val hospitalName: String = DEFAULT_HOSPITAL_NAME,
    val hospitalCode: String? = null,
    val address: String? = null,
    val contactNumber: String? = null,
) {
    fun metaLine(): String = listOfNotNull(hospitalCode, address, contactNumber)
        .map { it.trim() }
        .filter { it.isNotEmpty() }
        .joinToString(" | ")

    companion object {
        const val DEFAULT_HOSPITAL_NAME = "Cortex Nova Hospital"
    }
}

/**
 * Normalized clinical handover record matching json-to-pdf-updated/pdf_generator.py.
 */
data class PdfDocumentInput(
    val encounterId: String = "UNKNOWN",
    val verificationStatus: String = "UNVERIFIED",
    val receivedAt: String = "N/A",
    val recordStatus: String = "PENDING",
    val unit: String = "N/A",
    val clinician: String = "N/A",
    val schemaVersion: String = "v2",
    val hospital: HospitalInfo = HospitalInfo(),
    val patientRows: List<Pair<String, String>> = emptyList(),
    val summaryRows: List<Pair<String, String>> = emptyList(),
    val alerts: List<String> = emptyList(),
    val vitals: List<List<String>> = emptyList(),
    val allergies: List<List<String>> = emptyList(),
    val medications: List<List<String>> = emptyList(),
    val procedures: List<List<String>> = emptyList(),
    val observations: List<List<String>> = emptyList(),
    val handoverSections: List<Pair<String, List<Pair<String, String>>>> = emptyList(),
    val historicalContext: List<String> = emptyList(),
    val transcript: String? = null,
    val payloadHash: String? = null,
    val blockHash: String? = null,
    val previousHash: String? = null,
)
