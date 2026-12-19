package com.fieldtorecord.pdfexport.mapper

import com.fieldtorecord.pdfexport.model.*
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/**
 * Uses java.util.TimeZone + SimpleDateFormat (API 1+) so minSdk 24-25 never hits
 * java.time NoClassDefFoundError without requiring core library desugaring.
 */
class JsonToPdfMapper(private val targetTimeZone: TimeZone = TimeZone.getDefault()) {

    constructor(zoneId: java.time.ZoneId) : this(TimeZone.getTimeZone(zoneId.id))

    fun parse(rawJson: String): PdfDocumentInput {
        if (rawJson.isBlank()) throw IllegalArgumentException("JSON input is empty")
        val root = try {
            JSONObject(rawJson)
        } catch (_: JSONException) {
            throw IllegalArgumentException("Malformed JSON: expected a JSON object")
        }
        return normalize(root)
    }

    fun toBlocks(input: PdfDocumentInput): List<PdfBlock> = buildList {
        add(HeaderBannerBlock(input.documentTitle, input.documentId, input.subtitle,
            input.generatedAt, input.statusTag, input.statusSeverity))
        if (input.alerts.isNotEmpty()) add(CalloutBlock(input.alerts))
        if (input.metadataPairs.isNotEmpty()) add(KeyValueGridBlock(input.metadataPairs))
        input.tables.forEach { table ->
            val colCount = table.columnHeaders.size.coerceAtLeast(1)
            val rows = if (table.rows.isEmpty()) {
                listOf(List(colCount) { idx -> if (idx == 0) "None recorded" else "" })
            } else {
                table.rows.map { fitRowToColumns(it, colCount) }
            }
            add(TableBlock(table.title, table.columnHeaders, table.columnWeights, rows, true))
        }
        input.textSections.forEach { section ->
            add(TextSectionBlock(section.heading, section.body, section.monospace))
        }
        input.sealSection?.let { add(SealBlock(it.title, it.entries)) }
    }

    fun normalize(root: JSONObject): PdfDocumentInput {
        val title = cleanText(firstString(root, "documentTitle", "title"), "Untitled Report")
        val documentId = cleanText(firstString(root, "documentId", "id", "encounterId"), "UNASSIGNED")
        val subtitle = cleanText(firstString(root, "subtitle", "description"), "")
        val generatedAt = formatTimestamp(firstString(root, "generatedAt", "timestamp", "createdAt"))
        val statusTag = cleanText(firstString(root, "statusTag", "status", "transferStatus"), "UNSPECIFIED")
        val severity = severityFrom(firstString(root, "statusSeverity", "severity"))

        val alerts = stringArray(root.optJSONArray("alerts"))
            .ifEmpty { stringArray(root.optJSONArray("criticalAlerts")) }
        val metadataPairs = if (root.optJSONObject("metadata") != null) {
            jsonObjectPairs(root.optJSONObject("metadata"))
        } else {
            jsonArrayPairs(root.optJSONArray("metadataPairs"))
        }

        val tables = mutableListOf<PdfTableSection>()
        root.optJSONArray("tables")?.let { array ->
            for (i in 0 until array.length()) {
                val value = array.opt(i)
                if (value is JSONObject) tables += parseTable(value)
            }
        }
        if (tables.isEmpty()) {
            tables += PdfTableSection("No tables recorded", listOf("Detail"),
                listOf(1f), listOf(listOf("None recorded")))
        }

        val textSections = mutableListOf<PdfTextSection>()
        root.optJSONArray("textSections")?.let { array ->
            for (i in 0 until array.length()) {
                val value = array.opt(i)
                if (value is JSONObject) {
                    val heading = cleanText(value.optString("heading"), "Summary")
                    val body = cleanText(value.optString("body"),
                        cleanText(value.optString("text"), "No details recorded"))
                    textSections += PdfTextSection(heading, body, value.optBoolean("monospace", false))
                }
            }
        }
        if (textSections.isEmpty()) {
            val narrative = firstString(root, "narrative", "summary", "body")
            if (!narrative.isNullOrBlank()) {
                textSections += PdfTextSection("Summary", cleanText(narrative, "No details recorded"))
            }
        }

        val seal = when (val value = root.opt("sealSection")) {
            is JSONObject -> PdfSealSection(
                cleanText(value.optString("title"), "Verification Seal"),
                jsonObjectPairs(value.optJSONObject("entries"))
                    .ifEmpty { jsonArrayPairs(value.optJSONArray("entries")) }
            )
            else -> null
        }

        return PdfDocumentInput(title, documentId, subtitle, generatedAt, statusTag, severity,
            alerts, metadataPairs, tables, textSections, seal)
    }

    fun formatTimestamp(raw: String?): String {
        val value = cleanTextOrNull(raw) ?: return "Unspecified time"
        val normalized = value.trim()
        val parsed = parseIsoDate(normalized) ?: return sanitize(normalized)
        val outFmt = SimpleDateFormat("yyyy-MM-dd HH:mm:ss", Locale.ENGLISH).apply {
            timeZone = targetTimeZone
        }
        val label = targetTimeZone.getDisplayName(targetTimeZone.inDaylightTime(parsed), TimeZone.SHORT, Locale.ENGLISH)
        return "${outFmt.format(parsed)} $label"
    }

    private fun parseIsoDate(raw: String): Date? {
        val candidates = listOf(
            "yyyy-MM-dd'T'HH:mm:ss.SSSXXX",
            "yyyy-MM-dd'T'HH:mm:ssXXX",
            "yyyy-MM-dd'T'HH:mm:ss.SSSZ",
            "yyyy-MM-dd'T'HH:mm:ssZ",
            "yyyy-MM-dd'T'HH:mm:ss",
            "yyyy-MM-dd HH:mm:ss",
        )
        val normalized = raw
            .replace(Regex("Z$", RegexOption.IGNORE_CASE), "+00:00")
            .replace(Regex("([+-]\\d{2})(\\d{2})$"), "$1:$2")
        for (pattern in candidates) {
            try {
                val fmt = SimpleDateFormat(pattern, Locale.ENGLISH).apply {
                    isLenient = false
                    timeZone = TimeZone.getTimeZone("UTC")
                }
                val dt = fmt.parse(normalized)
                if (dt != null) return dt
            } catch (_: Exception) {
                // Try next ISO pattern.
            }
        }
        return null
    }

    private fun parseTable(root: JSONObject): PdfTableSection {
        val title = cleanText(firstString(root, "title", "sectionTitle"), "Table")
        val headers = stringArray(root.optJSONArray("columnHeaders"))
            .ifEmpty { stringArray(root.optJSONArray("headers")).ifEmpty { listOf("Detail") } }
        val weights = mutableListOf<Float>()
        root.optJSONArray("columnWeights")?.let { array ->
            for (i in 0 until array.length()) {
                val weight = array.optDouble(i, 1.0).toFloat()
                weights += if (weight > 0f) weight else 1f
            }
        }
        while (weights.size < headers.size) weights += 1f

        val rows = mutableListOf<List<String>>()
        root.optJSONArray("rows")?.let { array ->
            for (i in 0 until array.length()) {
                val row = array.opt(i)
                val cells = when (row) {
                    is JSONArray -> (0 until row.length()).map { sanitize(row.opt(it).toDisplayString()) }
                    is JSONObject -> headers.map { sanitize(row.opt(it).toDisplayString()) }
                    else -> listOf(sanitize(row.toDisplayString()))
                }
                rows += fitRowToColumns(cells, headers.size)
            }
        }
        return PdfTableSection(
            title,
            headers,
            weights.take(headers.size),
            rows.ifEmpty { listOf(List(headers.size) { idx -> if (idx == 0) "None recorded" else "" }) },
        )
    }

    private fun fitRowToColumns(row: List<String>, columns: Int): List<String> {
        if (row.size == columns) return row
        if (row.size > columns) return row.take(columns)
        return row + List(columns - row.size) { "" }
    }

    private fun severityFrom(raw: String?): PdfStatusSeverity = when (raw?.uppercase(Locale.ENGLISH)) {
        "WARNING", "WARN", "ADVISORY", "MEDIUM", "CAUTION", "PROVISIONAL" -> PdfStatusSeverity.WARNING
        "CRITICAL", "URGENT", "HIGH", "ERROR", "ALERT" -> PdfStatusSeverity.CRITICAL
        else -> PdfStatusSeverity.NORMAL
    }

    private fun firstString(root: JSONObject, vararg keys: String): String? {
        for (key in keys) {
            val value = root.opt(key)
            if (value != null && value != JSONObject.NULL) return sanitize(value.toString())
        }
        return null
    }

    private fun stringArray(array: JSONArray?): List<String> {
        if (array == null) return emptyList()
        return buildList {
            for (i in 0 until array.length()) add(sanitize(array.opt(i).toDisplayString()))
        }.filter { it.isNotBlank() }
    }

    private fun jsonObjectPairs(value: JSONObject?): List<Pair<String, String>> {
        if (value == null) return emptyList()
        val pairs = mutableListOf<Pair<String, String>>()
        value.keys().forEachRemaining { key ->
            val item = value.opt(key)
            if (item != null && item != JSONObject.NULL) {
                pairs += sanitize(key) to sanitize(item.toDisplayString())
            }
        }
        return pairs
    }

    private fun jsonArrayPairs(value: JSONArray?): List<Pair<String, String>> {
        if (value == null) return emptyList()
        val pairs = mutableListOf<Pair<String, String>>()
        for (i in 0 until value.length()) {
            val item = value.opt(i)
            if (item is JSONObject) {
                val key = firstString(item, "key", "label", "name")
                val data = firstString(item, "value", "text")
                if (key != null && data != null) pairs += sanitize(key) to sanitize(data)
            }
        }
        return pairs
    }

    companion object {
        fun sanitize(value: String): String = value
            .replace(Regex("[\\p{Cntrl}&&[^\\t\\n\\r]]"), "")
            .trim()

        private fun cleanTextOrNull(value: String?): String? =
            if (value.isNullOrBlank()) null else sanitize(value)

        private fun cleanText(value: String?, fallback: String): String =
            if (value.isNullOrBlank()) fallback else sanitize(value)

        private fun Any?.toDisplayString(): String = when (this) {
            null, JSONObject.NULL -> ""
            is String -> sanitize(this)
            else -> sanitize(toString())
        }
    }
}
