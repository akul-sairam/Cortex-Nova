import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ClinicalNote, ClinicianProfile, HistoryItem } from './types';

const INDEX_KEY = 'notes-index-v3';
const LEGACY_HISTORY_KEY = 'notes-history-v2';
const NOTE_PREFIX = 'note-payload-v3:';
const BASE_URL_KEY = 'edge-server-url-v1';
const PROFILE_KEY = 'clinician-profile-v1';
const MAX_HISTORY_ITEMS = 100;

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
  const legacyItems = (JSON.parse(rawLegacy) as HistoryItem[]).slice(0, MAX_HISTORY_ITEMS);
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
  try {
    const list = await loadHistory();
    const filtered = list.filter(existing => existing.id !== item.id);
    const updated = [toIndexEntry(item), ...filtered];
    const dropped = updated.slice(MAX_HISTORY_ITEMS);
    const kept = updated.slice(0, MAX_HISTORY_ITEMS);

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
  } catch {
    // Saving history locally should never crash the app.
  }
}

export async function replaceLocalDraftWithSynced(
  draftId: string,
  syncedItem: HistoryItem,
): Promise<void> {
  try {
    const list = await loadHistory();
    const filtered = list.filter(item => item.id !== draftId && item.id !== syncedItem.id);
    const kept = [toIndexEntry(syncedItem), ...filtered].slice(0, MAX_HISTORY_ITEMS);
    await AsyncStorage.setItem(INDEX_KEY, JSON.stringify(kept));
    await AsyncStorage.removeItem(`${NOTE_PREFIX}${draftId}`);
    if (syncedItem.note) {
      await AsyncStorage.setItem(
        `${NOTE_PREFIX}${syncedItem.id}`,
        JSON.stringify(compactNotePayload(syncedItem.note)),
      );
    }
  } catch {
    // Non-fatal persistence error
  }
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
  try {
    await AsyncStorage.setItem(BASE_URL_KEY, cleaned);
  } catch {
    // Non-fatal persistence error
  }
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
  try {
    await AsyncStorage.setItem(PROFILE_KEY, JSON.stringify(normalized));
  } catch {
    // Non-fatal persistence error
  }
  return normalized;
}
