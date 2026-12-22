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

jest.mock('../src/native/PdfExport', () => ({
  PdfExport: {
    encryptSensitiveText: jest.fn(async (plain: string) => `CNENC1:mock:${plain}`),
    decryptSensitiveText: jest.fn(async (env: string) => env.replace(/^CNENC1:mock:/, '')),
    confirmDeviceCredential: jest.fn(async () => true),
  },
}));

import {
  resetMockHospitalClient,
  setMockStatusBehavior,
  type HospitalClient,
  type IngestRecordResult,
} from '../src/sync/hospitalClient';
import { normalizeApiBaseUrl } from '../src/sync/hospitalConfig';
import {
  checkAccessStatus,
  clearParamedicAccess,
  loadParamedicAccess,
  resetToEditAccessRequest,
  submitAccessRequest,
  validateAccessRequestInput,
  verifyAccessWhenOnline,
} from '../src/sync/paramedicAccess';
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
} from '../src/sync/syncOutbox';
import ParamedicAccessScreen from '../src/screens/ParamedicAccessScreen';
import ProfileScreen from '../src/screens/ProfileScreen';
import type { ClinicalNote } from '../src/types';

function makeNote(encounterId: string, auditHash: string): ClinicalNote {
  return {
    resourceType: 'Bundle',
    encounterId,
    auditHash,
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

test('normalizeApiBaseUrl resolves clean /api/v1 URLs', () => {
  expect(normalizeApiBaseUrl('http://10.0.2.2:8000')).toBe('http://10.0.2.2:8000/api/v1');
  expect(normalizeApiBaseUrl('http://10.0.2.2:8000/api/v1/')).toBe('http://10.0.2.2:8000/api/v1');
  expect(normalizeApiBaseUrl('https://hospital.example/api/v1/records/ingest')).toBe(
    'https://hospital.example/api/v1',
  );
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
  const pending = await submitAccessRequest({
    name: 'Alex Rivera',
    email: 'Alex@Hospital.org',
    hospital: 'City General Hospital',
  });
  expect(pending.status).toBe('PENDING');
  expect(pending.requestId).toBeTruthy();
  expect(pending.claimSecret).toBeTruthy();
  expect(mockStore['paramedic-access-state-v1']).toMatch(/^CNENC1:/);

  // REJECTED keeps reason and resubmit preserves user details
  setMockStatusBehavior({
    status: 'REJECTED',
    rejectionReason: 'Badge mismatch — please verify email.',
  });
  const rejected = await checkAccessStatus();
  expect(rejected.status).toBe('REJECTED');
  expect(rejected.rejectionReason).toContain('Badge mismatch');

  const editing = await resetToEditAccessRequest();
  expect(editing.status).toBe('NONE');
  expect(editing.name).toBe('Alex Rivera');
  expect(editing.email).toBe('alex@hospital.org');
  expect(editing.hospital).toBe('City General Hospital');

  // Resubmit -> APPROVED persists offline token even when /me is unreachable
  await submitAccessRequest({
    name: editing.name,
    email: editing.email,
    hospital: editing.hospital,
  });
  setMockStatusBehavior({ status: 'APPROVED' });
  const approved = await checkAccessStatus();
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
  const revoked = await verifyAccessWhenOnline();
  expect(revoked.status).toBe('REVOKED');
  expect(revoked.accessToken).toBeNull();
  const outboxAfter = await loadSyncOutboxSnapshot();
  expect(outboxAfter.activePendingCount).toBe(1);
});

test('syncOutbox handles 201, 200 replay, 409 amendment, 422 quarantine, 5xx backoff, and 401/403 pause', async () => {
  await submitAccessRequest({
    name: 'Alex Rivera',
    email: 'alex@hospital.org',
    hospital: 'City ER',
  });
  setMockStatusBehavior({ status: 'APPROVED' });
  await checkAccessStatus();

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

  const nowMs = Date.parse('2026-12-23T01:00:00Z');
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

test('syncOutbox recovers stale SENDING leases and enforces single-flight mutex', async () => {
  await submitAccessRequest({
    name: 'Alex Rivera',
    email: 'alex@hospital.org',
    hospital: 'City ER',
  });
  setMockStatusBehavior({ status: 'APPROVED' });
  await checkAccessStatus();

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
