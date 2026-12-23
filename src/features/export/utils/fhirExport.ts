import type { ClinicalNote } from '../../../core/types/types';

function medStatusToFhir(status?: string): string {
  const val = (status || '').toUpperCase();
  if (['ADMINISTERED', 'GIVEN', 'COMPLETED'].includes(val)) {
    return 'completed';
  }
  if (['NOT_ADMINISTERED', 'WITHHELD'].includes(val)) {
    return 'not-done';
  }
  if (val === 'PLANNED') {
    return 'in-progress';
  }
  return 'unknown';
}

function procStatusToFhir(status?: string): string {
  const val = (status || '').toUpperCase();
  if (['PERFORMED', 'COMPLETED', 'ADMINISTERED'].includes(val)) {
    return 'completed';
  }
  if (['NOT_ADMINISTERED', 'WITHHELD'].includes(val)) {
    return 'not-done';
  }
  if (val === 'PLANNED') {
    return 'preparation';
  }
  return 'unknown';
}

/**
 * On-device FHIR R4 collection Bundle builder matching edge_server/fhir_mapper.py.
 */
export function buildFhirR4Bundle(note: ClinicalNote): Record<string, unknown> {
  const encId = note.encounterId || 'ENC-LOCAL';
  const timestamp = note.timestamp || new Date().toISOString();
  const patientRef = `urn:uuid:patient-${encId}`;
  const encounterRef = `urn:uuid:encounter-${encId}`;
  const entries: Array<Record<string, unknown>> = [];

  const patient = note.patient;
  const patientResource: Record<string, unknown> = {
    resourceType: 'Patient',
    id: `patient-${encId}`,
  };
  if (patient?.name) {
    patientResource.name = [{ text: patient.name }];
  }
  if (patient?.patient_id) {
    patientResource.identifier = [{ value: patient.patient_id }];
  }
  if (patient?.sex === 'male' || patient?.sex === 'female') {
    patientResource.gender = patient.sex;
  }
  if (patient?.dob) {
    patientResource.birthDate = patient.dob;
  }
  entries.push({ fullUrl: patientRef, resource: patientResource });

  const encounterResource: Record<string, unknown> = {
    resourceType: 'Encounter',
    id: `encounter-${encId}`,
    status: 'finished',
    class: { code: 'EMER', display: 'emergency' },
    subject: { reference: patientRef },
    period: { start: timestamp },
  };
  if (note.chiefComplaint) {
    encounterResource.reasonCode = [{ text: note.chiefComplaint }];
  }
  if (note.disposition) {
    encounterResource.hospitalization = {
      destination: { display: note.disposition },
    };
  }
  entries.push({ fullUrl: encounterRef, resource: encounterResource });

  note.entry.forEach((item, idx) => {
    const n = idx + 1;
    if (item.resource === 'MedicationAdministration') {
      const spokenBrand = item.spokenPhrase || item.brandName;
      const medText = spokenBrand
        ? `${item.drug || 'unknown'} (spoken: ${spokenBrand})`
        : item.drug || 'unknown';
      const medRes: Record<string, unknown> = {
        resourceType: 'MedicationAdministration',
        id: `med-${encId}-${n}`,
        status: medStatusToFhir(item.status),
        medicationCodeableConcept: { text: medText },
        subject: { reference: patientRef },
        context: { reference: encounterRef },
        effectiveDateTime: item.effectiveTime || timestamp,
      };
      if (item.dosage.value !== null || item.dosage.route) {
        medRes.dosage = {
          dose:
            item.dosage.value !== null
              ? { value: item.dosage.value, unit: item.dosage.unit || '' }
              : null,
          route:
            item.dosage.route && item.dosage.route !== 'UNSPECIFIED'
              ? { text: item.dosage.route }
              : null,
        };
      }
      if (item.reason) {
        medRes.reasonCode = [{ text: item.reason }];
      }
      entries.push({ fullUrl: `urn:uuid:med-${encId}-${n}`, resource: medRes });
    } else {
      const procRes: Record<string, unknown> = {
        resourceType: 'Procedure',
        id: `proc-${encId}-${n}`,
        status: procStatusToFhir(item.status),
        code: { text: item.name || 'unknown' },
        subject: { reference: patientRef },
        encounter: { reference: encounterRef },
      };
      if (item.details) {
        procRes.note = [{ text: item.details }];
      }
      entries.push({ fullUrl: `urn:uuid:proc-${encId}-${n}`, resource: procRes });
    }
  });

  (note.vitals || []).forEach((vital, idx) => {
    entries.push({
      fullUrl: `urn:uuid:vital-${encId}-${idx + 1}`,
      resource: {
        resourceType: 'Observation',
        id: `vital-${encId}-${idx + 1}`,
        status: 'final',
        category: [{ coding: [{ code: 'vital-signs', display: 'Vital Signs' }] }],
        code: { text: vital.label },
        subject: { reference: patientRef },
        encounter: { reference: encounterRef },
        valueString: `${vital.value} ${vital.unit}`.trim(),
      },
    });
  });

  (note.allergiesStructured || []).forEach((alg, idx) => {
    const resource: Record<string, unknown> = {
      resourceType: 'AllergyIntolerance',
      id: `allergy-${encId}-${idx + 1}`,
      patient: { reference: patientRef },
      code: { text: alg.allergen },
      clinicalStatus: { coding: [{ code: 'active' }] },
    };
    if (alg.reaction) {
      resource.reaction = [{ manifestation: [{ text: alg.reaction }] }];
    }
    entries.push({ fullUrl: `urn:uuid:allergy-${encId}-${idx + 1}`, resource });
  });

  return {
    resourceType: 'Bundle',
    id: `bundle-${encId}`,
    type: 'collection',
    timestamp,
    meta: {
      tag: [
        {
          system: `urn:field-to-record:${note.sealScope === 'local' ? 'local-audit-hash' : 'audit-hash'}`,
          code: note.auditHash || '',
        },
      ],
    },
    entry: entries,
  };
}
