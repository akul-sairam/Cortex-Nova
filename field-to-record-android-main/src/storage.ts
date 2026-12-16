import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ClinicianProfile, HistoryItem } from './types';

const HISTORY_KEY = 'notes-history-v2';
const BASE_URL_KEY = 'edge-server-url-v1';
const PROFILE_KEY = 'clinician-profile-v1';

export const DEFAULT_BASE_URL = 'http://10.0.2.2:8000';

export const DEFAULT_PROFILE: ClinicianProfile = {
  clinicianName: 'Field Paramedic',
  unitCallSign: 'Medic 1',
};

export async function loadHistory(): Promise<HistoryItem[]> {
  try {
    const raw = await AsyncStorage.getItem(HISTORY_KEY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export async function saveHistoryItem(item: HistoryItem): Promise<void> {
  try {
    const list = await loadHistory();
    const filtered = list.filter(existing => existing.id !== item.id);
    await AsyncStorage.setItem(HISTORY_KEY, JSON.stringify([item, ...filtered].slice(0, 100)));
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
    await AsyncStorage.setItem(HISTORY_KEY, JSON.stringify([syncedItem, ...filtered].slice(0, 100)));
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
