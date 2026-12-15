package com.fieldtorecord.pdfexport

object AndroidTestFixtures {
    const val FULL_STRUCTURED_JSON = """
    {
      "documentTitle":"Emergency Clinical Handover",
      "documentId":"EMS-2026-000123",
      "subtitle":"Paramedic transfer record",
      "generatedAt":"2026-12-15T06:53:19Z",
      "statusTag":"VERIFIED",
      "statusSeverity":"CRITICAL",
      "alerts":["Critical: airway review required","Allergy: penicillin"],
      "metadataPairs":[{"key":"Patient","value":"Example"},{"key":"Unit","value":"Medic 12"},{"key":"Chief Complaint","value":"Chest pain"},{"key":"Transfer","value":"Emergency department"},{"key":"Age","value":"57"},{"key":"Sex","value":"Female"}],
      "tables":[{"title":"Readings","columnHeaders":["Time","BP","HR","SpO2"],"columnWeights":[1,1,1,1],"rows":[["06:40","148/92","112","96%"],["06:45","142/88","104","97%"]]}],
      "textSections":[{"heading":"Summary","body":"A & B, < 90%, > 120, 37.8°C, 500 µg, ≥ 94%, A → B."}],
      "sealSection":{"title":"Audit Seal","entries":{"sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"}}
    }
    """.trimIndent()

    val MULTIPAGE_STRESS_JSON: String = buildString {
        append("""{"documentTitle":"Stress Report","documentId":"STRESS","statusTag":"WARNING","statusSeverity":"WARNING","alerts":["A & B"],"metadataPairs":[],"tables":[{"title":"Stress","columnHeaders":["N","Hash","Special"],"columnWeights":[1,3,2],"rows":[""")
        repeat(35) { i ->
            if (i > 0) append(',')
            append("""["${i + 1}","${"a".repeat(64)}","37.8°C 500 µg < 90% > 120"]""")
        }
        append("""]}],"textSections":[{"heading":"Narrative","body":""")
        append("\"")
        append("z".repeat(96))
        append(""" \n\nA & B, "quoted", 'single', A → B."}],"sealSection":null}""")
    }

    const val SPARSE_NULL_JSON = """
    {"documentTitle":null,"documentId":"","subtitle":null,"generatedAt":null,"statusTag":null,"statusSeverity":null,"alerts":[],"metadataPairs":[],"tables":[],"textSections":[],"sealSection":null}
    """.trimIndent()
}
