package com.fieldtorecord.pdfexport.mapper

import com.fieldtorecord.pdfexport.model.*
import org.json.JSONArray
import org.json.JSONException
import org.json.JSONObject
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeParseException

class JsonToPdfMapper(private val targetZone: ZoneId = ZoneId.systemDefault()) {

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
            add(TableBlock(table.title, table.columnHeaders, table.columnWeights,
                table.rows.ifEmpty { listOf(listOf("None recorded")) }, true))
        }
        input.textSections.forEach { section ->
            add(TextSectionBlock(section.heading, section.body, section.monospace))
        }
        input.sealSection?.let { add(SealBlock(it.title, it.entries)) }
    }

    fun normalize(root: JSONObject): PdfDocumentInput {
        val title = cleanText(firstString(root, "documentTitle", "title"), "Untitled Report")
        val documentId = cleanText(firstString(root, "documentId", "id", "encounterId"), "UNASSIGNED")
        val subtitle = cleanText(firstString(root, "subtitle", "description"), "No subtitle")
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
        val value = cleanTextOrNull(raw)
        if (value == null) return "Unspecified time"
        val normalized = value.trim()
        return try {
            val zoned = if (normalized.endsWith("Z", ignoreCase = true)) {
                Instant.parse(normalized).atZone(targetZone)
            } else if (Regex("[+-]\\d{2}:?\\d{2}$").containsMatchIn(normalized)) {
                java.time.ZonedDateTime.parse(normalized).withZoneSameInstant(targetZone)
            } else {
                Instant.parse(normalized).atZone(targetZone)
            }
            val label = targetZone.getDisplayName(java.time.format.TextStyle.SHORT, java.util.Locale.ENGLISH)
            DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss").format(zoned) + " $label"
        } catch (_: DateTimeParseException) {
            try {
                val local = java.time.LocalDateTime.parse(normalized)
                val zoned = local.atZone(targetZone)
                val label = targetZone.getDisplayName(java.time.format.TextStyle.SHORT, java.util.Locale.ENGLISH)
                DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss").format(zoned) + " $label"
            } catch (_: Exception) {
                sanitize(normalized)
            }
        } catch (_: Exception) {
            sanitize(normalized)
        }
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
                rows += when (row) {
                    is JSONArray -> (0 until row.length()).map { sanitize(row.opt(it).toDisplayString()) }
                    is JSONObject -> headers.map { sanitize(row.opt(it).toDisplayString()) }
                    else -> listOf(sanitize(row.toDisplayString()))
                }
            }
        }
        return PdfTableSection(title, headers, weights.take(headers.size),
            rows.ifEmpty { listOf(listOf("None recorded")) })
    }

    private fun severityFrom(raw: String?): PdfStatusSeverity = when (raw?.uppercase()) {
        "WARNING", "WARN", "ADVISORY" -> PdfStatusSeverity.WARNING
        "CRITICAL", "URGENT", "HIGH" -> PdfStatusSeverity.CRITICAL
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
        }.filter { it.isNotBlank() && it != "null" }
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
            .replace('\u0000', '\uFFFD')
            .trim()

        private fun cleanTextOrNull(value: String?): String? =
            if (value.isNullOrBlank() || value == "null") null else sanitize(value)

        private fun cleanText(value: String?, fallback: String): String =
            if (value.isNullOrBlank() || value == "null") fallback else sanitize(value)

        private fun Any?.toDisplayString(): String = when (this) {
            null, JSONObject.NULL -> ""
            is String -> sanitize(this)
            else -> sanitize(toString())
        }
    }
}
