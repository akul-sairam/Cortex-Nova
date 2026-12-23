package com.fieldtorecord.pdfexport.mapper

import com.fieldtorecord.pdfexport.engine.PdfConfig
import com.fieldtorecord.pdfexport.model.*
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/**
 * Pure-Kotlin port of json-to-pdf-updated/pdf_generator.py mapping.
 *
 * Accepts a raw ClinicalNote JSON object (matching ClinicalNoteIngest / src/types.ts),
 * optionally carrying embedded `hospital` and `recordMeta`/`record_meta` objects, OR a
 * wrapper object `{ "clinicalData": { ... }, "hospital": { ... }, "recordMeta": { ... } }`.
 *
 * Uses SimpleDateFormat + TimeZone (API 1+) so minSdk 24-25 never needs java.time desugaring.
 */
class JsonToPdfMapper(
    private val defaultConfig: PdfConfig = PdfConfig(),
) {

    fun parse(rawJson: String): PdfDocumentInput {
        if (rawJson.isBlank()) throw IllegalArgumentException("JSON input is empty")
        val root = try {
            JSONObject(rawJson)
        } catch (_: JSONException) {
            throw IllegalArgumentException("Malformed JSON: expected a JSON object")
        }
        return normalize(root)
    }

    fun normalize(root: JSONObject): PdfDocumentInput {
        val wrappedClinical = optJsonObject(root, "clinicalData", "clinical_data")
        val data = wrappedClinical ?: root
        val meta = optJsonObject(root, "recordMeta", "record_meta") ?: JSONObject()
        val hospitalObj = optJsonObject(root, "hospital") ?: optJsonObject(data, "hospital")

        val hospital = HospitalInfo(
            hospitalName = firstNonBlank(hospitalObj, "hospital_name", "hospitalName")
                ?: HospitalInfo.DEFAULT_HOSPITAL_NAME,
            hospitalCode = firstNonBlank(hospitalObj, "hospital_code", "hospitalCode"),
            address = firstNonBlank(hospitalObj, "address"),
            contactNumber = firstNonBlank(hospitalObj, "contact_number", "contactNumber"),
        )

        val encounterId = firstNonBlank(meta, "encounter_id", "encounterId")
            ?: firstNonBlank(data, "encounterId", "encounter_id")
            ?: "UNKNOWN"
        val verificationStatus = firstNonBlank(meta, "verification_status", "verificationStatus")
            ?: "UNVERIFIED"
        val receivedAtRaw = if (hasNonNullKey(meta, "received_at") || hasNonNullKey(meta, "receivedAt")) {
            firstNonBlank(meta, "received_at", "receivedAt")
        } else {
            firstNonBlank(data, "timestamp")
        }
        val receivedAt = formatReceivedAtUtc(receivedAtRaw)
        val recordStatus = firstNonBlank(meta, "record_status", "recordStatus")
            ?: firstNonBlank(data, "reviewStatus", "review_status")
            ?: "PENDING"
        val schemaVersion = firstNonBlank(meta, "schema_version", "schemaVersion") ?: "v2"
        val unit = firstNonBlank(data, "unit") ?: "N/A"
        val clinician = firstNonBlank(data, "clinician") ?: "N/A"

        val payloadHash = if (meta.has("payload_hash") || meta.has("payloadHash")) {
            firstNonBlank(meta, "payload_hash", "payloadHash")
        } else {
            firstNonBlank(data, "payloadHash", "payload_hash")
        }
        val rawBlockHash = if (meta.has("block_hash") || meta.has("blockHash")) {
            firstNonBlank(meta, "block_hash", "blockHash")
        } else {
            firstNonBlank(data, "auditHash", "audit_hash")
        }
        val blockHash = rawBlockHash?.takeIf { it.isNotBlank() && it != UNSEALED_OFFLINE }
        val previousHash = if (meta.has("previous_hash") || meta.has("previousHash")) {
            firstNonBlank(meta, "previous_hash", "previousHash")
        } else {
            firstNonBlank(data, "previousHash", "previous_hash")
        }

        // Patient Information (only if object has at least one non-null/non-empty value)
        val patientObj = optJsonObject(data, "patient")
        val patientRows = buildList {
            if (patientObj != null && hasAnyNonEmptyValue(patientObj)) {
                addIfPresent("Name", firstNonBlank(patientObj, "name"))
                addIfPresent("Patient ID", firstNonBlank(patientObj, "patient_id", "patientId"))
                addIfPresent("DOB", firstNonBlank(patientObj, "dob"))
                val ageVal = optNonNullValue(patientObj, "age")
                if (ageVal != null) {
                    val ageUnit = firstNonBlank(patientObj, "age_unit", "ageUnit") ?: ""
                    val ageStr = "${formatJsonValue(ageVal)} $ageUnit".trim()
                    addIfPresent("Age", ageStr)
                }
                addIfPresent("Sex", firstNonBlank(patientObj, "sex"))
                addIfPresent("Allergy Status", firstNonBlank(patientObj, "allergy_status", "allergyStatus"))
                addIfPresent("Pregnancy Status", firstNonBlank(patientObj, "pregnancy_status", "pregnancyStatus"))
            }
        }

        // Incident & Clinical Summary
        val incidentObj = optJsonObject(data, "incident")
        val summaryRows = buildList {
            addIfPresent("Chief Complaint", firstNonBlank(data, "chiefComplaint", "chief_complaint"))
            addIfPresent("Disposition", firstNonBlank(data, "disposition"))
            if (incidentObj != null) {
                addIfPresent("Incident ID", firstNonBlank(incidentObj, "incident_id", "incidentId"))
                addIfPresent("Location", firstNonBlank(incidentObj, "location"))
                addIfPresent("Transport Priority", firstNonBlank(incidentObj, "transport_priority", "transportPriority"))
                addIfPresent("ETA", firstNonBlank(incidentObj, "eta"))
            }
        }

        // Alerts & Allergy Conflicts
        val alerts = buildList {
            optJsonArray(data, "alerts")?.let { arr ->
                for (i in 0 until arr.length()) {
                    val text = cleanValue(arr.opt(i))
                    if (text.isNotEmpty()) add(text)
                }
            }
            optJsonArray(data, "allergyMedicationConflicts")?.let { arr ->
                for (i in 0 until arr.length()) {
                    val conflict = arr.optJSONObject(i) ?: continue
                    val severity = firstNonBlank(conflict, "severity") ?: ""
                    val medication = firstNonBlank(conflict, "medication") ?: ""
                    val allergen = firstNonBlank(conflict, "allergen") ?: ""
                    add("ALLERGY CONFLICT ($severity): $medication vs $allergen")
                }
            }
        }

        // Vitals
        val vitals = buildList {
            optJsonArray(data, "vitals")?.let { arr ->
                for (i in 0 until arr.length()) {
                    val v = arr.optJSONObject(i) ?: continue
                    val abnormal = v.optBoolean("abnormal", false)
                    val severity = firstNonBlank(v, "severity")
                        ?: if (abnormal) "ABNORMAL" else "NORMAL"
                    add(
                        listOf(
                            firstNonBlank(v, "label") ?: "",
                            cleanValue(optNonNullValue(v, "value")),
                            firstNonBlank(v, "unit") ?: "",
                            severity,
                            firstNonBlank(v, "time") ?: EM_DASH,
                        ),
                    )
                }
            }
        }

        // Allergies
        val allergies = buildList {
            optJsonArray(data, "allergiesStructured")?.let { arr ->
                for (i in 0 until arr.length()) {
                    val al = arr.optJSONObject(i) ?: continue
                    add(
                        listOf(
                            firstNonBlank(al, "allergen") ?: "",
                            firstNonBlank(al, "reaction") ?: EM_DASH,
                            firstNonBlank(al, "severity") ?: "",
                        ),
                    )
                }
            }
        }

        // Medications & Procedures
        val medications = mutableListOf<List<String>>()
        val procedures = mutableListOf<List<String>>()
        optJsonArray(data, "entry")?.let { arr ->
            for (i in 0 until arr.length()) {
                val entry = arr.optJSONObject(i) ?: continue
                when (firstNonBlank(entry, "resource")) {
                    "MedicationAdministration" -> {
                        val dosage = optJsonObject(entry, "dosage")
                        val rawDose = optNonNullValue(dosage, "value")
                        val doseUnit = firstNonBlank(dosage, "unit")
                            ?: firstNonBlank(entry, "unit")
                            ?: ""
                        val topDose = firstNonBlank(entry, "dose")
                        val doseStr = when {
                            rawDose != null -> "${formatJsonValue(rawDose)} $doseUnit".trim()
                            topDose != null -> topDose
                            else -> EM_DASH
                        }
                        val rawRoute = firstNonBlank(dosage, "route")
                            ?: firstNonBlank(entry, "route")
                        val routeStr = rawRoute
                            ?.takeIf { !it.equals("UNSPECIFIED", ignoreCase = true) }
                            ?: EM_DASH
                        val drugName = firstNonBlank(entry, "drug") ?: ""
                        val spoken = firstNonBlank(entry, "spokenPhrase", "spoken_phrase", "brandName", "brand_name")
                        val medLabel = if (spoken != null && !spoken.equals(drugName, ignoreCase = true)) {
                            "$drugName ($spoken)"
                        } else {
                            drugName
                        }
                        val timeStr = firstNonBlank(entry, "effectiveTime", "effective_time", "timing", "frequency")
                            ?: EM_DASH
                        medications.add(listOf(medLabel, doseStr, routeStr, timeStr))
                    }
                    "Procedure" -> {
                        procedures.add(
                            listOf(
                                firstNonBlank(entry, "name") ?: "",
                                firstNonBlank(entry, "status") ?: EM_DASH,
                                firstNonBlank(entry, "details") ?: EM_DASH,
                                firstNonBlank(entry, "performedTime") ?: EM_DASH,
                            ),
                        )
                    }
                }
            }
        }

        // Clinical Observations
        val observations = buildList {
            optJsonArray(data, "observations")?.let { arr ->
                for (i in 0 until arr.length()) {
                    val obs = arr.optJSONObject(i) ?: continue
                    add(
                        listOf(
                            firstNonBlank(obs, "observation") ?: "",
                            firstNonBlank(obs, "status") ?: "",
                            firstNonBlank(obs, "time") ?: "",
                            firstNonBlank(obs, "sourceText") ?: EM_DASH,
                        ),
                    )
                }
            }
        }

        // Handover Summary (SAMPLE / MIST)
        val handoverObj = optJsonObject(data, "handoverSummary")
        val handoverSections = buildList {
            if (handoverObj != null) {
                for (sectionKey in listOf("SAMPLE", "MIST")) {
                    val sec = optJsonObject(handoverObj, sectionKey) ?: continue
                    val parts = buildList {
                        val keys = sec.keys()
                        while (keys.hasNext()) {
                            val key = keys.next()
                            val rawVal = sec.opt(key)
                            val formatted = formatHandoverValue(rawVal)
                            if (formatted != null) {
                                add(toTitleCase(key.replace('_', ' ')) to formatted)
                            }
                        }
                    }
                    if (parts.isNotEmpty()) {
                        add(sectionKey to parts)
                    }
                }
            }
        }

        // Medical History / Context
        val historicalContext = buildList {
            optJsonArray(data, "historicalContext")?.let { arr ->
                for (i in 0 until arr.length()) {
                    val item = cleanValue(arr.opt(i))
                    if (item.isNotEmpty()) add(item)
                }
            }
        }

        val transcript = firstNonBlank(data, "transcript")

        return PdfDocumentInput(
            encounterId = encounterId,
            verificationStatus = verificationStatus,
            receivedAt = receivedAt,
            recordStatus = recordStatus,
            unit = unit,
            clinician = clinician,
            schemaVersion = schemaVersion,
            hospital = hospital,
            patientRows = patientRows,
            summaryRows = summaryRows,
            alerts = alerts,
            vitals = vitals,
            allergies = allergies,
            medications = medications,
            procedures = procedures,
            observations = observations,
            handoverSections = handoverSections,
            historicalContext = historicalContext,
            transcript = transcript,
            payloadHash = payloadHash,
            blockHash = blockHash,
            previousHash = previousHash,
        )
    }

    /**
     * Emits blocks in the exact 14-section order of json-to-pdf-updated/pdf_generator.py.
     */
    fun toBlocks(input: PdfDocumentInput): List<PdfBlock> = buildList {
        // 1. Hospital Header
        add(HospitalHeaderBlock(input.hospital.hospitalName, input.hospital.metaLine()))
        add(SpacerBlock(8f))

        // 2. Encounter & Audit Summary Table
        add(
            StyledTableBlock(
                headers = listOf("Field", "Value", "Field", "Value"),
                rows = listOf(
                    listOf("Encounter ID", input.encounterId, "Verification", input.verificationStatus),
                    listOf("Received At (UTC)", input.receivedAt, "Record Status", input.recordStatus),
                    listOf("Unit / Clinician", "${input.unit} / ${input.clinician}", "Schema Version", input.schemaVersion),
                ),
                colWidthInches = ENCOUNTER_COL_WIDTHS_IN,
            ),
        )
        add(SpacerBlock(6f))

        // 3. Patient Information
        if (input.patientRows.isNotEmpty()) {
            add(SectionHeadingBlock("Patient Information"))
            add(
                StyledTableBlock(
                    headers = listOf("Attribute", "Details"),
                    rows = input.patientRows.map { listOf(it.first, it.second) },
                    colWidthInches = TWO_COL_WIDTHS_IN,
                ),
            )
        }

        // 4. Incident & Clinical Summary
        if (input.summaryRows.isNotEmpty()) {
            add(SectionHeadingBlock("Incident & Clinical Summary"))
            add(
                StyledTableBlock(
                    headers = listOf("Item", "Details"),
                    rows = input.summaryRows.map { listOf(it.first, it.second) },
                    colWidthInches = TWO_COL_WIDTHS_IN,
                ),
            )
        }

        // 5. Emergency Alerts & Safety Warnings
        if (input.alerts.isNotEmpty()) {
            add(SectionHeadingBlock("Emergency Alerts & Safety Warnings"))
            add(BulletListBlock(input.alerts, isAlert = true))
        }

        // 6. Vital Signs
        if (input.vitals.isNotEmpty()) {
            add(SectionHeadingBlock("Vital Signs"))
            add(
                StyledTableBlock(
                    headers = listOf("Vital", "Value", "Unit", "Severity", "Time"),
                    rows = input.vitals,
                    colWidthInches = VITALS_COL_WIDTHS_IN,
                ),
            )
        }

        // 7. Allergies (crimson #7F1D1D header)
        if (input.allergies.isNotEmpty()) {
            add(SectionHeadingBlock("Allergies"))
            add(
                StyledTableBlock(
                    headers = listOf("Allergen", "Reaction", "Severity"),
                    rows = input.allergies,
                    colWidthInches = ALLERGIES_COL_WIDTHS_IN,
                    headerBgColor = defaultConfig.allergyHeaderColor,
                ),
            )
        }

        // 8. Medications Administered
        if (input.medications.isNotEmpty()) {
            add(SectionHeadingBlock("Medications Administered"))
            add(
                StyledTableBlock(
                    headers = listOf("Medicine", "Dosage", "Route", "Time"),
                    rows = input.medications,
                    colWidthInches = MEDS_COL_WIDTHS_IN,
                ),
            )
        }

        // 9. Procedures
        if (input.procedures.isNotEmpty()) {
            add(SectionHeadingBlock("Procedures"))
            add(
                StyledTableBlock(
                    headers = listOf("Procedure", "Status", "Details", "Performed Time"),
                    rows = input.procedures,
                    colWidthInches = PROCS_COL_WIDTHS_IN,
                ),
            )
        }

        // 10. Clinical Observations
        if (input.observations.isNotEmpty()) {
            add(SectionHeadingBlock("Clinical Observations"))
            add(
                StyledTableBlock(
                    headers = listOf("Observation", "Status", "Time", "Source"),
                    rows = input.observations,
                    colWidthInches = OBS_COL_WIDTHS_IN,
                ),
            )
        }

        // 11. Clinical Handover Summary (SAMPLE / MIST)
        if (input.handoverSections.isNotEmpty()) {
            add(SectionHeadingBlock("Clinical Handover Summary"))
            input.handoverSections.forEach { (sectionKey, fields) ->
                add(HandoverSectionBlock(sectionKey, fields))
                add(SpacerBlock(3f))
            }
        }

        // 12. Medical History & Context
        if (input.historicalContext.isNotEmpty()) {
            add(SectionHeadingBlock("Medical History & Context"))
            add(BulletListBlock(input.historicalContext, isAlert = false))
        }

        // 13. Original Clinical Transcript
        if (!input.transcript.isNullOrBlank()) {
            add(SectionHeadingBlock("Original Clinical Transcript"))
            add(ParagraphBlock(input.transcript, fontSize = 9f, leading = 12f, isMuted = false))
        }

        // 14. Audit & Cryptographic Verification Reference
        add(SpacerBlock(10f))
        add(SectionHeadingBlock("Audit & Cryptographic Verification Reference"))
        add(
            AuditFooterBlock(
                payloadHash = input.payloadHash ?: "N/A",
                blockHash = input.blockHash ?: "N/A",
                previousHash = input.previousHash ?: "N/A",
            ),
        )
    }

    fun formatReceivedAtUtc(raw: String?): String {
        val value = raw?.trim()
        if (value.isNullOrEmpty()) return "N/A"
        val parsed = parseIsoDate(value) ?: return sanitize(value)
        val outFmt = SimpleDateFormat("yyyy-MM-dd HH:mm:ss 'UTC'", Locale.ENGLISH).apply {
            timeZone = TimeZone.getTimeZone("UTC")
        }
        return outFmt.format(parsed)
    }

    private fun parseIsoDate(raw: String): Date? {
        val normalized = raw
            .replace(Regex("Z$", RegexOption.IGNORE_CASE), "+00:00")
            .replace(Regex("([+-]\\d{2})(\\d{2})$"), "$1:$2")
        // Truncate sub-millisecond fractional digits so SimpleDateFormat parses micro/nanoseconds.
        val millisNormalized = normalized.replace(
            Regex("(\\.\\d{3})\\d+"),
            "$1",
        )
        val candidates = listOf(
            "yyyy-MM-dd'T'HH:mm:ss.SSSXXX",
            "yyyy-MM-dd'T'HH:mm:ssXXX",
            "yyyy-MM-dd'T'HH:mm:ss.SSS",
            "yyyy-MM-dd'T'HH:mm:ss",
            "yyyy-MM-dd HH:mm:ssXXX",
            "yyyy-MM-dd HH:mm:ss",
        )
        for (pattern in candidates) {
            try {
                val fmt = SimpleDateFormat(pattern, Locale.ENGLISH).apply {
                    isLenient = false
                    timeZone = TimeZone.getTimeZone("UTC")
                }
                val dt = fmt.parse(millisNormalized)
                if (dt != null) return dt
            } catch (_: Exception) {
                // Try next ISO pattern.
            }
        }
        return null
    }

    private fun MutableList<Pair<String, String>>.addIfPresent(label: String, value: String?) {
        if (!value.isNullOrBlank()) {
            add(label to value)
        }
    }

    private fun hasAnyNonEmptyValue(obj: JSONObject): Boolean {
        val keys = obj.keys()
        while (keys.hasNext()) {
            val v = obj.opt(keys.next())
            if (v != null && v != JSONObject.NULL && cleanValue(v).isNotEmpty()) {
                return true
            }
        }
        return false
    }

    private fun formatHandoverValue(raw: Any?): String? {
        if (raw == null || raw == JSONObject.NULL) return null
        return when (raw) {
            is JSONArray -> {
                if (raw.length() == 0) return null
                val items = (0 until raw.length())
                    .map { cleanValue(raw.opt(it)) }
                    .filter { it.isNotEmpty() }
                if (items.isEmpty()) null else items.joinToString(", ")
            }
            is Boolean -> if (raw) "True" else null
            is Number -> if (raw.toDouble() == 0.0) null else formatJsonValue(raw)
            else -> {
                val text = sanitize(raw.toString())
                text.ifEmpty { null }
            }
        }
    }

    private fun toTitleCase(input: String): String {
        val sb = StringBuilder(input.length)
        var capitalizeNext = true
        for (ch in input) {
            if (ch.isLetter()) {
                sb.append(if (capitalizeNext) ch.titlecaseChar() else ch.lowercaseChar())
                capitalizeNext = false
            } else {
                sb.append(ch)
                capitalizeNext = true
            }
        }
        return sb.toString()
    }

    private fun hasNonNullKey(obj: JSONObject, key: String): Boolean =
        obj.has(key) && !obj.isNull(key)

    private fun optJsonObject(obj: JSONObject?, vararg keys: String): JSONObject? {
        if (obj == null) return null
        for (key in keys) {
            val value = obj.opt(key)
            if (value is JSONObject) return value
        }
        return null
    }

    private fun optJsonArray(obj: JSONObject?, key: String): JSONArray? {
        if (obj == null) return null
        val value = obj.opt(key)
        return value as? JSONArray
    }

    private fun optNonNullValue(obj: JSONObject?, key: String): Any? {
        if (obj == null) return null
        val value = obj.opt(key)
        return if (value == null || value == JSONObject.NULL) null else value
    }

    private fun firstNonBlank(obj: JSONObject?, vararg keys: String): String? {
        if (obj == null) return null
        for (key in keys) {
            val value = obj.opt(key)
            if (value != null && value != JSONObject.NULL) {
                val text = cleanValue(value)
                if (text.isNotEmpty()) return text
            }
        }
        return null
    }

    private fun cleanValue(value: Any?): String {
        if (value == null || value == JSONObject.NULL) return ""
        return sanitize(formatJsonValue(value))
    }

    private fun formatJsonValue(value: Any): String = when (value) {
        is Double -> if (value.isFinite() && value == Math.rint(value)) value.toLong().toString() else value.toString()
        is Float -> if (value.isFinite() && value.toDouble() == Math.rint(value.toDouble())) value.toLong().toString() else value.toString()
        else -> value.toString()
    }

    companion object {
        const val UNSEALED_OFFLINE = "UNSEALED-OFFLINE"
        private const val EM_DASH = "\u2014"

        // Column widths matching json-to-pdf-updated/pdf_generator.py (each row sums to 7.3 in).
        val ENCOUNTER_COL_WIDTHS_IN = listOf(1.2f, 2.45f, 1.2f, 2.45f)
        val TWO_COL_WIDTHS_IN = listOf(2.0f, 5.3f)
        val VITALS_COL_WIDTHS_IN = listOf(1.8f, 1.3f, 1.1f, 1.3f, 1.8f)
        val ALLERGIES_COL_WIDTHS_IN = listOf(2.4f, 3.3f, 1.6f)
        val MEDS_COL_WIDTHS_IN = listOf(2.4f, 1.5f, 1.4f, 2.0f)
        val PROCS_COL_WIDTHS_IN = listOf(2.2f, 1.2f, 2.3f, 1.6f)
        val OBS_COL_WIDTHS_IN = listOf(2.2f, 1.2f, 1.3f, 2.6f)

        fun sanitize(value: String): String = value
            .replace(Regex("[\\p{Cntrl}&&[^\\t\\n\\r]]"), "")
            .trim()
    }
}
