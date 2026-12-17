import type { ClinicalNote, PdfDocumentJson } from '../types';

const WARNING_LABELS: Record<string, string> = {
  MISSING_DOSE: 'Medication dose missing or unconfirmed',
  MISSING_ROUTE: 'Medication route not specified',
  MISSING_EVENT_TIME: 'Event time not specified in dictation',
  AMBIGUOUS_EVENT_TIME: 'Multiple conflicting times detected',
  AMBIGUOUS_EVENT_REFERENCE: 'Ambiguous confirmation reference',
  ADMINISTRATION_STATUS_UNCERTAIN: 'Medication administration status uncertain',
  MISSING_OXYGEN_FLOW_RATE: 'Oxygen flow rate missing or unconfirmed',
};

export function buildPdfJsonFromNote(
  note: ClinicalNote,
  transcriptFallback?: string,
): PdfDocumentJson {
  if (note.pdfDocument && typeof note.pdfDocument === 'object') {
    return note.pdfDocument;
  }

  const medRows: string[][] = [];
  const procRows: string[][] = [];

  for (const item of note.entry) {
    if (item.resource === 'MedicationAdministration') {
      const doseVal = item.dosage.value;
      const doseStr =
        doseVal !== null && doseVal !== undefined
          ? `${doseVal} ${item.dosage.unit || ''}`.trim()
          : 'Not specified';
      medRows.push([
        item.drug,
        `${doseStr} / ${(item.dosage.route || 'UNSPECIFIED').toUpperCase()}`,
        item.status || 'ADMINISTERED',
        item.effectiveTime || 'Unspecified',
      ]);
    } else {
      procRows.push([
        item.name,
        item.status || 'PERFORMED',
        item.performedTime || 'Unspecified',
        item.details || item.confirmationTime || 'Pending',
      ]);
    }
  }

  const vitalRows: string[][] = (note.vitals || []).map(v => [
    v.label,
    `${v.value} ${v.unit || ''}`.trim(),
    v.abnormal ? 'ABNORMAL' : 'NORMAL',
  ]);

  const obsRows: string[][] = (note.observations || []).map(obs => [
    obs.observation,
    obs.status,
    obs.time || 'Unspecified',
    obs.sourceText || '',
  ]);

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
      columnWeights: [1.4, 1.4, 1.2, 1.0],
      rows: medRows,
    });
  }
  if (procRows.length > 0) {
    tables.push({
      title: 'Procedures',
      columnHeaders: ['Procedure', 'Status', 'Time', 'Confirmed / Details'],
      columnWeights: [1.5, 1.2, 1.1, 1.2],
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
      rows: [['No structured events detected', 'INFO', 'See dictation below']],
    });
  }

  const criticalAlerts = (note.alerts || []).filter(Boolean);
  const warningAlerts = (note.warnings || []).map(w => WARNING_LABELS[w] || w);
  const alerts = Array.from(new Set([...criticalAlerts, ...warningAlerts]));
  const hasSeal = Boolean(note.auditHash?.trim()) && note.auditHash !== 'UNSEALED-OFFLINE';

  let statusTag = 'VERIFIED';
  let statusSeverity: 'NORMAL' | 'WARNING' | 'CRITICAL' = 'NORMAL';
  let ledgerStatusText = 'VERIFIED (SQLite SHA-256 Chain)';
  if (criticalAlerts.length > 0) {
    statusSeverity = 'CRITICAL';
    statusTag = hasSeal ? 'CRITICAL ALERT' : 'PROVISIONAL / ALERT';
    ledgerStatusText = hasSeal ? 'VERIFIED (SQLite SHA-256 Chain)' : 'PROVISIONAL (Unsealed Offline Draft)';
  } else if (!hasSeal) {
    statusSeverity = 'WARNING';
    statusTag = 'PROVISIONAL (UNSEALED)';
    ledgerStatusText = 'PROVISIONAL (Unsealed Offline Draft)';
  } else if (alerts.length > 0) {
    statusSeverity = 'WARNING';
    statusTag = 'NEEDS REVIEW';
  }

  const transcriptText = (note.transcript || transcriptFallback || '').trim() || 'Not captured';
  const textSections: Array<Record<string, unknown>> = [
    { heading: 'Source Dictation', body: transcriptText, monospace: false },
  ];
  if (note.historicalContext && note.historicalContext.length > 0) {
    textSections.push({
      heading: 'Past History & Home Medications',
      body: note.historicalContext.map(h => `- ${h}`).join('\n'),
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
    documentTitle: 'Emergency Clinical Handover',
    documentId: note.encounterId || 'LOCAL-RECORD',
    subtitle: 'Offline voice-to-record clinical handover sheet',
    generatedAt: note.timestamp || new Date().toISOString(),
    statusTag,
    statusSeverity,
    alerts,
    metadataPairs: [
      { key: 'Encounter ID', value: note.encounterId || 'LOCAL-RECORD' },
      { key: 'Unit / Call Sign', value: note.unit || 'Medic 1' },
      { key: 'Clinician', value: note.clinician || 'Field Paramedic' },
      { key: 'Medications', value: String(medRows.length) },
      { key: 'Procedures', value: String(procRows.length) },
    ],
    tables,
    textSections,
    sealSection: {
      title: 'Cryptographic Audit Seal',
      entries: [
        { key: 'Block Hash (SHA-256)', value: note.auditHash || 'UNSEALED-OFFLINE' },
        { key: 'Payload Hash (SHA-256)', value: note.payloadHash || 'N/A' },
        { key: 'Previous Hash', value: note.previousHash || 'N/A' },
        { key: 'Ledger Status', value: ledgerStatusText },
      ],
    },
  };
}
