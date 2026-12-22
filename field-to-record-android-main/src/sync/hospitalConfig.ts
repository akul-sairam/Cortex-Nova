import AsyncStorage from '@react-native-async-storage/async-storage';

export type SyncMode = 'mock' | 'live';

/**
 * Single switch to move from local stub mode to the live Hospital Server.
 * Flip to 'live' once the Hospital Server is running and reachable.
 */
export const SYNC_MODE: SyncMode = 'mock';

export const EMULATOR_API_BASE_URL = 'http://10.0.2.2:8000/api/v1';
export const USB_API_BASE_URL = 'http://127.0.0.1:8000/api/v1';
export const DEFAULT_SERVER_API_BASE_URL = EMULATOR_API_BASE_URL;

const SERVER_API_BASE_URL_KEY = 'hospital-api-base-url-v1';

/**
 * Normalize any user-entered server URL to `<origin>[/prefix]/api/v1` with no trailing slash.
 */
export function normalizeApiBaseUrl(raw: string): string {
  let cleaned = (raw || '').trim();
  if (!cleaned) {
    return '';
  }
  cleaned = cleaned.replace(/\/+$/, '');
  const endpointSuffixes = [
    '/paramedics/signup',
    '/paramedics/status',
    '/paramedics/me',
    '/records/ingest',
  ];
  for (const suffix of endpointSuffixes) {
    if (cleaned.toLowerCase().endsWith(suffix)) {
      cleaned = cleaned.slice(0, -suffix.length).replace(/\/+$/, '');
      break;
    }
  }
  if (!cleaned.toLowerCase().endsWith('/api/v1')) {
    cleaned = `${cleaned}/api/v1`;
  }
  return cleaned;
}

export function isValidApiBaseUrl(raw: string): boolean {
  const normalized = normalizeApiBaseUrl(raw);
  if (!normalized) {
    return false;
  }
  return /^https?:\/\/[^\s/]+(:\d+)?(\/.*)?$/i.test(normalized);
}

export function buildEndpointUrl(baseUrl: string, path: string): string {
  const normalizedBase = normalizeApiBaseUrl(baseUrl);
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${normalizedBase}${normalizedPath}`;
}

export async function loadConfiguredApiBaseUrl(): Promise<string> {
  try {
    const raw = await AsyncStorage.getItem(SERVER_API_BASE_URL_KEY);
    return normalizeApiBaseUrl(raw || '');
  } catch {
    return '';
  }
}

export async function loadServerApiBaseUrl(): Promise<string> {
  const configured = await loadConfiguredApiBaseUrl();
  return configured || DEFAULT_SERVER_API_BASE_URL;
}

export async function saveServerApiBaseUrl(raw: string): Promise<string> {
  const normalized = normalizeApiBaseUrl(raw);
  if (!normalized) {
    await AsyncStorage.removeItem(SERVER_API_BASE_URL_KEY);
    return DEFAULT_SERVER_API_BASE_URL;
  }
  await AsyncStorage.setItem(SERVER_API_BASE_URL_KEY, normalized);
  return normalized;
}
