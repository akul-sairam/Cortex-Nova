import AsyncStorage from '@react-native-async-storage/async-storage';
import { clearLocalLedger } from './localLedger';
import { PdfExport } from './native/PdfExport';
import type { ClinicalNote, ClinicianProfile, HistoryItem } from './types';

const INDEX_KEY = 'notes-index-v3';
const LEGACY_HISTORY_KEY = 'notes-history-v2';
const NOTE_PREFIX = 'note-payload-v3:';
const BASE_URL_KEY = 'edge-server-url-v1';
const PROFILE_KEY = 'clinician-profile-v1';
const API_KEY_STORAGE_KEY = 'edge-api-key-v1';
const MEDASR_TERMS_KEY = 'medasr-terms-accepted-v1';
const STANDALONE_MODE_KEY = 'standalone-mode-v1';
const MAX_HISTORY_ITEMS = 1000;

export const DEFAULT_BASE_URL = 'http://10.0.2.2:8000';

export const DEFAULT_PROFILE: ClinicianProfile = {
  clinicianName: 'Field Paramedic',
  unitCallSign: 'Medic 1',
};

function compactNotePayload(note: ClinicalNote): ClinicalNote {
  // Drop redundant pdfDocument blob because buildPdfJsonFromNote() reconstructs it offline on demand.
  const compact: ClinicalNote = { ...note };
  delete compact.pdfDocument;
  return compact;
}

function toIndexEntry(item: HistoryItem): HistoryItem {
  return {
    id: item.id,
    title: item.title,
    time: item.time,
    status: item.status,
    transcript: item.transcript,
    audioPath: item.audioPath,
    audioSha256: item.audioSha256,
    hasNote: Boolean(item.note || item.hasNote),
  };
}

async function readIndexOrMigrate(): Promise<HistoryItem[]> {
  const rawIndex = await AsyncStorage.getItem(INDEX_KEY);
  if (rawIndex) {
    return JSON.parse(rawIndex) as HistoryItem[];
  }

  const rawLegacy = await AsyncStorage.getItem(LEGACY_HISTORY_KEY);
  if (!rawLegacy) {
    return [];
  }
  const legacyItems = JSON.parse(rawLegacy) as HistoryItem[];
  const indexEntries: HistoryItem[] = [];
  for (const item of legacyItems) {
    indexEntries.push(toIndexEntry(item));
    if (item.note) {
      await AsyncStorage.setItem(
        `${NOTE_PREFIX}${item.id}`,
        JSON.stringify(compactNotePayload(item.note)),
      );
    }
  }
  await AsyncStorage.setItem(INDEX_KEY, JSON.stringify(indexEntries));
  // Remove legacy duplicate PHI after successful migration.
  await AsyncStorage.removeItem(LEGACY_HISTORY_KEY);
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
    const raw = await AsyncStorage.getItem(`${NOTE_PREFIX}${id}`);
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

  // Never evict pending unsynced drafts; only trim oldest synced records past soft limit.
  const kept: HistoryItem[] = [];
  const dropped: HistoryItem[] = [];
  for (const entry of updated) {
    if (kept.length < MAX_HISTORY_ITEMS || entry.status === 'pending') {
      kept.push(entry);
    } else {
      dropped.push(entry);
    }
  }

  await AsyncStorage.setItem(INDEX_KEY, JSON.stringify(kept));
  if (item.note) {
    await AsyncStorage.setItem(
      `${NOTE_PREFIX}${item.id}`,
      JSON.stringify(compactNotePayload(item.note)),
    );
  }
  for (const stale of dropped) {
    await AsyncStorage.removeItem(`${NOTE_PREFIX}${stale.id}`);
  }
}

export async function cacheRemoteHistory(remoteItems: HistoryItem[]): Promise<void> {
  if (remoteItems.length === 0) {
    return;
  }
  try {
    const localList = await loadHistory();
    const byId = new Map<string, HistoryItem>();
    for (const item of remoteItems) {
      byId.set(item.id, toIndexEntry(item));
    }
    for (const item of localList) {
      if (!byId.has(item.id) || item.status === 'pending') {
        byId.set(item.id, toIndexEntry(item));
      }
    }
    const merged = Array.from(byId.values()).sort((a, b) =>
      String(b.time || '').localeCompare(String(a.time || '')),
    );
    await AsyncStorage.setItem(INDEX_KEY, JSON.stringify(merged));
    for (const item of remoteItems) {
      if (item.note) {
        await AsyncStorage.setItem(
          `${NOTE_PREFIX}${item.id}`,
          JSON.stringify(compactNotePayload(item.note)),
        );
      }
    }
  } catch {
    // Non-fatal cache failure; online view still renders fetched records.
  }
}

export async function replaceLocalDraftWithSynced(
  draftId: string,
  syncedItem: HistoryItem,
): Promise<void> {
  const list = await loadHistory();
  const filtered = list.filter(item => item.id !== draftId && item.id !== syncedItem.id);
  const kept = [toIndexEntry(syncedItem), ...filtered];
  await AsyncStorage.setItem(INDEX_KEY, JSON.stringify(kept));
  await AsyncStorage.removeItem(`${NOTE_PREFIX}${draftId}`);
  if (syncedItem.note) {
    await AsyncStorage.setItem(
      `${NOTE_PREFIX}${syncedItem.id}`,
      JSON.stringify(compactNotePayload(syncedItem.note)),
    );
  }
}

export async function deleteHistoryItem(id: string): Promise<void> {
  const list = await loadHistory();
  const target = list.find(item => item.id === id);
  const next = list.filter(item => item.id !== id);
  await AsyncStorage.setItem(INDEX_KEY, JSON.stringify(next));
  await AsyncStorage.removeItem(`${NOTE_PREFIX}${id}`);
  if (target?.audioPath) {
    await PdfExport.deleteLocalFile(target.audioPath).catch(() => {});
  }
}

export async function clearAllLocalRecords(): Promise<void> {
  const list = await loadHistory();
  for (const item of list) {
    await AsyncStorage.removeItem(`${NOTE_PREFIX}${item.id}`);
    if (item.audioPath) {
      await PdfExport.deleteLocalFile(item.audioPath).catch(() => {});
    }
  }
  await AsyncStorage.removeItem(INDEX_KEY);
  await AsyncStorage.removeItem(LEGACY_HISTORY_KEY);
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
      exportedAt: new Date().toISOString(),
      count: records.length,
      records,
    },
    null,
    2,
  );
}

export async function loadBaseUrl(): Promise<string> {
  try {
    const raw = await AsyncStorage.getItem(BASE_URL_KEY);
    const cleaned = raw?.trim().replace(/\/+$/, '');
    return cleaned || DEFAULT_BASE_URL;
  } catch {
    return DEFAULT_BASE_URL;
  }
}

export async function saveBaseUrl(url: string): Promise<string> {
  const cleaned = url.trim().replace(/\/+$/, '') || DEFAULT_BASE_URL;
  await AsyncStorage.setItem(BASE_URL_KEY, cleaned);
  return cleaned;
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

export async function loadApiKey(): Promise<string> {
  try {
    return (await AsyncStorage.getItem(API_KEY_STORAGE_KEY))?.trim() || '';
  } catch {
    return '';
  }
}

export async function saveApiKey(key: string): Promise<string> {
  const trimmed = key.trim();
  if (!trimmed) {
    await AsyncStorage.removeItem(API_KEY_STORAGE_KEY);
    return '';
  }
  await AsyncStorage.setItem(API_KEY_STORAGE_KEY, trimmed);
  return trimmed;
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

export async function loadStandaloneMode(): Promise<boolean> {
  try {
    const raw = await AsyncStorage.getItem(STANDALONE_MODE_KEY);
    // Default to 100% standalone on-device mode (no laptop server required in the field).
    if (raw === null) {
      return true;
    }
    return raw === 'true';
  } catch {
    return true;
  }
}

export async function saveStandaloneMode(enabled: boolean): Promise<void> {
  await AsyncStorage.setItem(STANDALONE_MODE_KEY, enabled ? 'true' : 'false');
}
