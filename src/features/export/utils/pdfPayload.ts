import type { ClinicalNote, PdfDocumentJson } from '../../../core/types/types';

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

export type HospitalHeaderMeta = {
  hospital_name?: string;
  hospital_code?: string | null;
  address?: string | null;
  contact_number?: string | null;
};

export type PdfBuildOptions = {
  includeTranscript?: boolean;
  hospital?: HospitalHeaderMeta;
};

/**
 * Builds the exact JSON contract consumed by the PDF generator (both the standalone
 * Python ReportLab generator and the ported native Kotlin :pdfexport module).
 *
 * Returns a non-mutated copy of the ClinicalNote fields plus `recordMeta`
 * (`verification_status`, `record_status`, `received_at`, `schema_version`) and optional
 * `hospital` metadata. Never reuses stale cached `note.pdfDocument`.
 */
export function buildPdfJsonFromNote(
  note: ClinicalNote,
  transcriptFallback?: string,
  verificationValid?: boolean | null,
  options?: PdfBuildOptions,
): PdfDocumentJson {
  const hasSeal =
    Boolean(note.auditHash?.trim()) && note.auditHash !== 'UNSEALED-OFFLINE';

  let verificationStatus: 'VERIFIED' | 'UNVERIFIED' | 'MISMATCH' = 'UNVERIFIED';
  if (verificationValid === false) {
    verificationStatus = 'MISMATCH';
  } else if (verificationValid === true && hasSeal) {
    verificationStatus = 'VERIFIED';
  }

  const includeTranscript = options?.includeTranscript ?? true;
  const resolvedTranscript = includeTranscript
    ? (note.transcript || transcriptFallback || '').trim() || undefined
    : undefined;

  const payload: Record<string, unknown> = {
    ...note,
    resourceType: note.resourceType || 'Bundle',
    encounterId: note.encounterId || 'UNKNOWN',
    auditHash: hasSeal ? note.auditHash : 'UNSEALED-OFFLINE',
    payloadHash: note.payloadHash ?? null,
    previousHash: note.previousHash ?? null,
    unit: note.unit || 'N/A',
    clinician: note.clinician || 'N/A',
    reviewStatus: note.reviewStatus || 'PENDING',
    entry: Array.isArray(note.entry) ? note.entry : [],
    recordMeta: {
      encounter_id: note.encounterId || 'UNKNOWN',
      verification_status: verificationStatus,
      received_at: note.timestamp || new Date().toISOString(),
      record_status: note.reviewStatus || 'PENDING',
      schema_version: 'v2',
      payload_hash: note.payloadHash ?? null,
      block_hash: hasSeal ? note.auditHash : null,
      previous_hash: note.previousHash ?? null,
    },
  };
  delete payload.pdfDocument;

  if (resolvedTranscript !== undefined) {
    payload.transcript = resolvedTranscript;
  } else {
    delete payload.transcript;
  }

  if (options?.hospital) {
    payload.hospital = options.hospital;
  }

  return payload;
}
