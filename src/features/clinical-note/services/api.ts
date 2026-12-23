import { amendLocalRecord, sealLocalRecord, verifyLocalLedger } from '../../../core/ledger/localLedger';
import { extractOfflineNoteData } from '../nlp/offlineExtraction';
import { loadHistory, loadProfile } from '../../../core/storage/storage';
import type {
  ClinicalNote,
  HandoverSummary,
  HistoryItem,
  LedgerVerifyResult,
  NoteEntry,
  ObservationEntry,
  PatientInfo,
  ReviewStatus,
  VitalEntry,
} from '../../../core/types/types';

export type {
  ClinicalNote,
  HistoryItem,
  LedgerVerifyResult,
  NoteEntry,
  ObservationEntry,
} from '../../../core/types/types';

export function generatePatientId(): string {
  const stamp = Date.now().toString(36).toUpperCase();
  const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
  return `PT-${stamp}-${rand}`;
}

function buildLocalNote(
  transcript: string,
  unit: string,
  clinician: string,
  encounterId?: string,
): ClinicalNote {
  const data = extractOfflineNoteData(transcript);
  const titleParts = data.entry.map(e => {
    if (e.resource === 'MedicationAdministration') {
      const doseText =
        e.dose ||
        (e.dosage.value !== null && e.dosage.value !== undefined
          ? `${e.dosage.value} ${e.dosage.unit}`.trim()
          : '');
      const routeText =
        e.dosage.route && e.dosage.route !== 'UNSPECIFIED' ? e.dosage.route : '';
      return [e.drug, doseText, routeText].filter(Boolean).join(' ');
    }
    return e.name;
  });
  return {
    resourceType: 'Bundle',
    encounterId:
      encounterId ||
      `LOC-${Date.now()}-${Math.random().toString(16).slice(2, 6).toUpperCase()}`,
    timestamp: new Date().toISOString(),
    unit,
    clinician,
    title: titleParts.length > 0 ? titleParts.join(' + ') : 'On-device clinical handover note',
    transcript,
    reviewStatus: 'PENDING',
    patient: {
      ...(data.patient ?? {}),
      patient_id:
        data.patient?.patient_id?.trim() || generatePatientId(),
    },
    incident: data.incident,
    chiefComplaint: data.chiefComplaint,
    disposition: data.disposition,
    recordMetadata: data.recordMetadata,
    sealScope: 'local',
    auditHash: 'UNSEALED-OFFLINE',
    entry: data.entry,
    observations: data.observations,
    vitals: data.vitals,
    alerts: data.alerts,
    allergiesStructured: data.allergiesStructured,
    allergyMedicationConflicts: data.allergyMedicationConflicts,
    historicalContext: data.historicalContext,
    homeMedications: data.homeMedications,
    handoverSummary: data.handoverSummary,
    warnings: data.warnings,
  };
}

/**
 * Pure on-device clinical extraction and SHA-256 hash-chain sealing.
 * Zero network calls, zero external servers.
 */
export async function extractNote(
  transcript: string,
  encounterId?: string,
): Promise<ClinicalNote> {
  const profile = await loadProfile();
  const localNote = buildLocalNote(
    transcript,
    profile.unitCallSign,
    profile.clinicianName,
    encounterId,
  );
  const { sealedNote } = await sealLocalRecord(localNote);
  return sealedNote;
}

/**
 * Append-only on-device clinical note amendment / sign-off.
 */
export async function amendNote(
  encounterId: string,
  update: {
    reviewStatus: ReviewStatus;
    amendmentNote?: string;
    transcript?: string;
    title?: string;
    entry?: NoteEntry[];
    observations?: ObservationEntry[];
    vitals?: VitalEntry[];
    alerts?: string[];
    historicalContext?: string[];
    handoverSummary?: HandoverSummary | null;
    patient?: PatientInfo | null;
    chiefComplaint?: string | null;
    disposition?: string | null;
    warnings?: string[];
  },
  baseNote: ClinicalNote,
): Promise<ClinicalNote> {
  const profile = await loadProfile();
  return amendLocalRecord(encounterId, {
    ...baseNote,
    unit: profile.unitCallSign,
    clinician: profile.clinicianName,
    reviewStatus: update.reviewStatus,
    amendmentNote: update.amendmentNote ?? null,
    transcript: update.transcript ?? baseNote.transcript,
    title: update.title ?? baseNote.title,
    entry: update.entry ?? baseNote.entry,
    observations: update.observations ?? baseNote.observations,
    vitals: update.vitals ?? baseNote.vitals,
    alerts: update.alerts ?? baseNote.alerts,
    historicalContext: update.historicalContext ?? baseNote.historicalContext,
    handoverSummary:
      update.handoverSummary !== undefined
        ? update.handoverSummary
        : baseNote.handoverSummary,
    patient: update.patient ?? baseNote.patient,
    chiefComplaint: update.chiefComplaint ?? baseNote.chiefComplaint,
    disposition: update.disposition ?? baseNote.disposition,
    warnings: update.warnings ?? baseNote.warnings,
  });
}

export async function verifyLocalChain(): Promise<LedgerVerifyResult> {
  return verifyLocalLedger();
}

export async function getHistory(): Promise<{
  items: HistoryItem[];
  verification: LedgerVerifyResult | null;
  totalCount: number;
}> {
  const [localItems, localVerify] = await Promise.all([
    loadHistory(),
    verifyLocalLedger(),
  ]);
  const invalidIds = new Set<string>();
  if (!localVerify.valid) {
    for (const item of localItems) {
      if (item.status === 'local') {
        invalidIds.add(item.id);
      }
    }
  }
  return {
    items: localItems.map(item =>
      invalidIds.has(item.id)
        ? { ...item, status: 'unverified' as const }
        : item,
    ),
    verification: localVerify.block_count > 0 ? localVerify : null,
    totalCount: localItems.length,
  };
}
