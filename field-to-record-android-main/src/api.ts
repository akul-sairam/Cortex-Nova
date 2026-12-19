import { amendLocalRecord, sealLocalRecord, verifyLocalLedger } from './localLedger';
import { PdfExport } from './native/PdfExport';
import {
  cacheRemoteHistory,
  DEFAULT_BASE_URL,
  loadApiKey,
  loadBaseUrl,
  loadHistory,
  loadProfile,
  loadStandaloneMode,
  saveBaseUrl,
} from './storage';
import { extractOfflineNoteData } from './offlineExtraction';
import type {
  ClinicalNote,
  HealthStatus,
  HistoryItem,
  LedgerVerifyResult,
  NoteEntry,
  ObservationEntry,
  PatientInfo,
  ReviewStatus,
  VitalEntry,
} from './types';

export type {
  ClinicalNote,
  HealthStatus,
  HistoryItem,
  LedgerVerifyResult,
  NoteEntry,
  ObservationEntry,
} from './types';

const FALLBACK_URLS = ['http://10.0.2.2:8000', 'http://127.0.0.1:8000'];

class HttpResponseError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function buildHeaders(extra?: Record<string, string>): Promise<Record<string, string>> {
  const apiKey = await loadApiKey();
  return {
    ...(extra ?? {}),
    ...(apiKey ? { 'X-API-Key': apiKey } : {}),
  };
}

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
  // Never silently overwrite a user-configured custom LAN URL with emulator/adb fallbacks.
  const canAutoFallback = !overrideUrl && FALLBACK_URLS.includes(saved);
  const candidates = canAutoFallback
    ? [saved, ...FALLBACK_URLS.filter(candidate => candidate !== saved)]
    : [saved];

  const controllers = candidates.map(() => new AbortController());
  const probes = candidates.map((url, idx) => probeEndpoint(url, 2500, controllers[idx]));

  const primary = await probes[0];
  if (primary) {
    for (let i = 1; i < controllers.length; i++) {
      controllers[i].abort();
    }
    return primary.health;
  }

  if (!canAutoFallback) {
    return null;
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
  buildInit: () => Promise<RequestInit>,
  timeoutMs: number,
): Promise<Response> {
  const current = (await loadBaseUrl()).replace(/\/+$/, '');
  try {
    return await fetchWithTimeout(`${current}${path}`, await buildInit(), timeoutMs);
  } catch (err) {
    const health = await checkBackend();
    if (!health) {
      throw err;
    }
    const nextUrl = (await loadBaseUrl()).replace(/\/+$/, '');
    if (nextUrl === current) {
      throw err;
    }
    return fetchWithTimeout(`${nextUrl}${path}`, await buildInit(), timeoutMs);
  }
}

export type TranscribeResult = {
  text: string;
  silent: boolean;
  rms: number;
  peak: number;
  audioDurationS?: number;
  latencyMs?: number;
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
    audioDurationS: typeof data.audio_duration_s === 'number' ? data.audio_duration_s : undefined,
    latencyMs: typeof data.latency_ms === 'number' ? data.latency_ms : undefined,
  };
}

function buildOfflineNote(
  transcript: string,
  unit: string,
  clinician: string,
  encounterId?: string,
): ClinicalNote {
  const data = extractOfflineNoteData(transcript);
  const titleParts = data.entry.map(e =>
    e.resource === 'MedicationAdministration'
      ? `${e.drug} ${e.dosage.value ?? ''} ${e.dosage.unit}`.trim()
      : e.name,
  );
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
    patient: data.patient,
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
    handoverSummary: data.handoverSummary,
    warnings: data.warnings,
  };
}

export async function extractNote(
  transcript: string,
  encounterId?: string,
  options?: { forceServer?: boolean },
): Promise<ClinicalNote> {
  const [profile, standalone] = await Promise.all([loadProfile(), loadStandaloneMode()]);
  const offlineNote = buildOfflineNote(
    transcript,
    profile.unitCallSign,
    profile.clinicianName,
    encounterId,
  );

  if (standalone && !options?.forceServer) {
    const { sealedNote } = await sealLocalRecord(offlineNote);
    return sealedNote;
  }

  try {
    const res = await fetchWithFailover(
      '/api/extract',
      async () => ({
        method: 'POST',
        headers: await buildHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({
          transcript,
          ...(encounterId ? { encounter_id: encounterId } : {}),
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
      throw new HttpResponseError(res.status, detail);
    }
    const serverNote = (await res.json()) as ClinicalNote;
    return {
      ...serverNote,
      sealScope: 'server',
      incident: serverNote.incident ?? offlineNote.incident,
      allergiesStructured: serverNote.allergiesStructured ?? offlineNote.allergiesStructured,
      allergyMedicationConflicts:
        serverNote.allergyMedicationConflicts ?? offlineNote.allergyMedicationConflicts,
      handoverSummary: serverNote.handoverSummary ?? offlineNote.handoverSummary,
    };
  } catch (err) {
    // Surface real server-side HTTP errors (400/401/409/500/503) instead of masking them as offline.
    if (err instanceof HttpResponseError) {
      throw err;
    }
    const { sealedNote } = await sealLocalRecord(offlineNote);
    return sealedNote;
  }
}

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
    patient?: PatientInfo | null;
    chiefComplaint?: string | null;
    disposition?: string | null;
  },
  fallbackNote?: ClinicalNote,
): Promise<ClinicalNote> {
  const [profile, standalone] = await Promise.all([loadProfile(), loadStandaloneMode()]);
  if ((standalone || fallbackNote?.sealScope === 'local') && fallbackNote) {
    return amendLocalRecord(encounterId, {
      ...fallbackNote,
      unit: profile.unitCallSign,
      clinician: profile.clinicianName,
      reviewStatus: update.reviewStatus,
      amendmentNote: update.amendmentNote ?? null,
      transcript: update.transcript ?? fallbackNote.transcript,
      title: update.title ?? fallbackNote.title,
      entry: update.entry ?? fallbackNote.entry,
      observations: update.observations ?? fallbackNote.observations,
      vitals: update.vitals ?? fallbackNote.vitals,
      alerts: update.alerts ?? fallbackNote.alerts,
      historicalContext: update.historicalContext ?? fallbackNote.historicalContext,
      patient: update.patient ?? fallbackNote.patient,
      chiefComplaint: update.chiefComplaint ?? fallbackNote.chiefComplaint,
      disposition: update.disposition ?? fallbackNote.disposition,
    });
  }
  const res = await fetchWithFailover(
    `/api/records/${encodeURIComponent(encounterId)}/amend`,
    async () => ({
      method: 'POST',
      headers: await buildHeaders({ 'Content-Type': 'application/json' }),
      body: JSON.stringify({
        unit: profile.unitCallSign,
        clinician: profile.clinicianName,
        review_status: update.reviewStatus,
        amendment_note: update.amendmentNote,
        transcript: update.transcript,
        title: update.title,
        entry: update.entry,
        observations: update.observations,
        vitals: update.vitals,
        alerts: update.alerts,
        historical_context: update.historicalContext,
        patient: update.patient,
        chief_complaint: update.chiefComplaint,
        disposition: update.disposition,
      }),
    }),
    30000,
  );
  if (!res.ok) {
    let detail = `Amendment failed (${res.status})`;
    try {
      const body = await res.json();
      if (body?.detail) {
        detail = String(body.detail);
      }
    } catch {
      // Keep status message
    }
    throw new HttpResponseError(res.status, detail);
  }
  return (await res.json()) as ClinicalNote;
}

export async function verifyLocalChain(): Promise<LedgerVerifyResult> {
  return verifyLocalLedger();
}

export async function getHistory(options?: {
  limit?: number;
  offset?: number;
  search?: string;
}): Promise<{
  items: HistoryItem[];
  online: boolean;
  verification: LedgerVerifyResult | null;
  totalCount?: number;
}> {
  const [localItems, standalone] = await Promise.all([loadHistory(), loadStandaloneMode()]);
  if (standalone) {
    const localVerify = await verifyLocalLedger();
    return {
      items: localItems.map(item =>
        item.status === 'local' && !localVerify.valid
          ? { ...item, status: 'unverified' as const }
          : item,
      ),
      online: false,
      verification: localVerify.block_count > 0 ? localVerify : null,
      totalCount: localItems.length,
    };
  }
  const params = new URLSearchParams();
  if (options?.limit) {
    params.set('limit', String(options.limit));
  }
  if (options?.offset) {
    params.set('offset', String(options.offset));
  }
  if (options?.search?.trim()) {
    params.set('search', options.search.trim());
  }
  const qs = params.toString();
  const path = qs ? `/api/history?${qs}` : '/api/history';
  try {
    const res = await fetchWithFailover(
      path,
      async () => ({ method: 'GET', headers: await buildHeaders() }),
      4000,
    );
    if (!res.ok) {
      return { items: localItems, online: false, verification: null };
    }
    const data = await res.json();
    const remoteItems: HistoryItem[] = Array.isArray(data?.items) ? data.items : [];
    await cacheRemoteHistory(remoteItems);
    const seenIds = new Set(remoteItems.map(item => item.id));
    const localUnsyncedOrExtra = localItems.filter(item => !seenIds.has(item.id));
    const verification = (data?.verification ?? null) as LedgerVerifyResult | null;
    return {
      items: [...localUnsyncedOrExtra, ...remoteItems],
      online: true,
      verification,
      totalCount: typeof data?.total_count === 'number' ? data.total_count : undefined,
    };
  } catch {
    return { items: localItems, online: false, verification: null };
  }
}

export async function verifyAuditLedger(): Promise<LedgerVerifyResult> {
  const res = await fetchWithFailover(
    '/api/ledger/verify',
    async () => ({ method: 'GET', headers: await buildHeaders() }),
    5000,
  );
  if (!res.ok) {
    throw new Error(`Ledger check failed (${res.status})`);
  }
  return (await res.json()) as LedgerVerifyResult;
}
