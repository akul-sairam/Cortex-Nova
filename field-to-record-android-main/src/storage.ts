import AsyncStorage from '@react-native-async-storage/async-storage';
import { clearLocalLedger } from './localLedger';
import { PdfExport } from './native/PdfExport';
import type { AsrEngineMode, AudioSourceMode, ClinicalNote, ClinicianProfile, HistoryItem } from './types';
import { secureGetItem, secureRemoveItem, secureSetItem } from './utils/secureStorage';

const INDEX_KEY = 'notes-index-v3';
const LEGACY_HISTORY_KEY = 'notes-history-v2';
const NOTE_PREFIX = 'note-payload-v3:';
const PROFILE_KEY = 'clinician-profile-v1';
const MEDASR_TERMS_KEY = 'medasr-terms-accepted-v1';
const HISTORY_LOCK_KEY = 'history-device-lock-v1';
const CUSTOM_TERMS_KEY = 'custom-medical-terms-v1';
const AUDIO_SOURCE_KEY = 'mic-audio-source-v1';
const ASR_ENGINE_KEY = 'asr-engine-mode-v1';
const MAX_HISTORY_ITEMS = 1000;

export const DEFAULT_PROFILE: ClinicianProfile = {
  clinicianName: 'Field Paramedic',
  unitCallSign: 'Medic 1',
};

function compactNotePayload(note: ClinicalNote): ClinicalNote {
  // Drop redundant pdfDocument blob because buildPdfJsonFromNote() reconstructs it on demand.
  const compact: ClinicalNote = { ...note };
  delete compact.pdfDocument;
  return compact;
}

function normalizeStatus(status: unknown): HistoryItem['status'] {
  if (status === 'pending' || status === 'unverified' || status === 'local') {
    return status;
  }
  // Legacy records written with 'verified' are honestly represented as on-device 'local'.
  if (status === 'verified') {
    return 'local';
  }
  return 'pending';
}

function toIndexEntry(item: HistoryItem): HistoryItem {
  return {
    id: item.id,
    title: item.title,
    time: item.time,
    status: normalizeStatus(item.status),
    transcript: item.transcript,
    audioPath: item.audioPath,
    audioSha256: item.audioSha256,
    hasNote: Boolean(item.note || item.hasNote),
  };
}

async function readIndexOrMigrate(): Promise<HistoryItem[]> {
  const rawIndex = await secureGetItem(INDEX_KEY);
  if (rawIndex) {
    const parsed = JSON.parse(rawIndex) as HistoryItem[];
    return Array.isArray(parsed) ? parsed.map(toIndexEntry) : [];
  }

  const rawLegacy = await secureGetItem(LEGACY_HISTORY_KEY);
  if (!rawLegacy) {
    return [];
  }
  const legacyItems = JSON.parse(rawLegacy) as HistoryItem[];
  const indexEntries: HistoryItem[] = [];
  for (const item of legacyItems) {
    indexEntries.push(toIndexEntry(item));
    if (item.note) {
      await secureSetItem(
        `${NOTE_PREFIX}${item.id}`,
        JSON.stringify(compactNotePayload(item.note)),
      );
    }
  }
  await secureSetItem(INDEX_KEY, JSON.stringify(indexEntries));
  // Remove legacy duplicate PHI after successful migration.
  await secureRemoveItem(LEGACY_HISTORY_KEY);
  return indexEntries;
}

export async function loadHistory(): Promise<HistoryItem[]> {
  try {
    return await readIndexOrMigrate();
  } catch {
    return [];
  }
}

export async function loadHistoryNote(id: string): Promise<ClinicalNote | null> {
  try {
    const raw = await secureGetItem(`${NOTE_PREFIX}${id}`);
    return raw ? (JSON.parse(raw) as ClinicalNote) : null;
  } catch {
    return null;
  }
}

export async function countPendingDrafts(): Promise<number> {
  const items = await loadHistory();
  let count = 0;
  for (const item of items) {
    if (item.status === 'pending') {
      count += 1;
    }
  }
  return count;
}

export async function saveHistoryItem(item: HistoryItem): Promise<void> {
  const list = await loadHistory();
  const filtered = list.filter(existing => existing.id !== item.id);
  const updated = [toIndexEntry(item), ...filtered];

  // Never evict pending unsynced drafts; only trim oldest sealed records past soft limit.
  const kept: HistoryItem[] = [];
  const dropped: HistoryItem[] = [];
  for (const entry of updated) {
    if (kept.length < MAX_HISTORY_ITEMS || entry.status === 'pending') {
      kept.push(entry);
    } else {
      dropped.push(entry);
    }
  }

  await secureSetItem(INDEX_KEY, JSON.stringify(kept));
  if (item.note) {
    await secureSetItem(
      `${NOTE_PREFIX}${item.id}`,
      JSON.stringify(compactNotePayload(item.note)),
    );
  }
  for (const stale of dropped) {
    await secureRemoveItem(`${NOTE_PREFIX}${stale.id}`);
  }
}

export async function replaceLocalDraft(
  draftId: string,
  sealedItem: HistoryItem,
): Promise<void> {
  const list = await loadHistory();
  const filtered = list.filter(item => item.id !== draftId && item.id !== sealedItem.id);
  const kept = [toIndexEntry(sealedItem), ...filtered];
  await secureSetItem(INDEX_KEY, JSON.stringify(kept));
  if (draftId !== sealedItem.id) {
    await secureRemoveItem(`${NOTE_PREFIX}${draftId}`);
  }
  if (sealedItem.note) {
    await secureSetItem(
      `${NOTE_PREFIX}${sealedItem.id}`,
      JSON.stringify(compactNotePayload(sealedItem.note)),
    );
  }
}

export async function deleteHistoryItem(id: string): Promise<void> {
  const list = await loadHistory();
  const target = list.find(item => item.id === id);
  const next = list.filter(item => item.id !== id);
  await secureSetItem(INDEX_KEY, JSON.stringify(next));
  await secureRemoveItem(`${NOTE_PREFIX}${id}`);
  if (target?.audioPath) {
    await PdfExport.deleteLocalFile(target.audioPath).catch(() => {});
  }
}

export async function clearAllLocalRecords(): Promise<void> {
  const list = await loadHistory();
  for (const item of list) {
    await secureRemoveItem(`${NOTE_PREFIX}${item.id}`);
    if (item.audioPath) {
      await PdfExport.deleteLocalFile(item.audioPath).catch(() => {});
    }
  }
  await secureRemoveItem(INDEX_KEY);
  await secureRemoveItem(LEGACY_HISTORY_KEY);
  await clearLocalLedger();
}

export async function exportLocalBackupJson(): Promise<string> {
  const list = await loadHistory();
  const records = [];
  for (const item of list) {
    const note = await loadHistoryNote(item.id);
    records.push({ ...item, note: note ?? undefined });
  }
  return JSON.stringify(
    {
      app: 'Cortex Nova',
      exportedAt: new Date().toISOString(),
      count: records.length,
      records,
    },
    null,
    2,
  );
}

export async function loadProfile(): Promise<ClinicianProfile> {
  try {
    const raw = await AsyncStorage.getItem(PROFILE_KEY);
    if (!raw) {
      return DEFAULT_PROFILE;
    }
    const parsed = JSON.parse(raw);
    return {
      clinicianName: (parsed?.clinicianName || '').trim() || DEFAULT_PROFILE.clinicianName,
      unitCallSign: (parsed?.unitCallSign || '').trim() || DEFAULT_PROFILE.unitCallSign,
    };
  } catch {
    return DEFAULT_PROFILE;
  }
}

export async function saveProfile(profile: ClinicianProfile): Promise<ClinicianProfile> {
  const normalized: ClinicianProfile = {
    clinicianName: profile.clinicianName.trim() || DEFAULT_PROFILE.clinicianName,
    unitCallSign: profile.unitCallSign.trim() || DEFAULT_PROFILE.unitCallSign,
  };
  await AsyncStorage.setItem(PROFILE_KEY, JSON.stringify(normalized));
  return normalized;
}

export async function loadMedAsrTermsAccepted(): Promise<boolean> {
  try {
    return (await AsyncStorage.getItem(MEDASR_TERMS_KEY)) === 'true';
  } catch {
    return false;
  }
}

export async function saveMedAsrTermsAccepted(accepted: boolean): Promise<void> {
  if (accepted) {
    await AsyncStorage.setItem(MEDASR_TERMS_KEY, 'true');
  } else {
    await AsyncStorage.removeItem(MEDASR_TERMS_KEY);
  }
}

export async function loadHistoryLockEnabled(): Promise<boolean> {
  try {
    return (await AsyncStorage.getItem(HISTORY_LOCK_KEY)) === 'true';
  } catch {
    return false;
  }
}

export async function saveHistoryLockEnabled(enabled: boolean): Promise<void> {
  if (enabled) {
    await AsyncStorage.setItem(HISTORY_LOCK_KEY, 'true');
  } else {
    await AsyncStorage.removeItem(HISTORY_LOCK_KEY);
  }
}

export async function loadCustomTerms(): Promise<string[]> {
  try {
    const raw = await AsyncStorage.getItem(CUSTOM_TERMS_KEY);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return Array.from(
      new Set(
        parsed
          .map(item => (typeof item === 'string' ? item.trim() : ''))
          .filter(Boolean),
      ),
    );
  } catch {
    return [];
  }
}

export async function saveCustomTerms(terms: string[]): Promise<string[]> {
  const normalized = Array.from(
    new Set(terms.map(t => t.trim()).filter(t => t.length >= 2)),
  );
  await AsyncStorage.setItem(CUSTOM_TERMS_KEY, JSON.stringify(normalized));
  return normalized;
}

export async function loadAudioSourceMode(): Promise<AudioSourceMode> {
  try {
    const raw = await AsyncStorage.getItem(AUDIO_SOURCE_KEY);
    if (raw === 'MIC' || raw === 'UNPROCESSED' || raw === 'VOICE_RECOGNITION') {
      return raw;
    }
    return 'VOICE_RECOGNITION';
  } catch {
    return 'VOICE_RECOGNITION';
  }
}

export async function saveAudioSourceMode(mode: AudioSourceMode): Promise<void> {
  await AsyncStorage.setItem(AUDIO_SOURCE_KEY, mode);
}

export async function loadAsrEngineMode(): Promise<AsrEngineMode> {
  try {
    const raw = await AsyncStorage.getItem(ASR_ENGINE_KEY);
    if (raw === 'WHISPER' || raw === 'MEDASR' || raw === 'AUTO') {
      return raw;
    }
    return 'AUTO';
  } catch {
    return 'AUTO';
  }
}

export async function saveAsrEngineMode(mode: AsrEngineMode): Promise<void> {
  await AsyncStorage.setItem(ASR_ENGINE_KEY, mode);
}
