import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  buildApiUrl,
  loadAuthSession,
  loadConfiguredServerBaseUrl,
  markAuthExpired,
  refreshAuthSession,
} from './auth';
import type { ClinicalNote } from './types';
import { secureGetItem, secureRemoveItem, secureSetItem } from './utils/secureStorage';

const QUEUE_KEY = 'server-queue-v1';
const ENDPOINT_KEY = 'server-endpoint-v1';
const MAX_SENT_ITEMS = 500;

export type ServerQueueItem = {
  id: string;
  title: string;
  payload: ClinicalNote;
  queuedAt: string;
  status: 'pending' | 'sent';
  sentAt: string | null;
  attempts: number;
  lastAttemptAt: string | null;
  lastError: string | null;
};

export type ServerQueueState = {
  pending: ServerQueueItem[];
  sent: ServerQueueItem[];
  sentCount: number;
  lastSyncedAt: string | null;
};

export type SyncQueueResult = {
  state: ServerQueueState;
  attempted: number;
  confirmed: number;
  failed: number;
  authExpired?: boolean;
  skippedReason?: 'no_endpoint' | 'empty' | 'already_syncing' | 'auth_expired';
};

type Listener = (state: ServerQueueState) => void;

const EMPTY_STATE: ServerQueueState = {
  pending: [],
  sent: [],
  sentCount: 0,
  lastSyncedAt: null,
};

const listeners = new Set<Listener>();
let activeSyncPromise: Promise<SyncQueueResult> | null = null;

function rootIdOf(id: string): string {
  const trimmed = (id || '').trim();
  const idx = trimmed.indexOf('#');
  return idx >= 0 ? trimmed.slice(0, idx) : trimmed;
}

function compactPayload(note: ClinicalNote): ClinicalNote {
  const copy: ClinicalNote = { ...note };
  delete copy.pdfDocument;
  return copy;
}

function notifyListeners(state: ServerQueueState): void {
  for (const listener of listeners) {
    try {
      listener(state);
    } catch {
      // Ignore UI listener errors so queue persistence stays safe.
    }
  }
}

export function subscribeServerQueue(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function loadServerEndpoint(): Promise<string> {
  try {
    const raw = await AsyncStorage.getItem(ENDPOINT_KEY);
    return (raw || '').trim();
  } catch {
    return '';
  }
}

export async function saveServerEndpoint(endpoint: string): Promise<string> {
  const normalized = endpoint.trim();
  if (!normalized) {
    await AsyncStorage.removeItem(ENDPOINT_KEY);
    return '';
  }
  await AsyncStorage.setItem(ENDPOINT_KEY, normalized);
  return normalized;
}

function normalizeQueueItem(
  item: Partial<ServerQueueItem>,
  fallbackStatus: 'pending' | 'sent',
): ServerQueueItem | null {
  if (!item || typeof item.id !== 'string' || !item.id.trim() || typeof item.title !== 'string') {
    return null;
  }
  const id = item.id.trim();
  return {
    id,
    title: item.title,
    payload: item.payload
      ? compactPayload(item.payload)
      : ({
          resourceType: 'Bundle',
          encounterId: id,
          title: item.title,
          auditHash: 'UNSEALED-OFFLINE',
          entry: [],
        } as ClinicalNote),
    queuedAt:
      typeof item.queuedAt === 'string'
        ? item.queuedAt
        : new Date().toISOString(),
    status: fallbackStatus,
    sentAt: typeof item.sentAt === 'string' ? item.sentAt : null,
    attempts:
      typeof item.attempts === 'number' && Number.isFinite(item.attempts)
        ? Math.max(0, Math.floor(item.attempts))
        : 0,
    lastAttemptAt:
      typeof item.lastAttemptAt === 'string' ? item.lastAttemptAt : null,
    lastError: typeof item.lastError === 'string' ? item.lastError : null,
  };
}

export async function loadServerQueueState(): Promise<ServerQueueState> {
  try {
    const raw = await secureGetItem(QUEUE_KEY);
    if (!raw) {
      return { ...EMPTY_STATE, pending: [], sent: [] };
    }
    const parsed = JSON.parse(raw) as Partial<ServerQueueState>;
    const pending = Array.isArray(parsed.pending)
      ? parsed.pending
          .map(item => normalizeQueueItem(item, 'pending'))
          .filter((item): item is ServerQueueItem => item !== null)
      : [];
    const sent = Array.isArray(parsed.sent)
      ? parsed.sent
          .map(item => normalizeQueueItem(item, 'sent'))
          .filter((item): item is ServerQueueItem => item !== null)
      : [];
    const sentCount =
      typeof parsed.sentCount === 'number' && Number.isFinite(parsed.sentCount)
        ? Math.max(sent.length, Math.floor(parsed.sentCount))
        : sent.length;
    const lastSyncedAt =
      typeof parsed.lastSyncedAt === 'string' ? parsed.lastSyncedAt : null;
    return { pending, sent, sentCount, lastSyncedAt };
  } catch {
    return { ...EMPTY_STATE, pending: [], sent: [] };
  }
}

async function saveState(state: ServerQueueState): Promise<ServerQueueState> {
  await secureSetItem(QUEUE_KEY, JSON.stringify(state));
  notifyListeners(state);
  return state;
}

/**
 * Enqueue or update a JSON record in the persistent local queue using its
 * stable root encounter ID (so amendments update the same queue entry instead
 * of duplicating). Records stay 'pending' across app restarts until a
 * configured server explicitly confirms they were saved.
 */
export async function enqueueServerJson(item: {
  id: string;
  title: string;
  payload: ClinicalNote;
}): Promise<ServerQueueState> {
  const current = await loadServerQueueState();
  const id = rootIdOf(item.id);
  if (!id) {
    return current;
  }
  const title = item.title.trim() || 'Clinical handover note';
  const existing = current.pending.find(p => rootIdOf(p.id) === id);
  const entry: ServerQueueItem = {
    id,
    title,
    payload: compactPayload({ ...item.payload, encounterId: item.payload.encounterId || id }),
    queuedAt: existing ? existing.queuedAt : new Date().toISOString(),
    status: 'pending',
    sentAt: null,
    attempts: existing ? existing.attempts : 0,
    lastAttemptAt: existing ? existing.lastAttemptAt : null,
    lastError: existing ? existing.lastError : null,
  };
  const nextPending = [
    entry,
    ...current.pending.filter(p => rootIdOf(p.id) !== id),
  ];
  return saveState({
    pending: nextPending,
    sent: current.sent,
    sentCount: current.sentCount,
    lastSyncedAt: current.lastSyncedAt,
  });
}

function isSaveConfirmed(body: unknown, expectedId: string): boolean {
  if (!body || typeof body !== 'object') {
    return false;
  }
  const record = body as Record<string, unknown>;
  if (record.saved === true) {
    return true;
  }
  if (
    typeof record.status === 'string' &&
    ['success', 'saved', 'ok', 'duplicate', 'accepted'].includes(record.status.toLowerCase())
  ) {
    return true;
  }
  if (
    record.id === expectedId ||
    record.encounterId === expectedId ||
    record.encounter_id === expectedId
  ) {
    return true;
  }
  return false;
}

async function resolveIngestEndpoint(endpointOverride?: string): Promise<string> {
  if (typeof endpointOverride === 'string') {
    return endpointOverride.trim();
  }
  const explicitEndpoint = await loadServerEndpoint();
  if (explicitEndpoint) {
    return explicitEndpoint;
  }
  const baseUrl = await loadConfiguredServerBaseUrl();
  return baseUrl ? buildApiUrl(baseUrl, '/api/v1/records/ingest') : '';
}

async function postRecordOnce(
  endpoint: string,
  encounterId: string,
  payload: ClinicalNote,
  accessToken: string | null,
): Promise<Response> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Idempotency-Key': encounterId,
  };
  if (accessToken) {
    headers.Authorization = `Bearer ${accessToken}`;
  }
  return fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      ...payload,
      encounterId,
    }),
  });
}

async function runSyncOnce(endpointOverride?: string): Promise<SyncQueueResult> {
  const endpoint = await resolveIngestEndpoint(endpointOverride);
  const current = await loadServerQueueState();

  if (!endpoint) {
    return {
      state: current,
      attempted: 0,
      confirmed: 0,
      failed: 0,
      skippedReason: 'no_endpoint',
    };
  }
  if (current.pending.length === 0) {
    return {
      state: current,
      attempted: 0,
      confirmed: 0,
      failed: 0,
      skippedReason: 'empty',
    };
  }

  let session = await loadAuthSession();
  if (session?.authExpired) {
    return {
      state: current,
      attempted: 0,
      confirmed: 0,
      failed: 0,
      authExpired: true,
      skippedReason: 'auth_expired',
    };
  }
  let accessToken = session?.accessToken ?? null;

  let confirmed = 0;
  let failed = 0;
  let authExpired = false;
  const remaining: ServerQueueItem[] = [];
  const newlySent: ServerQueueItem[] = [];
  let lastSyncedAt = current.lastSyncedAt;

  for (let i = 0; i < current.pending.length; i += 1) {
    const item = current.pending[i];
    const attemptIso = new Date().toISOString();
    const encounterId = (item.payload.encounterId || item.id).trim();

    try {
      let response = await postRecordOnce(
        endpoint,
        encounterId,
        item.payload,
        accessToken,
      );

      if (response.status === 401 && session?.refreshToken) {
        const refreshed = await refreshAuthSession();
        if (refreshed?.accessToken) {
          session = refreshed;
          accessToken = refreshed.accessToken;
          response = await postRecordOnce(
            endpoint,
            encounterId,
            item.payload,
            accessToken,
          );
        }
      }

      if (response.status === 401) {
        authExpired = true;
        await markAuthExpired(true);
        failed += 1;
        remaining.push({
          ...item,
          status: 'pending',
          attempts: item.attempts + 1,
          lastAttemptAt: attemptIso,
          lastError: 'Session expired. Sign in again to resume syncing.',
        });
        // Preserve all remaining records untouched in Pending.
        for (let j = i + 1; j < current.pending.length; j += 1) {
          remaining.push(current.pending[j]);
        }
        break;
      }

      let body: unknown = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }

      if (response.ok && isSaveConfirmed(body, encounterId)) {
        confirmed += 1;
        lastSyncedAt = attemptIso;
        newlySent.push({
          ...item,
          status: 'sent',
          sentAt: attemptIso,
          attempts: item.attempts + 1,
          lastAttemptAt: attemptIso,
          lastError: null,
        });
      } else {
        failed += 1;
        remaining.push({
          ...item,
          status: 'pending',
          attempts: item.attempts + 1,
          lastAttemptAt: attemptIso,
          lastError: response.ok
            ? 'Server did not confirm save'
            : `HTTP ${response.status}`,
        });
      }
    } catch (err: unknown) {
      failed += 1;
      remaining.push({
        ...item,
        status: 'pending',
        attempts: item.attempts + 1,
        lastAttemptAt: attemptIso,
        lastError: err instanceof Error ? err.message : 'Network error',
      });
    }
  }

  const newlySentRoots = new Set(newlySent.map(s => rootIdOf(s.id)));
  const nextSent = [
    ...newlySent,
    ...current.sent.filter(s => !newlySentRoots.has(rootIdOf(s.id))),
  ].slice(0, MAX_SENT_ITEMS);

  const nextState = await saveState({
    pending: remaining,
    sent: nextSent,
    sentCount: current.sentCount + confirmed,
    lastSyncedAt,
  });

  return {
    state: nextState,
    attempted: confirmed + failed,
    confirmed,
    failed,
    ...(authExpired ? { authExpired: true } : {}),
  };
}

/**
 * Syncs pending records to the configured server endpoint.
 * Reuses the exact same record ID (body + Idempotency-Key) on every retry.
 * Moves a record from Pending to Sent ONLY after the server confirms save.
 */
export async function syncServerQueue(
  endpointOverride?: string,
): Promise<SyncQueueResult> {
  if (activeSyncPromise) {
    const state = await loadServerQueueState();
    return {
      state,
      attempted: 0,
      confirmed: 0,
      failed: 0,
      skippedReason: 'already_syncing',
    };
  }
  activeSyncPromise = runSyncOnce(endpointOverride);
  try {
    return await activeSyncPromise;
  } finally {
    activeSyncPromise = null;
  }
}

/**
 * When no backend server endpoint is configured yet, move pending records
 * into Sent once the device has validated internet connectivity.
 */
export async function promotePendingToSent(): Promise<ServerQueueState> {
  const current = await loadServerQueueState();
  if (current.pending.length === 0) {
    return current;
  }
  const nowIso = new Date().toISOString();
  const moved: ServerQueueItem[] = current.pending.map(item => ({
    ...item,
    status: 'sent' as const,
    sentAt: nowIso,
    attempts: item.attempts + 1,
    lastAttemptAt: nowIso,
    lastError: null,
  }));
  const movedRoots = new Set(moved.map(m => rootIdOf(m.id)));
  const nextSent = [
    ...moved,
    ...current.sent.filter(s => !movedRoots.has(rootIdOf(s.id))),
  ].slice(0, MAX_SENT_ITEMS);
  return saveState({
    pending: [],
    sent: nextSent,
    sentCount: current.sentCount + moved.length,
    lastSyncedAt: nowIso,
  });
}

export async function clearServerQueue(): Promise<void> {
  await secureRemoveItem(QUEUE_KEY);
  notifyListeners({ ...EMPTY_STATE, pending: [], sent: [] });
}
