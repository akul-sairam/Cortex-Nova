package com.fieldtorecord.pdfexport

import com.fieldtorecord.pdfexport.mapper.JsonToPdfMapper
import com.fieldtorecord.pdfexport.model.AuditFooterBlock
import com.fieldtorecord.pdfexport.model.BulletListBlock
import com.fieldtorecord.pdfexport.model.HandoverSectionBlock
import com.fieldtorecord.pdfexport.model.HospitalHeaderBlock
import com.fieldtorecord.pdfexport.model.ParagraphBlock
import com.fieldtorecord.pdfexport.model.SectionHeadingBlock
import com.fieldtorecord.pdfexport.model.StyledTableBlock
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class JsonToPdfMapperTest {
    private val mapper = JsonToPdfMapper()

    @Test
    fun sampleNoteMapsAll14SectionsInExactServerOrder() {
        val sampleFile = File("../../tools/pdf-reference/sample_note.json")
        val json = if (sampleFile.exists()) {
            sampleFile.readText(Charsets.UTF_8)
        } else {
            File("tools/pdf-reference/sample_note.json").readText(Charsets.UTF_8)
        }
        val input = mapper.parse(json)
        assertEquals("LOC-1766379500-SAMPLE", input.encounterId)
        assertEquals("UNVERIFIED", input.verificationStatus)
        assertEquals("2026-12-22 10:15:00 UTC", input.receivedAt)
        assertEquals("PENDING", input.recordStatus)
        assertEquals("Medic 1", input.unit)
        assertEquals("Field Paramedic", input.clinician)
        assertEquals("v2", input.schemaVersion)
        assertNull(input.blockHash) // UNSEALED-OFFLINE normalizes to null

        val blocks = mapper.toBlocks(input)
        val header = blocks.first() as HospitalHeaderBlock
        assertEquals("Cortex Nova Hospital", header.hospitalName)
        assertEquals("", header.hospitalMeta)

        val headings = blocks.filterIsInstance<SectionHeadingBlock>().map { it.title }
        assertEquals(
            listOf(
                "Patient Information",
                "Incident & Clinical Summary",
                "Emergency Alerts & Safety Warnings",
                "Vital Signs",
                "Allergies",
                "Medications Administered",
                "Procedures",
                "Clinical Observations",
                "Clinical Handover Summary",
                "Medical History & Context",
                "Original Clinical Transcript",
                "Audit & Cryptographic Verification Reference",
            ),
            headings,
        )

        val tables = blocks.filterIsInstance<StyledTableBlock>()
        // Encounter summary + Patient + Incident + Vitals + Allergies + Meds + Procs + Obs = 8 tables
        assertEquals(8, tables.size)
        // Every table sums to 7.3 in on Letter with 0.6 in margins.
        tables.forEach { table ->
            assertEquals(7.3f, table.colWidthInches.sum(), 0.001f)
        }

        // Allergy table header uses crimson #7F1D1D.
        val allergyTable = tables[4]
        assertEquals(listOf("Allergen", "Reaction", "Severity"), allergyTable.headers)
        assertEquals(0xFF7F1D1D.toInt(), allergyTable.headerBgColor)

        // Medication table renders Medicine | Dosage | Route | Time with clean integer dose formatting.
        val medTable = tables[5]
        assertEquals(listOf("Medicine", "Dosage", "Route", "Time"), medTable.headers)
        assertEquals(listOf("ondansetron", "4 mg", "IV", "10:14"), medTable.rows[0])

        // Alerts include allergy conflict line.
        val alertBullets = blocks.filterIsInstance<BulletListBlock>().first { it.isAlert }
        assertTrue(alertBullets.items.contains("Hypertensive BP reading"))
        assertTrue(alertBullets.items.contains("ALLERGY CONFLICT (MODERATE): Amoxicillin vs Penicillin"))

        // Handover sections include SAMPLE and MIST.
        val handover = blocks.filterIsInstance<HandoverSectionBlock>()
        assertEquals(listOf("SAMPLE", "MIST"), handover.map { it.sectionKey })

        // Transcript present.
        val transcript = blocks.filterIsInstance<ParagraphBlock>().single()
        assertTrue(transcript.text.contains("ondansetron"))

        // Audit footer shows N/A for UNSEALED-OFFLINE block hash.
        val audit = blocks.filterIsInstance<AuditFooterBlock>().single()
        assertEquals("N/A", audit.payloadHash)
        assertEquals("N/A", audit.blockHash)
        assertEquals("N/A", audit.previousHash)
    }

    @Test
    fun wrappedPayloadSupportsHospitalAndVerifiedRecordMeta() {
        val wrapped = """
            {
              "clinicalData": {
                "resourceType": "Bundle",
                "encounterId": "LOC-1766379500-DUCK",
                "unit": "Medic 9",
                "clinician": "A. Nair",
                "auditHash": "${"b".repeat(64)}",
                "payloadHash": "${"a".repeat(64)}",
                "previousHash": "${"0".repeat(64)}",
                "entry": []
              },
              "hospital": {
                "hospital_name": "Test EMS Receiving Hospital",
                "hospital_code": "ER-1",
                "address": "100 Medical Center Dr",
                "contact_number": "+1-555-0100"
              },
              "recordMeta": {
                "verification_status": "VERIFIED",
                "received_at": "2026-12-22T15:45:00+05:30",
                "record_status": "APPROVED",
                "schema_version": "v2"
              }
            }
        """.trimIndent()
        val input = mapper.parse(wrapped)
        assertEquals("LOC-1766379500-DUCK", input.encounterId)
        assertEquals("VERIFIED", input.verificationStatus)
        assertEquals("2026-12-22 10:15:00 UTC", input.receivedAt)
        assertEquals("APPROVED", input.recordStatus)
        assertEquals("Test EMS Receiving Hospital", input.hospital.hospitalName)
        assertEquals("ER-1 | 100 Medical Center Dr | +1-555-0100", input.hospital.metaLine())
        assertEquals("a".repeat(64), input.payloadHash)
        assertEquals("b".repeat(64), input.blockHash)
        assertEquals("0".repeat(64), input.previousHash)
    }

    @Test
    fun minimalJsonPreservesLiteralSpecialCharsAndUsesDefaults() {
        val minimal = """
            {
              "resourceType": "Bundle",
              "encounterId": "LOC-MIN-1",
              "chiefComplaint": "Pain <severe> & nausea",
              "auditHash": "UNSEALED-OFFLINE",
              "entry": []
            }
        """.trimIndent()
        val input = mapper.parse(minimal)
        assertEquals("LOC-MIN-1", input.encounterId)
        assertEquals("N/A", input.receivedAt)
        assertEquals("PENDING", input.recordStatus)
        assertEquals("N/A", input.unit)
        assertEquals("N/A", input.clinician)
        assertNull(input.blockHash)
        assertEquals(listOf("Chief Complaint" to "Pain <severe> & nausea"), input.summaryRows)

        val blocks = mapper.toBlocks(input)
        val headings = blocks.filterIsInstance<SectionHeadingBlock>().map { it.title }
        assertEquals(
            listOf(
                "Incident & Clinical Summary",
                "Audit & Cryptographic Verification Reference",
            ),
            headings,
        )
    }

    @Test
    fun nullPatientFieldsAndEmptyHandoverAreSkipped() {
        val payload = """
            {
              "encounterId": "LOC-NULLS",
              "patient": { "name": null, "age": null, "sex": "" },
              "handoverSummary": { "SAMPLE": { "allergies": [], "medications": null } },
              "vitals": [{ "label": "SpO2", "value": "91", "unit": "%", "abnormal": true }],
              "entry": [
                {
                  "resource": "MedicationAdministration",
                  "drug": "epinephrine",
                  "dosage": { "value": 0.5, "unit": "mg", "route": "IM" }
                }
              ]
            }
        """.trimIndent()
        val input = mapper.parse(payload)
        assertTrue(input.patientRows.isEmpty())
        assertTrue(input.handoverSections.isEmpty())
        assertEquals(listOf(listOf("SpO2", "91", "%", "ABNORMAL", "\u2014")), input.vitals)
        assertEquals(listOf(listOf("epinephrine", "0.5 mg", "IM", "\u2014")), input.medications)
    }

    @Test
    fun referencePdfFixtureMatchesExactSectionsAndFields() {
        val referenceJson = """
            {
              "resourceType": "Bundle",
              "encounterId": "LOC-TEST-20261222-01",
              "timestamp": "2026-12-22T13:05:30Z",
              "unit": "Medic 1",
              "clinician": "Field Paramedic",
              "chiefComplaint": "Acute chest pain",
              "transcript": "62 year old male with chest pain, given 300mg aspirin orally.",
              "auditHash": "UNSEALED-OFFLINE",
              "reviewStatus": "PENDING",
              "patient": {
                "name": "Robert Miller",
                "patient_id": "PT-2045",
                "age": 62,
                "age_unit": "years",
                "sex": "male",
                "allergy_status": "NKDA"
              },
              "vitals": [
                {
                  "label": "BP",
                  "value": "152/94",
                  "unit": "mmHg",
                  "abnormal": true,
                  "severity": "HIGH"
                }
              ],
              "entry": [
                {
                  "resource": "MedicationAdministration",
                  "drug": "aspirin",
                  "dosage": { "value": 300, "unit": "mg", "route": "PO" },
                  "status": "COMPLETED",
                  "effectiveTime": "18:28"
                }
              ],
              "hospital": {
                "hospital_name": "Cortex Nova General Hospital",
                "hospital_code": "CNH-MAIN",
                "address": "100 Medical Center Pkwy",
                "contact_number": "+1-555-0100"
              },
              "recordMeta": {
                "verification_status": "UNVERIFIED",
                "record_status": "PENDING",
                "schema_version": "v2"
              }
            }
        """.trimIndent()
        val input = mapper.parse(referenceJson)
        val blocks = mapper.toBlocks(input)

        val header = blocks.first() as HospitalHeaderBlock
        assertEquals("Cortex Nova General Hospital", header.hospitalName)
        assertEquals("CNH-MAIN | 100 Medical Center Pkwy | +1-555-0100", header.hospitalMeta)

        val headings = blocks.filterIsInstance<SectionHeadingBlock>().map { it.title }
        assertEquals(
            listOf(
                "Patient Information",
                "Incident & Clinical Summary",
                "Vital Signs",
                "Medications Administered",
                "Original Clinical Transcript",
                "Audit & Cryptographic Verification Reference",
            ),
            headings,
        )

        val tables = blocks.filterIsInstance<StyledTableBlock>()
        assertEquals(5, tables.size)
        assertEquals(
            listOf(
                listOf("Encounter ID", "LOC-TEST-20261222-01", "Verification", "UNVERIFIED"),
                listOf("Received At (UTC)", "2026-12-22 13:05:30 UTC", "Record Status", "PENDING"),
                listOf("Unit / Clinician", "Medic 1 / Field Paramedic", "Schema Version", "v2"),
            ),
            tables[0].rows,
        )
        assertEquals(
            listOf(
                listOf("Name", "Robert Miller"),
                listOf("Patient ID", "PT-2045"),
                listOf("Age", "62 years"),
                listOf("Sex", "male"),
                listOf("Allergy Status", "NKDA"),
            ),
            tables[1].rows,
        )
        assertEquals(listOf(listOf("Chief Complaint", "Acute chest pain")), tables[2].rows)
        assertEquals(listOf(listOf("BP", "152/94", "mmHg", "HIGH", "\u2014")), tables[3].rows)
        assertEquals(listOf(listOf("aspirin", "300 mg", "PO", "18:28")), tables[4].rows)

        val transcript = blocks.filterIsInstance<ParagraphBlock>().single()
        assertEquals("62 year old male with chest pain, given 300mg aspirin orally.", transcript.text)

        val audit = blocks.filterIsInstance<AuditFooterBlock>().single()
        assertEquals("N/A", audit.payloadHash)
        assertEquals("N/A", audit.blockHash)
        assertEquals("N/A", audit.previousHash)
    }

    @Test
    fun dosageAndRouteSurviveTopLevelFallbackAndSpokenBrandLabeling() {
        val json = """
            {
              "resourceType": "Bundle",
              "encounterId": "LOC-MED-1",
              "auditHash": "UNSEALED-OFFLINE",
              "entry": [
                {
                  "resource": "MedicationAdministration",
                  "drug": "paracetamol",
                  "spokenPhrase": "Dolo 650",
                  "dosage": { "value": 650, "unit": "mg", "route": "PO" },
                  "effectiveTime": "15 minutes ago (~02:30)"
                },
                {
                  "resource": "MedicationAdministration",
                  "drug": "salbutamol",
                  "dose": "2.5 mg",
                  "route": "Nebulized",
                  "timing": "5 minutes ago (~02:40)"
                },
                {
                  "resource": "MedicationAdministration",
                  "drug": "ipratropium bromide",
                  "brandName": "Duolin",
                  "dosage": { "value": null, "unit": "mcg", "route": "UNSPECIFIED" }
                }
              ]
            }
        """.trimIndent()
        val input = mapper.parse(json)
        assertEquals(
            listOf(
                listOf("paracetamol (Dolo 650)", "650 mg", "PO", "15 minutes ago (~02:30)"),
                listOf("salbutamol", "2.5 mg", "Nebulized", "5 minutes ago (~02:40)"),
                listOf("ipratropium bromide (Duolin)", "\u2014", "\u2014", "\u2014"),
            ),
            input.medications,
        )
    }

    @Test
    fun malformedOrBlankJsonThrowsIllegalArgument() {
        val err1 = assertThrows(IllegalArgumentException::class.java) { mapper.parse("{ bad json") }
        assertTrue(err1.message!!.contains("Malformed JSON"))
        val err2 = assertThrows(IllegalArgumentException::class.java) { mapper.parse("   ") }
        assertTrue(err2.message!!.contains("empty"))
    }
}
