import AsyncStorage from '@react-native-async-storage/async-storage';
import type { PatientHistorySummary, ProcessNoteResponse } from './types';

const KEYS = {
  SERVER_URL: 'medicscribe:server-url',
  CALL_SIGN: 'medicscribe:call-sign',
  DEMO_MODE: 'medicscribe:demo-mode',
  CACHED_HISTORY: 'medicscribe:cached-history',
  LAST_ENCOUNTER: 'medicscribe:last-encounter',
} as const;

export const DEFAULT_SERVER_URL = 'http://127.0.0.1:8000';
export const DEFAULT_CALL_SIGN = 'Medic 4';

export const SERVER_PRESETS = [
  { label: 'USB ADB Reverse', url: 'http://127.0.0.1:8000' },
  { label: 'Android Emulator', url: 'http://10.0.2.2:8000' },
  { label: 'Ambulance Edge LAN', url: 'http://192.168.1.100:8000' },
];

export interface AppSettings {
  serverUrl: string;
  callSign: string;
  offlineDemoMode: boolean;
}

export function normalizeServerUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) {
    return DEFAULT_SERVER_URL;
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  return `http://${trimmed}`;
}

export async function loadSettings(): Promise<AppSettings> {
  try {
    const [url, unit, demo] = await Promise.all([
      AsyncStorage.getItem(KEYS.SERVER_URL),
      AsyncStorage.getItem(KEYS.CALL_SIGN),
      AsyncStorage.getItem(KEYS.DEMO_MODE),
    ]);
    return {
      serverUrl: url ? normalizeServerUrl(url) : DEFAULT_SERVER_URL,
      callSign: unit?.trim() || DEFAULT_CALL_SIGN,
      offlineDemoMode: demo === 'true',
    };
  } catch {
    return {
      serverUrl: DEFAULT_SERVER_URL,
      callSign: DEFAULT_CALL_SIGN,
      offlineDemoMode: false,
    };
  }
}

export async function saveSettings(settings: Partial<AppSettings>): Promise<void> {
  try {
    const tasks: Promise<void>[] = [];
    if (settings.serverUrl !== undefined) {
      tasks.push(AsyncStorage.setItem(KEYS.SERVER_URL, normalizeServerUrl(settings.serverUrl)));
    }
    if (settings.callSign !== undefined) {
      tasks.push(AsyncStorage.setItem(KEYS.CALL_SIGN, settings.callSign.trim() || DEFAULT_CALL_SIGN));
    }
    if (settings.offlineDemoMode !== undefined) {
      tasks.push(AsyncStorage.setItem(KEYS.DEMO_MODE, String(settings.offlineDemoMode)));
    }
    await Promise.all(tasks);
  } catch {
    // Storage persistence errors should never crash active field capture
  }
}

export async function saveCachedHistory(items: PatientHistorySummary[]): Promise<void> {
  try {
    await AsyncStorage.setItem(KEYS.CACHED_HISTORY, JSON.stringify(items.slice(0, 50)));
  } catch {
    // Ignore cache write failures
  }
}

export async function loadCachedHistory(): Promise<PatientHistorySummary[]> {
  try {
    const raw = await AsyncStorage.getItem(KEYS.CACHED_HISTORY);
    return raw ? JSON.parse(raw) : [];
  } catch {
    return [];
  }
}

export async function saveLastEncounter(encounter: ProcessNoteResponse): Promise<void> {
  try {
    await AsyncStorage.setItem(KEYS.LAST_ENCOUNTER, JSON.stringify(encounter));
  } catch {
    // Ignore persistence failure
  }
}

export async function loadLastEncounter(): Promise<ProcessNoteResponse | null> {
  try {
    const raw = await AsyncStorage.getItem(KEYS.LAST_ENCOUNTER);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}
