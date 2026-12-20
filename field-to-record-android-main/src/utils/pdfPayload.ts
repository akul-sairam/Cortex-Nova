import type { ClinicalNote, PdfDocumentJson } from '../types';

export const WARNING_LABELS: Record<string, string> = {
  MISSING_DOSE: 'Medication dose missing or unconfirmed',
  MISSING_ROUTE: 'Medication route not specified',
  MISSING_EVENT_TIME: 'Event time not specified in dictation',
  AMBIGUOUS_EVENT_TIME: 'Multiple conflicting times detected',
  AMBIGUOUS_EVENT_REFERENCE: 'Ambiguous confirmation reference',
  ADMINISTRATION_STATUS_UNCERTAIN: 'Medication administration status uncertain',
  MISSING_OXYGEN_FLOW_RATE: 'Oxygen flow rate missing or unconfirmed',
  MISSING_RECORD_START_TIME: 'Record start time missing',
  AMBIGUOUS_RECORD_START_TIME: 'Multiple record start times detected',
  ASR_FUZZY_MATCH: 'Medication recovered from possible speech typo — verify spelling',
  ASR_TERM_NORMALIZED: 'Spoken medication variant normalized — verify spelling',
  DOSE_OUT_OF_RANGE: 'Dose exceeds typical single-dose EMS limit — verify decimal/unit',
  UNUSUAL_ROUTE: 'Unusual administration route for this medication — verify',
  STRENGTH_MISMATCH: 'Spoken brand strength does not match common formulation — verify',
  VERIFY_COMBINATION_DOSE: 'Expanded from combination brand — confirm exact formulation strength',
};

function summarizeEntries(note: ClinicalNote): string {
  const parts: string[] = [];
  for (const item of note.entry) {
    if (item.resource === 'MedicationAdministration') {
      const val = item.dosage.value;
      const unit = item.dosage.unit || '';
      const route = item.dosage.route || '';
      const doseText = val !== null && val !== undefined ? `${val} ${unit}`.trim() : '';
      const routeText = route && route.toUpperCase() !== 'UNSPECIFIED' ? route.toUpperCase() : '';
      parts.push([item.drug, doseText, routeText].filter(Boolean).join(' '));
    } else {
      parts.push(item.name);
    }
  }
  if (parts.length === 0 && note.observations && note.observations.length > 0) {
    parts.push(...note.observations.slice(0, 2).map(o => `${o.observation} (${o.status})`));
  }
  return parts.length > 0 ? parts.join(' + ') : 'Clinical dictation note';
}

export function buildPdfJsonFromNote(
  note: ClinicalNote,
  transcriptFallback?: string,
  verificationValid?: boolean | null,
): PdfDocumentJson {
  // Never reuse a cached server PDF if the ledger verification failed or changed.
  if (
    note.pdfDocument &&
    typeof note.pdfDocument === 'object' &&
    verificationValid !== false &&
    verificationValid !== null
  ) {
    return note.pdfDocument;
  }

  const medRows: string[][] = [];
  const procRows: string[][] = [];
  const criticalAlerts = (note.alerts || []).filter(Boolean);
  const alerts: string[] = [...criticalAlerts];

  if (verificationValid === false) {
    alerts.unshift('CRITICAL: Audit ledger integrity check FAILED — verify record authenticity');
  }

  for (const item of note.entry) {
    if (item.resource === 'MedicationAdministration') {
      const doseVal = item.dosage.value;
      const doseStr =
        doseVal !== null && doseVal !== undefined
          ? `${doseVal} ${item.dosage.unit || ''}`.trim()
          : 'Not specified';
      const status = item.status || 'UNKNOWN';
      const rawDrug = String(item.drug || '');
      const displayDrug =
        rawDrug && rawDrug[0] === rawDrug[0].toLowerCase()
          ? rawDrug[0].toUpperCase() + rawDrug.slice(1)
          : rawDrug;
      const spokenBrand = item.spokenPhrase || item.brandName;
      const drugLines = [
        displayDrug,
        spokenBrand ? `Spoken brand: "${spokenBrand}"` : null,
        item.reason ? `For: ${item.reason}` : null,
      ].filter(Boolean);
      const drugCell = drugLines.join('\n');
      medRows.push([
        drugCell,
        `${doseStr} / ${(item.dosage.route || 'UNSPECIFIED').toUpperCase()}`,
        status,
        item.effectiveTime || 'Unspecified',
      ]);
      if (['NOT_ADMINISTERED', 'WITHHELD', 'PLANNED', 'UNCERTAIN'].includes(status)) {
        alerts.push(
          `${status.toLowerCase().replace(/_/g, ' ').replace(/\b\w/g, c => c.toUpperCase())}: ${item.drug}`,
        );
      }
    } else {
      const detailParts = [
        item.details || null,
        item.confirmationTime ? `Confirmed: ${item.confirmationTime}` : null,
      ].filter(Boolean);
      procRows.push([
        item.name,
        item.status || 'NEEDS_REVIEW',
        item.performedTime || 'Unspecified',
        detailParts.length > 0 ? detailParts.join(' | ') : 'Pending',
      ]);
    }
  }

  const vitalRows: string[][] = [];
  const abnormalVitals: string[] = [];
  const lastVitalNumeric = new Map<string, number>();
  const parsePrimaryNumber = (rawVal: string): number | null => {
    const m = String(rawVal || '').match(/^\s*(-?\d+(?:\.\d+)?)/);
    return m ? Number(m[1]) : null;
  };
  for (const v of note.vitals || []) {
    const key = v.label.toLowerCase();
    const curNum = parsePrimaryNumber(v.value);
    let trend = '';
    if (curNum !== null && lastVitalNumeric.has(key)) {
      const prevNum = lastVitalNumeric.get(key)!;
      trend = curNum > prevNum ? ' ↑' : curNum < prevNum ? ' ↓' : ' →';
    }
    if (curNum !== null) {
      lastVitalNumeric.set(key, curNum);
    }
    const measurement = `${v.value} ${v.unit || ''}`.trim() + trend;
    vitalRows.push([
      v.label,
      v.time ? `${measurement} (${v.time})` : measurement,
      v.severity || (v.abnormal ? 'ABNORMAL' : 'NORMAL'),
    ]);
    if (v.abnormal) {
      abnormalVitals.push(`${v.label}: ${v.value} ${v.unit || ''}`.trim());
    }
  }
  if (abnormalVitals.length > 0) {
    alerts.push(`Abnormal vitals: ${abnormalVitals.join(', ')}`);
  }
  for (const conflict of note.allergyMedicationConflicts || []) {
    alerts.unshift(
      `ALLERGY CONFLICT: ${conflict.medication} vs ${conflict.allergen} allergy (${conflict.severity})`,
    );
  }

  const obsRows: string[][] = (note.observations || []).map(obs => [
    obs.observation,
    obs.status,
    obs.time || 'Unspecified',
    obs.sourceText || '',
  ]);

  const warningAlerts = (note.warnings || []).map(w => WARNING_LABELS[w] || w);
  const allAlerts = Array.from(new Set([...alerts, ...warningAlerts]));
  const hasSeal = Boolean(note.auditHash?.trim()) && note.auditHash !== 'UNSEALED-OFFLINE';

  let statusTag = 'LOCAL SEAL';
  let statusSeverity: 'NORMAL' | 'WARNING' | 'CRITICAL' = 'NORMAL';
  let ledgerStatusText = 'LOCALLY SEALED (On-Device SHA-256 Chain)';
  if (verificationValid === false) {
    statusSeverity = 'CRITICAL';
    statusTag = 'TAMPER DETECTED';
    ledgerStatusText = 'TAMPER DETECTED (Chain Mismatch)';
  } else if (criticalAlerts.length > 0 || (note.allergyMedicationConflicts?.length ?? 0) > 0) {
    statusSeverity = 'CRITICAL';
    statusTag = hasSeal ? 'LOCAL SEAL / ALERT' : 'PROVISIONAL / ALERT';
    ledgerStatusText =
      hasSeal && verificationValid !== null
        ? 'LOCALLY SEALED (On-Device SHA-256 Chain)'
        : hasSeal
        ? 'UNVERIFIED (Check Audit Chain)'
        : 'PROVISIONAL (Unsealed Offline Draft)';
  } else if (!hasSeal) {
    statusSeverity = 'WARNING';
    statusTag = 'PROVISIONAL (UNSEALED)';
    ledgerStatusText = 'PROVISIONAL (Unsealed Offline Draft)';
  } else if (verificationValid === null) {
    statusSeverity = 'WARNING';
    statusTag = 'UNVERIFIED';
    ledgerStatusText = 'UNVERIFIED (Audit Check Unavailable)';
  } else if (allAlerts.length > 0) {
    statusSeverity = 'WARNING';
    statusTag = 'NEEDS REVIEW';
  }

  const tables: Array<Record<string, unknown>> = [];
  if (vitalRows.length > 0) {
    tables.push({
      title: 'Vital Signs',
      columnHeaders: ['Vital', 'Measurement', 'Status'],
      columnWeights: [1.2, 1.5, 1.1],
      rows: vitalRows,
    });
  }
  if (medRows.length > 0) {
    tables.push({
      title: 'Medications',
      columnHeaders: ['Medication', 'Dose / Route', 'Status', 'Time'],
      columnWeights: [1.5, 1.3, 1.2, 1.0],
      rows: medRows,
    });
  }
  if (procRows.length > 0) {
    tables.push({
      title: 'Procedures',
      columnHeaders: ['Procedure', 'Status', 'Time', 'Details / Confirmed'],
      columnWeights: [1.4, 1.1, 1.0, 1.5],
      rows: procRows,
    });
  }
  if (obsRows.length > 0) {
    tables.push({
      title: 'Clinical Observations',
      columnHeaders: ['Finding', 'Status', 'Time', 'Notes'],
      columnWeights: [1.3, 1.0, 0.9, 1.8],
      rows: obsRows,
    });
  }
  if (tables.length === 0) {
    tables.push({
      title: 'Structured Clinical Events',
      columnHeaders: ['Item', 'Status', 'Details'],
      columnWeights: [1.2, 1.0, 1.8],
      rows: [['No structured events detected', statusTag, 'See source dictation below']],
    });
  }

  const metadataPairs: Array<{ key: string; value: string }> = [
    { key: 'Encounter ID', value: note.encounterId || 'LOCAL-RECORD' },
    { key: 'FHIR Bundle ID', value: `bundle-${note.encounterId || 'LOCAL-RECORD'}` },
    { key: 'Unit / Call Sign', value: note.unit || 'Medic 1' },
    { key: 'Clinician', value: note.clinician || 'Field Paramedic' },
    { key: 'Review Status', value: note.reviewStatus || 'PENDING' },
  ];
  const patient = note.patient;
  if (patient?.name) {
    metadataPairs.push({ key: 'Patient', value: patient.name });
  }
  if (patient?.patient_id) {
    metadataPairs.push({ key: 'Patient ID / MRN', value: patient.patient_id });
  }
  const ageSexParts: string[] = [];
  if (patient?.age !== null && patient?.age !== undefined) {
    ageSexParts.push(`${patient.age} ${patient.age_unit || 'years'}`);
  }
  if (patient?.sex) {
    ageSexParts.push(patient.sex.charAt(0).toUpperCase() + patient.sex.slice(1));
  }
  if (ageSexParts.length > 0) {
    metadataPairs.push({ key: 'Age / Sex', value: ageSexParts.join(' / ') });
  }
  if (patient?.weight) {
    metadataPairs.push({ key: 'Weight', value: `${patient.weight.value} ${patient.weight.unit}` });
  }
  if (patient?.allergy_status) {
    metadataPairs.push({ key: 'Allergy Status', value: patient.allergy_status });
  }
  if (patient?.dob) {
    metadataPairs.push({ key: 'DOB', value: patient.dob });
  }
  if (patient?.pregnancy_status) {
    metadataPairs.push({
      key: 'Pregnancy Status',
      value: patient.pregnancy_status === 'pregnant' ? 'Pregnant' : 'Not pregnant',
    });
  }
  if (patient?.language) {
    metadataPairs.push({ key: 'Language', value: patient.language });
  }
  if (note.incident?.incident_id) {
    metadataPairs.push({ key: 'Incident / CAD ID', value: note.incident.incident_id });
  }
  if (note.incident?.location) {
    metadataPairs.push({ key: 'Scene Location', value: note.incident.location });
  }
  if (note.incident?.eta) {
    metadataPairs.push({ key: 'ETA', value: note.incident.eta });
  }
  if (note.incident?.transport_priority) {
    metadataPairs.push({ key: 'Priority', value: note.incident.transport_priority });
  }
  if (note.chiefComplaint) {
    metadataPairs.push({ key: 'Chief Complaint', value: note.chiefComplaint });
  }
  if (note.disposition) {
    metadataPairs.push({ key: 'Disposition', value: note.disposition });
  }
  if (note.recordMetadata?.record_start_time) {
    metadataPairs.push({ key: 'Record Started', value: note.recordMetadata.record_start_time });
  }
  metadataPairs.push(
    { key: 'Summary', value: summarizeEntries(note) },
    { key: 'Medications', value: String(medRows.length) },
    { key: 'Procedures', value: String(procRows.length) },
  );

  const transcriptText = (note.transcript || transcriptFallback || '').trim() || 'Not captured';
  const textSections: Array<Record<string, unknown>> = [];
  if (note.historicalContext && note.historicalContext.length > 0) {
    textSections.push({
      heading: 'Prior Conditions & Historical Medications',
      body: note.historicalContext.map(h => `- ${h}`).join('\n'),
      monospace: false,
    });
  }
  textSections.push({
    heading: 'Raw Source Dictation (Appendix)',
    body: transcriptText,
    monospace: false,
  });
  if (note.handoverSummary) {
    const s = note.handoverSummary.SAMPLE;
    const m = note.handoverSummary.MIST;
    const handoverLines = [
      `SAMPLE`,
      `  S (Symptoms): ${s.symptoms.join(', ') || 'None noted'}`,
      `  A (Allergies): ${s.allergies.join(', ') || note.patient?.allergy_status || 'Unknown'}`,
      `  M (Meds): ${s.medications.join(', ') || 'None'}`,
      `  P (PMH): ${s.past_history.join(', ') || 'None'}`,
      `  L (Last intake): ${s.last_oral_intake || 'Not stated'}`,
      `  E (Events): ${s.events_leading_up || 'Not stated'}`,
      `MIST`,
      `  M (Mechanism): ${m.mechanism || 'Not stated'}`,
      `  I (Injuries/Illness): ${m.injuries_or_illness.join(', ') || 'None noted'}`,
      `  S (Signs/Vitals): ${m.signs_vitals.join(', ') || 'None recorded'}`,
      `  T (Treatments): ${m.treatments.join(', ') || 'None'}`,
    ];
    textSections.push({
      heading: 'EMS Handover Summary (SAMPLE / MIST)',
      body: handoverLines.join('\n'),
      monospace: false,
    });
  }
  if (note.warnings && note.warnings.length > 0) {
    textSections.push({
      heading: 'Extraction Review Flags',
      body: note.warnings.map(w => `- ${WARNING_LABELS[w] || w} (${w})`).join('\n'),
      monospace: false,
    });
  }

  return {
    documentTitle: 'Cortex Nova · Emergency Handover',
    documentId: note.encounterId || 'LOCAL-RECORD',
    subtitle: 'Standalone on-device clinical handover record',
    generatedAt: note.timestamp || new Date().toISOString(),
    statusTag,
    statusSeverity,
    alerts: allAlerts,
    metadataPairs,
    tables,
    textSections,
    sealSection: {
      title: 'Cortex Nova · Cryptographic Audit Seal',
      entries: [
        { key: 'Block Hash (SHA-256)', value: note.auditHash || 'UNSEALED-OFFLINE' },
        { key: 'Payload Hash (SHA-256)', value: note.payloadHash || 'N/A' },
        { key: 'Previous Hash', value: note.previousHash || 'N/A' },
        { key: 'Ledger Status', value: ledgerStatusText },
      ],
    },
  };
}
