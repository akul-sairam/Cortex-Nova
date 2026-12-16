import {
  DEFAULT_BASE_URL,
  loadBaseUrl,
  loadHistory,
  loadProfile,
  saveBaseUrl,
} from './storage';
import type {
  ClinicalNote,
  HealthStatus,
  HistoryItem,
  LedgerVerifyResult,
} from './types';

export type {
  ClinicalNote,
  HealthStatus,
  HistoryItem,
  LedgerVerifyResult,
  NoteEntry,
  ObservationEntry,
} from './types';

export const USE_MOCK = false;

async function fetchWithTimeout(
  url: string,
  options: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function getBaseUrl(): Promise<string> {
  return loadBaseUrl();
}

export async function setBaseUrl(url: string): Promise<string> {
  return saveBaseUrl(url);
}

const FALLBACK_URLS = ['http://10.0.2.2:8000', 'http://127.0.0.1:8000'];

export async function checkBackend(overrideUrl?: string): Promise<HealthStatus | null> {
  const saved = (overrideUrl || (await loadBaseUrl()) || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const candidates = overrideUrl
    ? [saved]
    : [saved, ...FALLBACK_URLS.filter(candidate => candidate !== saved)];

  for (const candidate of candidates) {
    try {
      const res = await fetchWithTimeout(`${candidate}/api/health`, { method: 'GET' }, 2500);
      if (res.ok) {
        if (candidate !== saved) {
          await saveBaseUrl(candidate);
        }
        return (await res.json()) as HealthStatus;
      }
    } catch {
      // Try next local edge endpoint
    }
  }
  return null;
}

export async function transcribeAudio(audioPath: string): Promise<string> {
  const baseUrl = await loadBaseUrl();
  const cleanName = audioPath.split('/').pop() || 'recording.mp4';
  const ext = cleanName.split('.').pop()?.toLowerCase();
  const mime =
    ext === 'wav'
      ? 'audio/wav'
      : ext === 'm4a'
        ? 'audio/m4a'
        : ext === 'ogg'
          ? 'audio/ogg'
          : 'audio/mp4';

  const form = new FormData();
  form.append('file', {
    uri: audioPath.startsWith('file://') ? audioPath : `file://${audioPath}`,
    name: cleanName,
    type: mime,
  } as unknown as Blob);

  const res = await fetchWithTimeout(
    `${baseUrl}/api/transcribe`,
    { method: 'POST', body: form },
    60000,
  );
  if (!res.ok) {
    let detail = `Transcription failed (${res.status})`;
    try {
      const errBody = await res.json();
      if (errBody?.detail) {
        detail = String(errBody.detail);
      }
    } catch {
      // Keep status message
    }
    throw new Error(detail);
  }
  const data = await res.json();
  return String(data.text || '').trim();
}

export async function extractNote(transcript: string): Promise<ClinicalNote> {
  const baseUrl = await loadBaseUrl();
  const profile = await loadProfile();
  const res = await fetchWithTimeout(
    `${baseUrl}/api/extract`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        transcript,
        unit: profile.unitCallSign,
        clinician: profile.clinicianName,
      }),
    },
    30000,
  );
  if (!res.ok) {
    let detail = `Extraction failed (${res.status})`;
    try {
      const errBody = await res.json();
      if (errBody?.detail) {
        detail = String(errBody.detail);
      }
    } catch {
      // Keep status message
    }
    throw new Error(detail);
  }
  return (await res.json()) as ClinicalNote;
}

export async function getHistory(): Promise<{
  items: HistoryItem[];
  online: boolean;
}> {
  const localItems = await loadHistory();
  const baseUrl = await loadBaseUrl();
  try {
    const res = await fetchWithTimeout(`${baseUrl}/api/history`, { method: 'GET' }, 4000);
    if (!res.ok) {
      return { items: localItems, online: false };
    }
    const data = await res.json();
    const remoteItems: HistoryItem[] = Array.isArray(data?.items) ? data.items : [];
    const seenIds = new Set(remoteItems.map(item => item.id));
    const localUnsyncedOrExtra = localItems.filter(item => !seenIds.has(item.id));
    return {
      items: [...localUnsyncedOrExtra, ...remoteItems],
      online: true,
    };
  } catch {
    return { items: localItems, online: false };
  }
}

export async function verifyAuditLedger(): Promise<LedgerVerifyResult> {
  const baseUrl = await loadBaseUrl();
  const res = await fetchWithTimeout(`${baseUrl}/api/ledger/verify`, { method: 'GET' }, 5000);
  if (!res.ok) {
    throw new Error(`Ledger check failed (${res.status})`);
  }
  return (await res.json()) as LedgerVerifyResult;
}
