import type { ClinicalNote, PdfDocumentJson } from '../types';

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
        item.confirmationTime || 'Pending',
      ]);
    }
  }

  const obsRows: string[][] = (note.observations || []).map(obs => [
    obs.observation,
    obs.status,
    obs.time || 'Unspecified',
    obs.sourceText || '',
  ]);

  const tables: Array<Record<string, unknown>> = [];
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
      columnHeaders: ['Procedure', 'Status', 'Time', 'Confirmed'],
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

  const alerts = [...(note.warnings || [])];
  const transcriptText = (note.transcript || transcriptFallback || '').trim() || 'Not captured';

  return {
    documentTitle: 'Emergency Clinical Handover',
    documentId: note.encounterId || 'LOCAL-RECORD',
    subtitle: 'Offline voice-to-record clinical handover sheet',
    generatedAt: note.timestamp || new Date().toISOString(),
    statusTag: alerts.length > 0 ? 'NEEDS REVIEW' : 'VERIFIED',
    statusSeverity: alerts.length > 0 ? 'WARNING' : 'NORMAL',
    alerts,
    metadataPairs: [
      { key: 'Encounter ID', value: note.encounterId || 'LOCAL-RECORD' },
      { key: 'Unit / Call Sign', value: note.unit || 'Medic 1' },
      { key: 'Clinician', value: note.clinician || 'Field Paramedic' },
      { key: 'Medications', value: String(medRows.length) },
      { key: 'Procedures', value: String(procRows.length) },
    ],
    tables,
    textSections: [
      { heading: 'Source Dictation', body: transcriptText, monospace: false },
    ],
    sealSection: {
      title: 'Cryptographic Audit Seal',
      entries: [
        { key: 'Block Hash (SHA-256)', value: note.auditHash || 'UNSEALED-OFFLINE' },
        { key: 'Payload Hash (SHA-256)', value: note.payloadHash || 'N/A' },
        { key: 'Previous Hash', value: note.previousHash || 'N/A' },
      ],
    },
  };
}
