package com.fieldtorecord.pdfexport

object TestJsonFixtures {
    const val FULL_STRUCTURED_JSON = """
    {
      "documentTitle":"Emergency Clinical Handover",
      "documentId":"EMS-2026-000123",
      "subtitle":"Paramedic transfer record",
      "generatedAt":"2026-12-15T06:53:19Z",
      "statusTag":"VERIFIED",
      "statusSeverity":"CRITICAL",
      "alerts":["Critical: airway review required","Allergy: penicillin"],
      "metadataPairs":[
        {"key":"Patient","value":"Example Patient"},
        {"key":"Age","value":"57 years"},
        {"key":"Sex","value":"Female"},
        {"key":"Unit","value":"Medic 12"},
        {"key":"Chief Complaint","value":"Chest pain"},
        {"key":"Transfer","value":"Emergency department"}
      ],
      "tables":[
        {"title":"Physiological Readings","columnHeaders":["Time","BP","HR","SpO2"],"columnWeights":[1,1,1,1],"rows":[["06:40","148/92","112","96%"],["06:45","142/88","104","97%"],["06:50","136/84","98","98%"]]},
        {"title":"Actions","columnHeaders":["Item","Status","Notes"],"columnWeights":[1.4,1,2],"rows":[["Aspirin","ADMINISTERED","324 mg"],["Nitroglycerin","WITHHELD","Blood pressure below protocol"],["12-lead ECG","PERFORMED","Documented ST changes"]]}
      ],
      "textSections":[{"heading":"Clinical Summary","body":"Patient remains stable during transport. Continuous monitoring and serial reassessment were performed. A & B are documented; values 37.8°C, 500 µg, ≥ 94%, and A → B are preserved.","monospace":false}],
      "sealSection":{"title":"Audit Seal","entries":{"sha256":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","record":"signed"}}
    }
    """.trimIndent()

    val MULTIPAGE_STRESS_JSON: String = buildString {
        append("""
        {
          "documentTitle":"Longitudinal Audit and Telemetry Report",
          "documentId":"STRESS-""")
        append("A".repeat(64))
        append("""
          ",
          "subtitle":"High-volume edge-case dataset",
          "generatedAt":"2026-12-15T06:53:19-05:00",
          "statusTag":"WARNING",
          "statusSeverity":"WARNING",
          "alerts":["< 90% saturation"," > 120 heart rate","A & B"],
          "metadataPairs":[{"key":"URL","value":"https://example.invalid/"""")
        append("x".repeat(64))
        append("\"},{\"key\":\"Quoted\",\"value\":\"\\\"quoted\\\" and 'single'\"}],")
        append("\"tables\":[{\"title\":\"Stress Measurements\",\"columnHeaders\":[\"Index\",\"Reading\",\"Hash\",\"Location\"],\"columnWeights\":[0.5,1,3,1],\"rows\":[")
        repeat(35) { i ->
            if (i > 0) append(',')
            append("[\"")
            append(i + 1)
            append("\",\"≥ 94% / 37.8°C / 500 µg\",\"")
            append(if (i % 2 == 0) "a".repeat(64) else "b".repeat(64))
            append("\",\"A → B\"]")
        }
        append("]}],")
        append("\"textSections\":[{\"heading\":\"Narrative\",\"body\":\"This multi-paragraph narrative intentionally contains a very long unbroken identifier ")
        append("z".repeat(96))
        append(". First paragraph remains readable. Second paragraph documents < 90%, > 120, A & B, \\\"quoted\\\", 'single', 37.8°C, 500 µg, ≥ 94%, and A → B.\\n\\nThe final paragraph verifies clean wrapping and pagination.\"}],")
        append("\"sealSection\":{\"title\":\"Verification Seal\",\"entries\":[{\"key\":\"SHA-256\",\"value\":\"")
        append("c".repeat(64))
        append("\"}]}}")
    }

    const val SPARSE_NULL_JSON = """
    {
      "documentTitle":null,
      "documentId":"",
      "subtitle":null,
      "generatedAt":null,
      "statusTag":null,
      "statusSeverity":null,
      "alerts":[],
      "metadataPairs":[],
      "tables":[],
      "textSections":[],
      "sealSection":null
    }
    """.trimIndent()
}
