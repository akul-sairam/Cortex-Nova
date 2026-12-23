import React from 'react';
import { Alert } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';

const mockStore: Record<string, string> = {};

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(async (k: string) => mockStore[k] ?? null),
  setItem: jest.fn(async (k: string, v: string) => {
    mockStore[k] = v;
  }),
  removeItem: jest.fn(async (k: string) => {
    delete mockStore[k];
  }),
}));

jest.mock('../src/core/native/PdfExport', () => ({
  PdfExport: {
    encryptSensitiveText: jest.fn(async (plain: string) => `CNENC1:mock:${plain}`),
    decryptSensitiveText: jest.fn(async (env: string) => env.replace(/^CNENC1:mock:/, '')),
    confirmDeviceCredential: jest.fn(async () => true),
  },
}));

import {
  MockHospitalClient,
  LiveHospitalClient,
  REQUEST_TIMEOUT_MS,
  resetMockHospitalClient,
  setMockStatusBehavior,
  type HospitalClient,
  type IngestRecordResult,
} from '../src/features/sync/services/hospitalClient';

function mockClient(): HospitalClient {
  return new MockHospitalClient();
}
import {
  DEFAULT_SERVER_API_BASE_URL,
  SYNC_MODE,
  normalizeApiBaseUrl,
} from '../src/core/config/hospitalConfig';
import {
  checkAccessStatus,
  clearParamedicAccess,
  loadParamedicAccess,
  resetToEditAccessRequest,
  submitAccessRequest,
  validateAccessRequestInput,
  verifyAccessWhenOnline,
} from '../src/features/auth/services/paramedicAccess';
import {
  BACKOFF_DELAYS_MS,
  STALE_SENDING_LEASE_MS,
  clearSyncOutbox,
  computeBackoffMs,
  enqueueOutboxNote,
  loadSyncOutboxSnapshot,
  resumePausedAuthEntries,
  runBackgroundSyncFlush,
  submitConflictAsAmendment,
} from '../src/features/sync/services/syncOutbox';
import ParamedicAccessScreen from '../src/features/auth/screens/ParamedicAccessScreen';
import ProfileScreen from '../src/features/profile/screens/ProfileScreen';
import { PdfExport } from '../src/core/native/PdfExport';
import { loadHistoryLockEnabled, loadProfile } from '../src/core/storage/storage';
import type { ClinicalNote } from '../src/core/types/types';

function makeNote(
  encounterId: string,
  auditHash: string,
  reviewStatus: ClinicalNote['reviewStatus'] = 'APPROVED',
): ClinicalNote {
  return {
    resourceType: 'Bundle',
    encounterId,
    auditHash,
    reviewStatus,
    title: `Handover ${encounterId}`,
    entry: [],
  };
}

beforeEach(async () => {
  for (const key of Object.keys(mockStore)) {
    delete mockStore[key];
  }
  resetMockHospitalClient();
  await clearParamedicAccess();
  await clearSyncOutbox();
  jest.restoreAllMocks();
});

test('default config targets live Vercel HTTPS backend and normalizes duplicate slashes', () => {
  expect(SYNC_MODE).toBe('live');
  expect(DEFAULT_SERVER_API_BASE_URL).toBe(
    'https://cortex-nova-hospital-portal-mu.vercel.app/api/v1',
  );
  expect(REQUEST_TIMEOUT_MS).toBe(20_000);
  expect(normalizeApiBaseUrl('http://10.0.2.2:8000')).toBe('http://10.0.2.2:8000/api/v1');
  expect(normalizeApiBaseUrl('http://10.0.2.2:8000/api/v1/')).toBe('http://10.0.2.2:8000/api/v1');
  expect(
    normalizeApiBaseUrl('https://cortex-nova-hospital-portal-mu.vercel.app//api/v1///'),
  ).toBe('https://cortex-nova-hospital-portal-mu.vercel.app/api/v1');
  expect(
    normalizeApiBaseUrl('https://cortex-nova-hospital-portal-mu.vercel.app/api/v1/api/v1'),
  ).toBe('https://cortex-nova-hospital-portal-mu.vercel.app/api/v1');
  expect(normalizeApiBaseUrl('https://hospital.example/api/v1/records/ingest')).toBe(
    'https://hospital.example/api/v1',
  );
});

test('LiveHospitalClient handles Vercel cold-start timeout, validation, token_already_claimed, offline /me survival, and ingest status codes', async () => {
  const fetchSpy = jest.fn();
  (globalThis as { fetch?: unknown }).fetch = fetchSpy;
  const live = new LiveHospitalClient(DEFAULT_SERVER_API_BASE_URL);

  // 1. Signup sends JSON + Accept headers and handles FastAPI 422 cleanly
  fetchSpy.mockResolvedValueOnce({
    ok: false,
    status: 422,
    json: async () => ({
      detail: [{ loc: ['body', 'email'], msg: 'value is not a valid email address' }],
    }),
  });
  await expect(
    live.submitParamedicSignup({
      name: 'Alex Rivera',
      email: 'bad',
      hospital: 'City ER',
      device_id: 'CN-DEV-1',
    }),
  ).rejects.toThrow('Please check "email"');
  expect(fetchSpy.mock.calls[0][0]).toBe(
    'https://cortex-nova-hospital-portal-mu.vercel.app/api/v1/paramedics/signup',
  );
  expect(fetchSpy.mock.calls[0][1].headers).toEqual(
    expect.objectContaining({
      'Content-Type': 'application/json',
      Accept: 'application/json',
    }),
  );

  // 2. Timeout (AbortError) produces friendly plain-English message
  const abortErr = new Error('aborted');
  abortErr.name = 'AbortError';
  fetchSpy.mockRejectedValueOnce(abortErr);
  await expect(
    live.submitParamedicSignup({
      name: 'Alex Rivera',
      email: 'alex@hospital.org',
      hospital: 'City ER',
      device_id: 'CN-DEV-1',
    }),
  ).rejects.toThrow('took too long to respond');

  // 3. Signup 201 -> Status APPROVED with token_already_claimed: true (no token) surfaces message without wiping state
  fetchSpy.mockResolvedValueOnce({
    ok: true,
    status: 201,
    json: async () => ({ request_id: 'REQ-1', claim_secret: 'CLM-1', status: 'PENDING' }),
  });
  await submitAccessRequest(
    { name: 'Alex Rivera', email: 'alex@hospital.org', hospital: 'City ER' },
    live,
  );
  fetchSpy.mockResolvedValueOnce({
    ok: true,
    status: 200,
    json: async () => ({ status: 'APPROVED', token_already_claimed: true }),
  });
  const claimedState = await checkAccessStatus(live);
  expect(claimedState.status).toBe('PENDING');
  expect(claimedState.tokenAlreadyClaimed).toBe(true);
  expect(claimedState.accessToken).toBeNull();

  // 4. Status APPROVED with one-time access_token unlocks permanently even when /me times out or returns 503
  fetchSpy.mockResolvedValueOnce({
    ok: true,
    status: 200,
    json: async () => ({ status: 'APPROVED', access_token: 'LIVE-TOK-1' }),
  });
  const unlocked = await checkAccessStatus(live);
  expect(unlocked.status).toBe('APPROVED');
  expect(unlocked.accessToken).toBe('LIVE-TOK-1');

  fetchSpy.mockRejectedValueOnce(abortErr);
  expect((await verifyAccessWhenOnline(live)).status).toBe('APPROVED');
  fetchSpy.mockResolvedValueOnce({ ok: false, status: 503, json: async () => ({}) });
  expect((await verifyAccessWhenOnline(live)).status).toBe('APPROVED');

  // 5. Explicit 403 / REVOKED revokes access
  fetchSpy.mockResolvedValueOnce({
    ok: false,
    status: 403,
    json: async () => ({ status: 'REVOKED' }),
  });
  expect((await verifyAccessWhenOnline(live)).status).toBe('REVOKED');

  // 6. records/ingest status code mapping (201, 200, 401, 409, 422, 429, 500, timeout)
  const note = makeNote('LOC-LIVE-1', 'hlive1');
  const ingestReq = { payload: note, accessToken: 'LIVE-TOK-1', idempotencyKey: 'KEY-1' };

  fetchSpy.mockResolvedValueOnce({
    ok: true,
    status: 201,
    json: async () => ({ record_id: 'R-201' }),
  });
  expect((await live.ingestRecord(ingestReq)).outcome).toBe('CREATED');
  expect(fetchSpy.mock.calls[fetchSpy.mock.calls.length - 1][0]).toBe(
    'https://cortex-nova-hospital-portal-mu.vercel.app/api/v1/records/ingest',
  );

  fetchSpy.mockResolvedValueOnce({
    ok: true,
    status: 200,
    json: async () => ({ record_id: 'R-201' }),
  });
  expect((await live.ingestRecord(ingestReq)).outcome).toBe('REPLAY');

  fetchSpy.mockResolvedValueOnce({ ok: false, status: 401, json: async () => ({}) });
  expect((await live.ingestRecord(ingestReq)).outcome).toBe('AUTH_ERROR');

  fetchSpy.mockResolvedValueOnce({
    ok: false,
    status: 409,
    json: async () => ({ detail: 'Conflict' }),
  });
  expect((await live.ingestRecord(ingestReq)).outcome).toBe('CONFLICT');

  fetchSpy.mockResolvedValueOnce({
    ok: false,
    status: 422,
    json: async () => ({ detail: [{ loc: ['body', 'auditHash'], msg: 'Field required' }] }),
  });
  const schemaErr = await live.ingestRecord(ingestReq);
  expect(schemaErr.outcome).toBe('SCHEMA_ERROR');

  fetchSpy.mockResolvedValueOnce({ ok: false, status: 429, json: async () => ({}) });
  const rateLimited = await live.ingestRecord(ingestReq);
  expect(rateLimited.outcome).toBe('RETRYABLE_ERROR');
  expect(rateLimited.httpStatus).toBe(429);

  fetchSpy.mockResolvedValueOnce({ ok: false, status: 500, json: async () => ({}) });
  expect((await live.ingestRecord(ingestReq)).outcome).toBe('RETRYABLE_ERROR');

  fetchSpy.mockRejectedValueOnce(abortErr);
  expect((await live.ingestRecord(ingestReq)).outcome).toBe('RETRYABLE_ERROR');
});

test('3-field Sign Up validates Name, Email, and Hospital cleanly without password fields', async () => {
  expect(validateAccessRequestInput({ name: 'A', email: 'a@b.co', hospital: 'City ER' })).toContain(
    'full name',
  );
  expect(validateAccessRequestInput({ name: 'Alex Rivera', email: 'bad', hospital: 'City ER' })).toContain(
    'valid email',
  );
  expect(validateAccessRequestInput({ name: 'Alex Rivera', email: 'a@b.co', hospital: '' })).toContain(
    'hospital',
  );

  const initial = await loadParamedicAccess();
  let tree: ReactTestRenderer.ReactTestRenderer | undefined;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <ParamedicAccessScreen
        accessState={initial}
        serverBaseUrl="http://10.0.2.2:8000/api/v1"
        onSaveServerBaseUrl={async u => u}
        onAccessStateChange={jest.fn()}
      />,
    );
  });

  const nameInput = tree!.root.findByProps({ testID: 'access-input-name' });
  const emailInput = tree!.root.findByProps({ testID: 'access-input-email' });
  const hospitalInput = tree!.root.findByProps({ testID: 'access-input-hospital' });
  expect(nameInput).toBeTruthy();
  expect(emailInput).toBeTruthy();
  expect(hospitalInput).toBeTruthy();
  expect(tree!.root.findAllByProps({ secureTextEntry: true })).toHaveLength(0);

  await ReactTestRenderer.act(async () => {
    tree?.unmount();
  });
});

test('approval lifecycle handles PENDING -> APPROVED (offline persistence), REJECTED + resubmit, and REVOKED', async () => {
  const pending = await submitAccessRequest(
    {
      name: 'Alex Rivera',
      email: 'Alex@Hospital.org',
      hospital: 'City General Hospital',
    },
    mockClient(),
  );
  expect(pending.status).toBe('PENDING');
  expect(pending.requestId).toBeTruthy();
  expect(pending.claimSecret).toBeTruthy();
  expect(mockStore['paramedic-access-state-v1']).toMatch(/^CNENC1:/);

  // REJECTED keeps reason and resubmit preserves user details
  setMockStatusBehavior({
    status: 'REJECTED',
    rejectionReason: 'Badge mismatch — please verify email.',
  });
  const rejected = await checkAccessStatus(mockClient());
  expect(rejected.status).toBe('REJECTED');
  expect(rejected.rejectionReason).toContain('Badge mismatch');

  const editing = await resetToEditAccessRequest();
  expect(editing.status).toBe('NONE');
  expect(editing.name).toBe('Alex Rivera');
  expect(editing.email).toBe('alex@hospital.org');
  expect(editing.hospital).toBe('City General Hospital');

  // Resubmit -> APPROVED persists offline token even when /me is unreachable
  await submitAccessRequest(
    {
      name: editing.name,
      email: editing.email,
      hospital: editing.hospital,
    },
    mockClient(),
  );
  setMockStatusBehavior({ status: 'APPROVED' });
  const approved = await checkAccessStatus(mockClient());
  expect(approved.status).toBe('APPROVED');
  expect(approved.accessToken).toBeTruthy();

  const offlineClient: HospitalClient = {
    mode: 'live',
    submitParamedicSignup: async () => ({
      request_id: 'R',
      claim_secret: 'C',
      status: 'PENDING',
    }),
    checkParamedicStatus: async () => ({ status: 'PENDING' }),
    getParamedicMe: async () => ({ ok: false, reason: 'NETWORK' }),
    ingestRecord: async () => ({ outcome: 'RETRYABLE_ERROR', httpStatus: null, message: 'offline' }),
  };
  const stillApproved = await verifyAccessWhenOnline(offlineClient);
  expect(stillApproved.status).toBe('APPROVED');
  expect(stillApproved.accessToken).toBe(approved.accessToken);

  // REVOKED blocks sync without deleting queued records
  await enqueueOutboxNote(makeNote('LOC-SAFE-1', 'hash-safe-1'));
  setMockStatusBehavior({ status: 'REVOKED' });
  const revoked = await verifyAccessWhenOnline(mockClient());
  expect(revoked.status).toBe('REVOKED');
  expect(revoked.accessToken).toBeNull();
  const outboxAfter = await loadSyncOutboxSnapshot();
  expect(outboxAfter.activePendingCount).toBe(1);
});

test('syncOutbox handles 201, 200 replay, 409 amendment, 422 quarantine, 5xx backoff, and 401/403 pause', async () => {
  await submitAccessRequest(
    {
      name: 'Alex Rivera',
      email: 'alex@hospital.org',
      hospital: 'City ER',
    },
    mockClient(),
  );
  setMockStatusBehavior({ status: 'APPROVED' });
  await checkAccessStatus(mockClient());

  await enqueueOutboxNote(makeNote('LOC-201', 'h201'));
  await enqueueOutboxNote(makeNote('LOC-200', 'h200'));
  await enqueueOutboxNote(makeNote('LOC-409', 'h409'));
  await enqueueOutboxNote(makeNote('LOC-422', 'h422'));
  await enqueueOutboxNote(makeNote('LOC-500', 'h500'));

  const outcomes: Record<string, IngestRecordResult> = {
    'LOC-201': { outcome: 'CREATED', httpStatus: 201, serverRecordId: 'S-1' },
    'LOC-200': { outcome: 'REPLAY', httpStatus: 200, serverRecordId: 'S-2' },
    'LOC-409': { outcome: 'CONFLICT', httpStatus: 409, message: 'Different content exists.' },
    'LOC-422': { outcome: 'SCHEMA_ERROR', httpStatus: 422, message: 'Missing required field.' },
    'LOC-500': { outcome: 'RETRYABLE_ERROR', httpStatus: 500, message: 'Server error' },
  };

  const client: HospitalClient = {
    mode: 'live',
    submitParamedicSignup: async () => ({
      request_id: 'R',
      claim_secret: 'C',
      status: 'PENDING',
    }),
    checkParamedicStatus: async () => ({ status: 'APPROVED', access_token: 'TOK' }),
    getParamedicMe: async () => ({ ok: true, status: 'APPROVED' }),
    ingestRecord: async req => outcomes[req.payload.encounterId || ''] ?? outcomes['LOC-500'],
  };

  const nowMs = Date.now() + 1_000;
  const res = await runBackgroundSyncFlush({
    isOnline: true,
    nowMs,
    randomValue: 0.5, // jitterFactor = 1.0 (exact schedule)
    clientOverride: client,
  });

  expect(res.attempted).toBe(5);
  expect(res.synced).toBe(2);
  expect(res.conflicts).toBe(1);
  expect(res.failedSchema).toBe(1);
  expect(res.retriedLater).toBe(1);

  const snap = await loadSyncOutboxSnapshot();
  const conflictEntry = snap.entries.find(e => e.encounterId === 'LOC-409')!;
  const schemaEntry = snap.entries.find(e => e.encounterId === 'LOC-422')!;
  const retryEntry = snap.entries.find(e => e.encounterId === 'LOC-500')!;

  expect(conflictEntry.status).toBe('CONFLICT');
  expect(schemaEntry.status).toBe('FAILED_SCHEMA');
  expect(retryEntry.status).toBe('PENDING');
  expect(retryEntry.attemptCount).toBe(1);
  expect(Date.parse(retryEntry.nextRetryAt) - nowMs).toBe(BACKOFF_DELAYS_MS[0]);

  // Verify backoff progression cap at 1h
  expect(computeBackoffMs(1, 0.5)).toBe(15_000);
  expect(computeBackoffMs(2, 0.5)).toBe(60_000);
  expect(computeBackoffMs(3, 0.5)).toBe(5 * 60_000);
  expect(computeBackoffMs(4, 0.5)).toBe(15 * 60_000);
  expect(computeBackoffMs(5, 0.5)).toBe(60 * 60_000);
  expect(computeBackoffMs(9, 0.5)).toBe(60 * 60_000);

  // 409 Conflict -> amendment creates fresh #v2 ID & new idempotencyKey without mutating original
  const amended = await submitConflictAsAmendment(conflictEntry.queueId);
  expect(amended).not.toBeNull();
  expect(amended!.encounterId).toBe('LOC-409#v2');
  expect(amended!.revision).toBe(2);
  expect(amended!.idempotencyKey).not.toBe(conflictEntry.idempotencyKey);
  const reloaded = await loadSyncOutboxSnapshot();
  const originalAfter = reloaded.entries.find(e => e.queueId === conflictEntry.queueId)!;
  expect(originalAfter.payload.encounterId).toBe('LOC-409');
  expect(originalAfter.supersededByQueueId).toBe(amended!.queueId);

  // 401/403 pauses queue immediately, preserves remaining items, and marks access REVOKED
  await enqueueOutboxNote(makeNote('LOC-AUTH-2', 'ha2'));
  const authFailClient: HospitalClient = {
    ...client,
    ingestRecord: async () => ({
      outcome: 'AUTH_ERROR',
      httpStatus: 403,
      message: 'Hospital access required — check status or contact admin.',
    }),
  };
  const authRes = await runBackgroundSyncFlush({
    isOnline: true,
    nowMs: nowMs + 1000,
    clientOverride: authFailClient,
  });
  expect(authRes.pausedAuth).toBe(true);
  expect(authRes.attempted).toBe(1);
  expect((await loadParamedicAccess()).status).toBe('REVOKED');
  const afterPause = await loadSyncOutboxSnapshot();
  expect(afterPause.pausedAuthCount).toBe(1);
  expect(afterPause.activePendingCount).toBeGreaterThanOrEqual(1);

  // Re-approving resumes PAUSED_AUTH back to PENDING
  await resumePausedAuthEntries();
  expect((await loadSyncOutboxSnapshot()).pausedAuthCount).toBe(0);
});

test('syncOutbox blocks enqueueing and flushing unapproved records', async () => {
  await submitAccessRequest(
    {
      name: 'Alex Rivera',
      email: 'alex@hospital.org',
      hospital: 'City ER',
    },
    mockClient(),
  );
  setMockStatusBehavior({ status: 'APPROVED' });
  await checkAccessStatus(mockClient());

  // Attempting to enqueue unapproved notes must be ignored.
  await enqueueOutboxNote(makeNote('LOC-PENDING', 'hp', 'PENDING'));
  await enqueueOutboxNote(makeNote('LOC-EDITED', 'he', 'EDITED'));
  await enqueueOutboxNote(makeNote('LOC-REJECTED', 'hr', 'REJECTED'));
  await enqueueOutboxNote({
    ...makeNote('LOC-UNSET', 'hu'),
    reviewStatus: undefined,
  });
  expect((await loadSyncOutboxSnapshot()).entries).toHaveLength(0);

  // Inject a legacy unapproved entry directly into storage alongside an approved note.
  await enqueueOutboxNote(makeNote('LOC-OK', 'hok', 'APPROVED'));
  const rawEnvelope = mockStore['sync-outbox-v1'];
  const parsed = JSON.parse(rawEnvelope.replace(/^CNENC1:mock:/, ''));
  parsed.push({
    queueId: 'Q-LEGACY-UNAPPROVED',
    encounterId: 'LOC-LEGACY',
    idempotencyKey: 'legacy-key',
    revision: 1,
    payload: makeNote('LOC-LEGACY', 'hleg', 'PENDING'),
    status: 'PENDING',
    attemptCount: 0,
    nextRetryAt: new Date(0).toISOString(),
    inFlightSince: null,
    lastError: null,
    createdAt: new Date(0).toISOString(),
    syncedAt: null,
    supersededByQueueId: null,
  });
  mockStore['sync-outbox-v1'] = `CNENC1:mock:${JSON.stringify(parsed)}`;

  // Only the approved record counts as pending and gets sent.
  expect((await loadSyncOutboxSnapshot()).activePendingCount).toBe(1);
  const sentIds: string[] = [];
  const client: HospitalClient = {
    mode: 'live',
    submitParamedicSignup: async () => ({
      request_id: 'R',
      claim_secret: 'C',
      status: 'PENDING',
    }),
    checkParamedicStatus: async () => ({ status: 'APPROVED', access_token: 'TOK' }),
    getParamedicMe: async () => ({ ok: true, status: 'APPROVED' }),
    ingestRecord: async req => {
      sentIds.push(req.payload.encounterId || '');
      return { outcome: 'CREATED', httpStatus: 201, serverRecordId: 'S-OK' };
    },
  };

  const res = await runBackgroundSyncFlush({ isOnline: true, clientOverride: client });
  expect(res.attempted).toBe(1);
  expect(res.synced).toBe(1);
  expect(sentIds).toEqual(['LOC-OK']);

  // A conflict entry lacking APPROVED status cannot be re-queued as an amendment.
  parsed[parsed.length - 1].status = 'CONFLICT';
  mockStore['sync-outbox-v1'] = `CNENC1:mock:${JSON.stringify(parsed)}`;
  expect(await submitConflictAsAmendment('Q-LEGACY-UNAPPROVED')).toBeNull();
});

test('syncOutbox recovers stale SENDING leases and enforces single-flight mutex', async () => {
  await submitAccessRequest(
    {
      name: 'Alex Rivera',
      email: 'alex@hospital.org',
      hospital: 'City ER',
    },
    mockClient(),
  );
  setMockStatusBehavior({ status: 'APPROVED' });
  await checkAccessStatus(mockClient());

  await enqueueOutboxNote(makeNote('LOC-LEASE', 'hlease'));
  const staleIso = new Date(Date.now() - STALE_SENDING_LEASE_MS - 10_000).toISOString();
  const rawEnvelope = mockStore['sync-outbox-v1'];
  const parsed = JSON.parse(rawEnvelope.replace(/^CNENC1:mock:/, ''));
  parsed[0].status = 'SENDING';
  parsed[0].inFlightSince = staleIso;
  mockStore['sync-outbox-v1'] = `CNENC1:mock:${JSON.stringify(parsed)}`;

  let release!: () => void;
  const blocker = new Promise<void>(resolve => {
    release = resolve;
  });
  const slowClient: HospitalClient = {
    mode: 'live',
    submitParamedicSignup: async () => ({
      request_id: 'R',
      claim_secret: 'C',
      status: 'PENDING',
    }),
    checkParamedicStatus: async () => ({ status: 'APPROVED', access_token: 'TOK' }),
    getParamedicMe: async () => ({ ok: true, status: 'APPROVED' }),
    ingestRecord: async () => {
      await blocker;
      return { outcome: 'CREATED', httpStatus: 201, serverRecordId: 'S-LEASE' };
    },
  };

  const firstFlush = runBackgroundSyncFlush({ isOnline: true, clientOverride: slowClient });
  const secondFlush = await runBackgroundSyncFlush({ isOnline: true, clientOverride: slowClient });
  expect(secondFlush.skippedReason).toBe('already_flushing');

  release();
  const done = await firstFlush;
  expect(done.synced).toBe(1);
});

test('ProfileScreen warns before signing out when unsynced records exist', async () => {
  const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const onSignOut = jest.fn();

  let tree: ReactTestRenderer.ReactTestRenderer | undefined;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <ProfileScreen
        accessState={{
          status: 'APPROVED',
          name: 'Alex Rivera',
          email: 'alex@hospital.org',
          hospital: 'City ER',
          deviceId: 'CN-DEV-1',
          requestId: 'R1',
          claimSecret: 'C1',
          accessToken: 'TOK1',
          rejectionReason: null,
          approvedAt: '2026-12-23T00:00:00Z',
          updatedAt: '2026-12-23T00:00:00Z',
        }}
        outboxSnapshot={{
          entries: [],
          activePendingCount: 1,
          syncedCount: 0,
          conflictCount: 0,
          failedSchemaCount: 0,
          pausedAuthCount: 0,
          lastSyncedAt: null,
        }}
        pendingDraftCount={1}
        serverBaseUrl="http://10.0.2.2:8000/api/v1"
        isOnline={false}
        syncing={false}
        onSyncNow={jest.fn()}
        onSaveServerBaseUrl={jest.fn()}
        onOpenAccessScreen={jest.fn()}
        onSignOut={onSignOut}
        onStatusRefresh={async () => {}}
      />,
    );
  });

  const signOutButton = tree!.root.findByProps({ testID: 'profile-sign-out-button' });
  await ReactTestRenderer.act(async () => {
    signOutButton.props.onPress();
  });

  expect(alertSpy).toHaveBeenCalledWith(
    'Unsynced records waiting',
    expect.stringContaining('2 records are still waiting'),
    expect.any(Array),
  );
  expect(onSignOut).not.toHaveBeenCalled();

  await ReactTestRenderer.act(async () => {
    tree?.unmount();
  });
});

test('ProfileScreen Edit Profile modal updates profile and access state immediately', async () => {
  let tree: ReactTestRenderer.ReactTestRenderer | undefined;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <ProfileScreen
        accessState={{
          status: 'APPROVED',
          name: 'Alex Rivera',
          email: 'alex@hospital.org',
          hospital: 'City ER',
          deviceId: 'CN-DEV-1',
          requestId: 'R1',
          claimSecret: 'C1',
          accessToken: 'TOK1',
          rejectionReason: null,
          approvedAt: '2026-12-23T00:00:00Z',
          updatedAt: '2026-12-23T00:00:00Z',
        }}
        outboxSnapshot={{
          entries: [],
          activePendingCount: 0,
          syncedCount: 0,
          conflictCount: 0,
          failedSchemaCount: 0,
          pausedAuthCount: 0,
          lastSyncedAt: null,
        }}
        pendingDraftCount={0}
        serverBaseUrl="http://10.0.2.2:8000/api/v1"
        isOnline={true}
        syncing={false}
        onSyncNow={jest.fn()}
        onSaveServerBaseUrl={jest.fn()}
        onOpenAccessScreen={jest.fn()}
        onSignOut={jest.fn()}
        onStatusRefresh={async () => {}}
      />,
    );
  });

  const editButton = tree!.root.findByProps({ testID: 'profile-edit-button' });
  await ReactTestRenderer.act(async () => {
    editButton.props.onPress();
  });

  const nameInput = tree!.root.findByProps({ testID: 'edit-profile-name-input' });
  const unitInput = tree!.root.findByProps({ testID: 'edit-profile-unit-input' });
  const saveButton = tree!.root.findByProps({ testID: 'edit-profile-save-button' });

  await ReactTestRenderer.act(async () => {
    nameInput.props.onChangeText('Maya Lin');
    unitInput.props.onChangeText('Metro Trauma Unit 4');
  });

  await ReactTestRenderer.act(async () => {
    await saveButton.props.onPress();
  });

  const renderedText = JSON.stringify(tree!.toJSON());
  expect(renderedText).toContain('Maya Lin');
  expect(renderedText).toContain('Metro Trauma Unit 4');
  expect(renderedText).toContain('ML');
  expect(renderedText).not.toContain('Paramedic & Unit');

  const storedProfile = await loadProfile();
  expect(storedProfile).toEqual({
    clinicianName: 'Maya Lin',
    unitCallSign: 'Metro Trauma Unit 4',
  });

  const storedAccess = await loadParamedicAccess();
  expect(storedAccess.name).toBe('Maya Lin');
  expect(storedAccess.hospital).toBe('Metro Trauma Unit 4');
  expect(storedAccess.accessToken).toBe('TOK1');

  await ReactTestRenderer.act(async () => {
    tree?.unmount();
  });
});

test('ProfileScreen shows Enable Security App Lock switch and removes Hospital Sync and extra options', async () => {
  const credSpy = jest
    .spyOn(PdfExport, 'confirmDeviceCredential')
    .mockResolvedValueOnce(false)
    .mockResolvedValueOnce(true);

  let tree: ReactTestRenderer.ReactTestRenderer | undefined;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <ProfileScreen
        accessState={{
          status: 'APPROVED',
          name: 'Alex Rivera',
          email: 'alex@hospital.org',
          hospital: 'City ER',
          deviceId: 'CN-DEV-1',
          requestId: 'R1',
          claimSecret: 'C1',
          accessToken: 'TOK1',
          rejectionReason: null,
          approvedAt: '2026-12-23T00:00:00Z',
          updatedAt: '2026-12-23T00:00:00Z',
        }}
        outboxSnapshot={{
          entries: [],
          activePendingCount: 0,
          syncedCount: 0,
          conflictCount: 0,
          failedSchemaCount: 0,
          pausedAuthCount: 0,
          lastSyncedAt: null,
        }}
        pendingDraftCount={0}
        serverBaseUrl="http://10.0.2.2:8000/api/v1"
        isOnline={true}
        syncing={false}
        onSyncNow={jest.fn()}
        onSaveServerBaseUrl={jest.fn()}
        onOpenAccessScreen={jest.fn()}
        onSignOut={jest.fn()}
        onStatusRefresh={async () => {}}
      />,
    );
  });

  const rendered = JSON.stringify(tree!.toJSON());
  expect(rendered).toContain('Enable Security');
  expect(rendered).toContain('App Lock');
  expect(rendered).not.toContain('Hospital Sync');
  expect(rendered).not.toContain('Advanced');
  expect(rendered).not.toContain('Server Address');
  expect(rendered).not.toContain('Clear Saved Records');
  expect(rendered).not.toContain('Reset to Default');

  const appLockSwitch = tree!.root.findByProps({ testID: 'profile-app-lock-switch' });
  expect(appLockSwitch.props.value).toBe(false);

  // Declining authentication leaves App Lock disabled.
  await ReactTestRenderer.act(async () => {
    await appLockSwitch.props.onValueChange(true);
  });
  expect(credSpy).toHaveBeenCalledTimes(1);
  expect(tree!.root.findByProps({ testID: 'profile-app-lock-switch' }).props.value).toBe(false);
  expect(await loadHistoryLockEnabled()).toBe(false);

  // Approving authentication enables and persists App Lock.
  await ReactTestRenderer.act(async () => {
    await tree!.root.findByProps({ testID: 'profile-app-lock-switch' }).props.onValueChange(true);
  });
  expect(credSpy).toHaveBeenCalledTimes(2);
  expect(tree!.root.findByProps({ testID: 'profile-app-lock-switch' }).props.value).toBe(true);
  expect(await loadHistoryLockEnabled()).toBe(true);

  // Toggling off disables and persists App Lock without re-prompting.
  await ReactTestRenderer.act(async () => {
    await tree!.root.findByProps({ testID: 'profile-app-lock-switch' }).props.onValueChange(false);
  });
  expect(credSpy).toHaveBeenCalledTimes(2);
  expect(tree!.root.findByProps({ testID: 'profile-app-lock-switch' }).props.value).toBe(false);
  expect(await loadHistoryLockEnabled()).toBe(false);

  await ReactTestRenderer.act(async () => {
    tree?.unmount();
  });
});
