import { PdfExport } from './native/PdfExport';
import {
  DEFAULT_BASE_URL,
  loadBaseUrl,
  loadHistory,
  loadProfile,
  saveBaseUrl,
} from './storage';
import { extractOfflineEntries } from './offlineExtraction';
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

type ProbeResult = { url: string; health: HealthStatus };

async function probeEndpoint(
  url: string,
  timeoutMs: number,
  controller: AbortController,
): Promise<ProbeResult | null> {
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(`${url}/api/health`, {
      method: 'GET',
      signal: controller.signal,
    });
    if (!res.ok) {
      return null;
    }
    return { url, health: (await res.json()) as HealthStatus };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function checkBackend(overrideUrl?: string): Promise<HealthStatus | null> {
  const saved = (overrideUrl || (await loadBaseUrl()) || DEFAULT_BASE_URL).replace(/\/+$/, '');
  const candidates = overrideUrl
    ? [saved]
    : [saved, ...FALLBACK_URLS.filter(candidate => candidate !== saved)];

  const controllers = candidates.map(() => new AbortController());
  const probes = candidates.map((url, idx) => probeEndpoint(url, 2500, controllers[idx]));

  // Always prefer the currently configured URL if it responds healthy; only switch if it fails.
  const primary = await probes[0];
  if (primary) {
    for (let i = 1; i < controllers.length; i++) {
      controllers[i].abort();
    }
    return primary.health;
  }

  const remaining = await Promise.all(probes.slice(1));
  const fallbackHit = remaining.find((item): item is ProbeResult => item !== null) ?? null;
  if (!fallbackHit) {
    return null;
  }
  await saveBaseUrl(fallbackHit.url);
  return fallbackHit.health;
}

async function fetchWithFailover(
  path: string,
  buildInit: () => RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const current = (await loadBaseUrl()).replace(/\/+$/, '');
  try {
    return await fetchWithTimeout(`${current}${path}`, buildInit(), timeoutMs);
  } catch (err) {
    const health = await checkBackend();
    if (!health) {
      throw err;
    }
    const nextUrl = (await loadBaseUrl()).replace(/\/+$/, '');
    if (nextUrl === current) {
      throw err;
    }
    return fetchWithTimeout(`${nextUrl}${path}`, buildInit(), timeoutMs);
  }
}

export type TranscribeResult = {
  text: string;
  silent: boolean;
  rms: number;
  peak: number;
};

async function postMultipartAudio(
  url: string,
  audioPath: string,
  cleanName: string,
  mime: string,
  timeoutMs: number,
): Promise<{ status: number; responseText: string }> {
  const nativePromise = PdfExport.uploadMultipartFile(
    url,
    audioPath,
    'file',
    cleanName,
    mime,
    timeoutMs,
  );
  if (nativePromise) {
    const res = await nativePromise;
    return { status: res.status, responseText: res.body || '' };
  }
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', url);
    xhr.timeout = timeoutMs;
    xhr.onload = () => {
      resolve({ status: xhr.status, responseText: xhr.responseText || '' });
    };
    xhr.onerror = () => {
      const detail =
        typeof (xhr as unknown as { _response?: string })._response === 'string' &&
        (xhr as unknown as { _response?: string })._response
          ? (xhr as unknown as { _response: string })._response
          : 'Network upload error';
      reject(new Error(detail));
    };
    xhr.ontimeout = () => {
      reject(new Error(`Transcription timed out after ${timeoutMs}ms`));
    };
    const form = new FormData();
    form.append('file', {
      uri: audioPath.startsWith('file://') ? audioPath : `file://${audioPath}`,
      name: cleanName,
      type: mime,
    } as unknown as Blob);
    xhr.send(form);
  });
}

export async function transcribeAudio(audioPath: string): Promise<TranscribeResult> {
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

  const current = (await loadBaseUrl()).replace(/\/+$/, '');
  let result: { status: number; responseText: string };
  try {
    result = await postMultipartAudio(
      `${current}/api/transcribe`,
      audioPath,
      cleanName,
      mime,
      60000,
    );
  } catch (err) {
    const health = await checkBackend();
    if (!health) {
      throw err;
    }
    const nextUrl = (await loadBaseUrl()).replace(/\/+$/, '');
    if (nextUrl === current) {
      throw err;
    }
    result = await postMultipartAudio(
      `${nextUrl}/api/transcribe`,
      audioPath,
      cleanName,
      mime,
      60000,
    );
  }

  if (result.status < 200 || result.status >= 300) {
    let detail = `Transcription failed (${result.status})`;
    try {
      const errBody = JSON.parse(result.responseText);
      if (errBody?.detail) {
        detail = String(errBody.detail);
      }
    } catch {
      // Keep status message
    }
    throw new Error(detail);
  }
  const data = JSON.parse(result.responseText);
  return {
    text: String(data.text || '').trim(),
    silent: Boolean(data.silent),
    rms: Number(data.rms ?? 0),
    peak: Number(data.peak ?? 0),
  };
}

export async function extractNote(transcript: string): Promise<ClinicalNote> {
  const profile = await loadProfile();
  const offlineEntries = extractOfflineEntries(transcript);
  const offlineNote: ClinicalNote = {
    resourceType: 'Bundle',
    encounterId: `DRAFT-${Date.now()}`,
    timestamp: new Date().toISOString(),
    unit: profile.unitCallSign,
    clinician: profile.clinicianName,
    title: 'Offline extraction — review required',
    transcript,
    auditHash: 'UNSEALED-OFFLINE',
    entry: offlineEntries,
    observations: [],
    vitals: [],
    alerts: [],
    historicalContext: [],
    warnings: [
      'OFFLINE RULE-BASED EXTRACTION: Matched medications and oxygen therapy are provisional. Confirm each event, dose, route, and flow rate; other clinical details may not be extracted.',
      ...(offlineEntries.length === 0
        ? ['No supported medication or oxygen events matched; review the transcript and add any missing events.']
        : []),
    ],
  };
  if (!(await checkBackend())) {
    return offlineNote;
  }
  try {
    const res = await fetchWithFailover(
      '/api/extract',
      () => ({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          transcript,
          unit: profile.unitCallSign,
          clinician: profile.clinicianName,
        }),
      }),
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
  } catch {
    return offlineNote;
  }
}

export async function getHistory(): Promise<{
  items: HistoryItem[];
  online: boolean;
  verification: LedgerVerifyResult | null;
}> {
  const localItems = await loadHistory();
  try {
    const res = await fetchWithFailover('/api/history', () => ({ method: 'GET' }), 4000);
    if (!res.ok) {
      return { items: localItems, online: false, verification: null };
    }
    const data = await res.json();
    const remoteItems: HistoryItem[] = Array.isArray(data?.items) ? data.items : [];
    const seenIds = new Set(remoteItems.map(item => item.id));
    const localUnsyncedOrExtra = localItems.filter(item => !seenIds.has(item.id));
    const verification = (data?.verification ?? null) as LedgerVerifyResult | null;
    return {
      items: [...localUnsyncedOrExtra, ...remoteItems],
      online: true,
      verification,
    };
  } catch {
    return { items: localItems, online: false, verification: null };
  }
}

export async function verifyAuditLedger(): Promise<LedgerVerifyResult> {
  const res = await fetchWithFailover('/api/ledger/verify', () => ({ method: 'GET' }), 5000);
  if (!res.ok) {
    throw new Error(`Ledger check failed (${res.status})`);
  }
  return (await res.json()) as LedgerVerifyResult;
}
