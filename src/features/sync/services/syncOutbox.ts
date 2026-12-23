import type { ClinicalNote } from '../../../core/types/types';
import { secureGetItem, secureRemoveItem, secureSetItem } from '../../../core/crypto/secureStorage';
import { sha256Hex } from '../../../core/crypto/sha256';
import { getHospitalClient, type HospitalClient } from './hospitalClient';
import {
  getOrCreateDeviceId,
  loadParamedicAccess,
  markAccessRevoked,
} from '../../auth/services/paramedicAccess';

const OUTBOX_KEY = 'sync-outbox-v1';
const MAX_SYNCED_HISTORY = 500;

export const STALE_SENDING_LEASE_MS = 2 * 60_000;
export const BACKOFF_DELAYS_MS = [
  15_000, // 15s
  60_000, // 1m
  5 * 60_000, // 5m
  15 * 60_000, // 15m
  60 * 60_000, // 1h max
];

export type OutboxStatus =
  | 'PENDING'
  | 'SENDING'
  | 'SYNCED'
  | 'CONFLICT'
  | 'FAILED_SCHEMA'
  | 'PAUSED_AUTH';

export type OutboxEntry = {
  queueId: string;
  encounterId: string;
  idempotencyKey: string;
  revision: number;
  payload: ClinicalNote;
  status: OutboxStatus;
  attemptCount: number;
  nextRetryAt: string;
  inFlightSince: string | null;
  lastError: string | null;
  createdAt: string;
  syncedAt: string | null;
  supersededByQueueId?: string | null;
};

export type SyncOutboxSnapshot = {
  entries: OutboxEntry[];
  activePendingCount: number;
  syncedCount: number;
  conflictCount: number;
  failedSchemaCount: number;
  pausedAuthCount: number;
  lastSyncedAt: string | null;
};

export type FlushOutboxOptions = {
  isOnline?: boolean | null;
  nowMs?: number;
  randomValue?: number;
  clientOverride?: HospitalClient;
};

export type FlushOutboxResult = {
  snapshot: SyncOutboxSnapshot;
  attempted: number;
  synced: number;
  conflicts: number;
  failedSchema: number;
  retriedLater: number;
  pausedAuth: boolean;
  skippedReason?: 'offline' | 'no_auth' | 'already_flushing' | 'empty';
};

type Listener = (snapshot: SyncOutboxSnapshot) => void;

const listeners = new Set<Listener>();
let activeFlushPromise: Promise<FlushOutboxResult> | null = null;

function rootIdOf(encounterId: string): string {
  const trimmed = (encounterId || '').trim();
  const idx = trimmed.indexOf('#');
  return idx >= 0 ? trimmed.slice(0, idx) : trimmed;
}

function compactImmutablePayload(note: ClinicalNote): ClinicalNote {
  const copy: ClinicalNote = { ...note };
  delete copy.pdfDocument;
  return copy;
}

export function buildOutboxIdempotencyKey(
  deviceId: string,
  encounterId: string,
  auditHash: string,
  revision: number,
): string {
  return sha256Hex(`${deviceId}:${encounterId}:${auditHash || 'UNSEALED'}:${revision}`);
}

export function computeBackoffMs(attemptCount: number, randomValue = Math.random()): number {
  const idx = Math.min(Math.max(0, attemptCount - 1), BACKOFF_DELAYS_MS.length - 1);
  const base = BACKOFF_DELAYS_MS[idx];
  const jitterFactor = 0.8 + Math.max(0, Math.min(1, randomValue)) * 0.4; // ±20% jitter
  return Math.round(base * jitterFactor);
}

export function isNoteApprovedForSend(note?: ClinicalNote | null): boolean {
  return note?.reviewStatus === 'APPROVED';
}

function buildSnapshot(entries: OutboxEntry[]): SyncOutboxSnapshot {
  const activeEntries = entries.filter(e => !e.supersededByQueueId);
  let activePendingCount = 0;
  let syncedCount = 0;
  let conflictCount = 0;
  let failedSchemaCount = 0;
  let pausedAuthCount = 0;
  let lastSyncedAt: string | null = null;

  for (const entry of activeEntries) {
    if (entry.status === 'PENDING' || entry.status === 'SENDING') {
      if (isNoteApprovedForSend(entry.payload)) {
        activePendingCount += 1;
      }
    } else if (entry.status === 'SYNCED') {
      syncedCount += 1;
      if (entry.syncedAt && (!lastSyncedAt || entry.syncedAt > lastSyncedAt)) {
        lastSyncedAt = entry.syncedAt;
      }
    } else if (entry.status === 'CONFLICT') {
      conflictCount += 1;
    } else if (entry.status === 'FAILED_SCHEMA') {
      failedSchemaCount += 1;
    } else if (entry.status === 'PAUSED_AUTH') {
      pausedAuthCount += 1;
    }
  }

  return {
    entries,
    activePendingCount,
    syncedCount,
    conflictCount,
    failedSchemaCount,
    pausedAuthCount,
    lastSyncedAt,
  };
}

function notifyListeners(entries: OutboxEntry[]): void {
  const snapshot = buildSnapshot(entries);
  for (const listener of listeners) {
    try {
      listener(snapshot);
    } catch {
      // Never break queue persistence because of a UI listener error.
    }
  }
}

export function subscribeSyncOutbox(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function normalizeEntry(raw: unknown): OutboxEntry | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const e = raw as Partial<OutboxEntry>;
  const validStatuses: OutboxStatus[] = [
    'PENDING',
    'SENDING',
    'SYNCED',
    'CONFLICT',
    'FAILED_SCHEMA',
    'PAUSED_AUTH',
  ];
  if (
    typeof e.queueId !== 'string' ||
    !e.queueId.trim() ||
    typeof e.encounterId !== 'string' ||
    !e.encounterId.trim() ||
    typeof e.idempotencyKey !== 'string' ||
    !e.idempotencyKey.trim() ||
    !e.payload
  ) {
    return null;
  }
  const status: OutboxStatus =
    e.status && validStatuses.includes(e.status) ? e.status : 'PENDING';
  return {
    queueId: e.queueId.trim(),
    encounterId: e.encounterId.trim(),
    idempotencyKey: e.idempotencyKey.trim(),
    revision:
      typeof e.revision === 'number' && Number.isFinite(e.revision) && e.revision >= 1
        ? Math.floor(e.revision)
        : 1,
    payload: compactImmutablePayload(e.payload),
    status,
    attemptCount:
      typeof e.attemptCount === 'number' && Number.isFinite(e.attemptCount)
        ? Math.max(0, Math.floor(e.attemptCount))
        : 0,
    nextRetryAt:
      typeof e.nextRetryAt === 'string' ? e.nextRetryAt : new Date(0).toISOString(),
    inFlightSince: typeof e.inFlightSince === 'string' ? e.inFlightSince : null,
    lastError: typeof e.lastError === 'string' ? e.lastError : null,
    createdAt: typeof e.createdAt === 'string' ? e.createdAt : new Date().toISOString(),
    syncedAt: typeof e.syncedAt === 'string' ? e.syncedAt : null,
    supersededByQueueId:
      typeof e.supersededByQueueId === 'string' ? e.supersededByQueueId : null,
  };
}

async function readEntries(): Promise<OutboxEntry[]> {
  try {
    const raw = await secureGetItem(OUTBOX_KEY);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed
      .map(normalizeEntry)
      .filter((item): item is OutboxEntry => item !== null);
  } catch {
    return [];
  }
}

async function writeEntries(entries: OutboxEntry[]): Promise<OutboxEntry[]> {
  // Never drop unsynced / conflicted / failed / paused items; only trim oldest synced entries.
  const active: OutboxEntry[] = [];
  const synced: OutboxEntry[] = [];
  for (const e of entries) {
    if (e.status === 'SYNCED') {
      synced.push(e);
    } else {
      active.push(e);
    }
  }
  synced.sort((a, b) => (b.syncedAt || b.createdAt).localeCompare(a.syncedAt || a.createdAt));
  const bounded = [...active, ...synced.slice(0, MAX_SYNCED_HISTORY)];
  await secureSetItem(OUTBOX_KEY, JSON.stringify(bounded));
  notifyListeners(bounded);
  return bounded;
}

export async function loadSyncOutboxSnapshot(): Promise<SyncOutboxSnapshot> {
  return buildSnapshot(await readEntries());
}

/**
 * Returns the latest active outbox entry for a record ID (matching root encounter ID).
 */
export function getLatestOutboxEntryForId(
  snapshot: SyncOutboxSnapshot,
  recordId: string,
): OutboxEntry | null {
  const root = rootIdOf(recordId);
  const candidates = snapshot.entries.filter(
    e => !e.supersededByQueueId && rootIdOf(e.encounterId) === root,
  );
  if (candidates.length === 0) {
    return null;
  }
  candidates.sort((a, b) => {
    if (b.revision !== a.revision) {
      return b.revision - a.revision;
    }
    return b.createdAt.localeCompare(a.createdAt);
  });
  return candidates[0];
}

export async function enqueueOutboxNote(note: ClinicalNote): Promise<SyncOutboxSnapshot> {
  if (!isNoteApprovedForSend(note)) {
    return loadSyncOutboxSnapshot();
  }
  const encounterId = (note.encounterId || '').trim();
  if (!encounterId) {
    return loadSyncOutboxSnapshot();
  }
  const deviceId = await getOrCreateDeviceId();
  const entries = await readEntries();
  const payload = compactImmutablePayload(note);
  const root = rootIdOf(encounterId);

  const sameVersionExisting = entries.find(
    e =>
      e.encounterId === encounterId &&
      e.payload.auditHash === payload.auditHash &&
      !e.supersededByQueueId,
  );
  if (sameVersionExisting) {
    return buildSnapshot(entries);
  }

  let maxRevision = 0;
  for (const e of entries) {
    if (rootIdOf(e.encounterId) === root && e.revision > maxRevision) {
      maxRevision = e.revision;
    }
  }
  const versionMatch = /#v(\d+)$/i.exec(encounterId);
  const revision = versionMatch
    ? Math.max(Number(versionMatch[1]), maxRevision + 1)
    : Math.max(1, maxRevision + 1);

  const nowIso = new Date().toISOString();
  const queueId = `Q-${Date.now()}-${Math.random().toString(16).slice(2, 8).toUpperCase()}`;
  const idempotencyKey = buildOutboxIdempotencyKey(
    deviceId,
    encounterId,
    payload.auditHash,
    revision,
  );

  // Mark older unsent revisions of the same root as superseded so only latest awaits retry.
  const updated = entries.map(e =>
    rootIdOf(e.encounterId) === root &&
    !e.supersededByQueueId &&
    e.status !== 'SYNCED' &&
    e.encounterId !== encounterId
      ? { ...e, supersededByQueueId: queueId }
      : e,
  );

  updated.push({
    queueId,
    encounterId,
    idempotencyKey,
    revision,
    payload,
    status: 'PENDING',
    attemptCount: 0,
    nextRetryAt: nowIso,
    inFlightSince: null,
    lastError: null,
    createdAt: nowIso,
    syncedAt: null,
    supersededByQueueId: null,
  });

  return buildSnapshot(await writeEntries(updated));
}

function recoverStaleSendingEntries(entries: OutboxEntry[], nowMs: number): boolean {
  let changed = false;
  for (const entry of entries) {
    if (entry.status !== 'SENDING') {
      continue;
    }
    const startedMs = entry.inFlightSince ? Date.parse(entry.inFlightSince) : NaN;
    if (!Number.isFinite(startedMs) || nowMs - startedMs > STALE_SENDING_LEASE_MS) {
      entry.status = 'PENDING';
      entry.inFlightSince = null;
      changed = true;
    }
  }
  return changed;
}

async function runFlushOnce(options: FlushOutboxOptions): Promise<FlushOutboxResult> {
  const nowMs = options.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  let entries = await readEntries();

  if (recoverStaleSendingEntries(entries, nowMs)) {
    entries = await writeEntries(entries);
  }

  const eligible = entries
    .filter(
      e =>
        !e.supersededByQueueId &&
        e.status === 'PENDING' &&
        isNoteApprovedForSend(e.payload) &&
        (Date.parse(e.nextRetryAt) || 0) <= nowMs,
    )
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

  if (eligible.length === 0) {
    return {
      snapshot: buildSnapshot(entries),
      attempted: 0,
      synced: 0,
      conflicts: 0,
      failedSchema: 0,
      retriedLater: 0,
      pausedAuth: false,
      skippedReason: 'empty',
    };
  }

  if (options.isOnline === false) {
    return {
      snapshot: buildSnapshot(entries),
      attempted: 0,
      synced: 0,
      conflicts: 0,
      failedSchema: 0,
      retriedLater: 0,
      pausedAuth: false,
      skippedReason: 'offline',
    };
  }

  const access = await loadParamedicAccess();
  if (access.status !== 'APPROVED' || !access.accessToken) {
    return {
      snapshot: buildSnapshot(entries),
      attempted: 0,
      synced: 0,
      conflicts: 0,
      failedSchema: 0,
      retriedLater: 0,
      pausedAuth: false,
      skippedReason: 'no_auth',
    };
  }

  const client = options.clientOverride ?? getHospitalClient();
  let attempted = 0;
  let synced = 0;
  let conflicts = 0;
  let failedSchema = 0;
  let retriedLater = 0;
  let pausedAuth = false;

  for (const candidate of eligible) {
    const idx = entries.findIndex(e => e.queueId === candidate.queueId);
    if (idx < 0) {
      continue;
    }

    entries[idx] = {
      ...entries[idx],
      status: 'SENDING',
      inFlightSince: nowIso,
    };
    entries = await writeEntries(entries);
    attempted += 1;

    const current = entries[idx];
    const result = await client.ingestRecord({
      payload: current.payload,
      accessToken: access.accessToken,
      idempotencyKey: current.idempotencyKey,
    });

    const doneMs = options.nowMs ?? Date.now();
    const doneIso = new Date(doneMs).toISOString();

    if (result.outcome === 'CREATED' || result.outcome === 'REPLAY') {
      entries[idx] = {
        ...current,
        status: 'SYNCED',
        syncedAt: doneIso,
        inFlightSince: null,
        lastError: null,
      };
      entries = await writeEntries(entries);
      synced += 1;
      continue;
    }

    if (result.outcome === 'AUTH_ERROR') {
      entries[idx] = {
        ...current,
        status: 'PAUSED_AUTH',
        inFlightSince: null,
        attemptCount: current.attemptCount + 1,
        lastError: result.message,
      };
      entries = await writeEntries(entries);
      await markAccessRevoked();
      pausedAuth = true;
      // Pause remaining sends immediately; keep all unsynced items intact.
      break;
    }

    if (result.outcome === 'CONFLICT') {
      entries[idx] = {
        ...current,
        status: 'CONFLICT',
        inFlightSince: null,
        attemptCount: current.attemptCount + 1,
        lastError: result.message,
      };
      entries = await writeEntries(entries);
      conflicts += 1;
      continue;
    }

    if (result.outcome === 'SCHEMA_ERROR') {
      entries[idx] = {
        ...current,
        status: 'FAILED_SCHEMA',
        inFlightSince: null,
        attemptCount: current.attemptCount + 1,
        lastError: result.message,
      };
      entries = await writeEntries(entries);
      failedSchema += 1;
      continue;
    }

    // 5xx / timeout / network drop -> revert to PENDING with exponential backoff + jitter
    const nextAttempts = current.attemptCount + 1;
    const delayMs = computeBackoffMs(nextAttempts, options.randomValue);
    entries[idx] = {
      ...current,
      status: 'PENDING',
      attemptCount: nextAttempts,
      nextRetryAt: new Date(doneMs + delayMs).toISOString(),
      inFlightSince: null,
      lastError: result.message,
    };
    entries = await writeEntries(entries);
    retriedLater += 1;
  }

  return {
    snapshot: buildSnapshot(entries),
    attempted,
    synced,
    conflicts,
    failedSchema,
    retriedLater,
    pausedAuth,
  };
}

/**
 * Headless single-flight sync runner.
 * Safe to invoke from foreground UI events or a future native Android WorkManager trigger.
 */
export async function runBackgroundSyncFlush(
  options: FlushOutboxOptions = {},
): Promise<FlushOutboxResult> {
  if (activeFlushPromise) {
    return {
      snapshot: await loadSyncOutboxSnapshot(),
      attempted: 0,
      synced: 0,
      conflicts: 0,
      failedSchema: 0,
      retriedLater: 0,
      pausedAuth: false,
      skippedReason: 'already_flushing',
    };
  }
  activeFlushPromise = runFlushOnce(options);
  try {
    return await activeFlushPromise;
  } finally {
    activeFlushPromise = null;
  }
}

/**
 * Creates a fresh `#vN` amendment entry from a CONFLICT item without mutating the original payload.
 */
export async function submitConflictAsAmendment(
  queueId: string,
): Promise<OutboxEntry | null> {
  const entries = await readEntries();
  const targetIdx = entries.findIndex(e => e.queueId === queueId);
  if (targetIdx < 0) {
    return null;
  }
  const target = entries[targetIdx];
  if (target.status !== 'CONFLICT') {
    return target;
  }
  if (!isNoteApprovedForSend(target.payload)) {
    return null;
  }

  const deviceId = await getOrCreateDeviceId();
  const root = rootIdOf(target.encounterId);
  let maxRevision = target.revision;
  for (const e of entries) {
    if (rootIdOf(e.encounterId) === root && e.revision > maxRevision) {
      maxRevision = e.revision;
    }
  }
  const nextRevision = maxRevision + 1;
  const amendedEncounterId = `${root}#v${nextRevision}`;
  const nowIso = new Date().toISOString();
  const newQueueId = `Q-${Date.now()}-${Math.random().toString(16).slice(2, 8).toUpperCase()}`;

  // Preserve original auditHash entry immutably; create a new ClinicalNote copy for the amendment.
  const amendedPayload: ClinicalNote = {
    ...target.payload,
    encounterId: amendedEncounterId,
    supersedes: target.encounterId,
  };
  const newEntry: OutboxEntry = {
    queueId: newQueueId,
    encounterId: amendedEncounterId,
    idempotencyKey: buildOutboxIdempotencyKey(
      deviceId,
      amendedEncounterId,
      amendedPayload.auditHash,
      nextRevision,
    ),
    revision: nextRevision,
    payload: amendedPayload,
    status: 'PENDING',
    attemptCount: 0,
    nextRetryAt: nowIso,
    inFlightSince: null,
    lastError: null,
    createdAt: nowIso,
    syncedAt: null,
    supersededByQueueId: null,
  };

  entries[targetIdx] = {
    ...target,
    supersededByQueueId: newQueueId,
  };
  entries.push(newEntry);
  await writeEntries(entries);
  return newEntry;
}

/**
 * Resumes any items paused on auth once the paramedic holds an approved access token again.
 */
export async function resumePausedAuthEntries(): Promise<SyncOutboxSnapshot> {
  const entries = await readEntries();
  const nowIso = new Date().toISOString();
  let changed = false;
  const updated = entries.map(e => {
    if (e.status === 'PAUSED_AUTH' && !e.supersededByQueueId) {
      changed = true;
      return {
        ...e,
        status: 'PENDING' as const,
        nextRetryAt: nowIso,
        inFlightSince: null,
        lastError: null,
      };
    }
    return e;
  });
  return changed ? buildSnapshot(await writeEntries(updated)) : buildSnapshot(entries);
}

/**
 * Forces due retry timestamps to now for manual "Sync Now" taps.
 */
export async function markPendingReadyNow(): Promise<SyncOutboxSnapshot> {
  const entries = await readEntries();
  const nowIso = new Date().toISOString();
  let changed = false;
  const updated = entries.map(e => {
    if (e.status === 'PENDING' && !e.supersededByQueueId && e.nextRetryAt > nowIso) {
      changed = true;
      return { ...e, nextRetryAt: nowIso };
    }
    return e;
  });
  return changed ? buildSnapshot(await writeEntries(updated)) : buildSnapshot(entries);
}

export async function clearSyncOutbox(): Promise<void> {
  await secureRemoveItem(OUTBOX_KEY);
  notifyListeners([]);
}
