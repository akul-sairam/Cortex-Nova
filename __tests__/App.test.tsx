/**
 * @format
 */

import React from 'react';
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

jest.mock('react-native-nitro-sound', () => ({
  __esModule: true,
  default: {
    startRecorder: jest.fn(),
    stopRecorder: jest.fn(),
    startPlayer: jest.fn(),
    stopPlayer: jest.fn(),
    addPlaybackEndListener: jest.fn(),
    removePlayBackListener: jest.fn(),
    removePlaybackEndListener: jest.fn(),
  },
}));

jest.mock('react-native-safe-area-context', () => {
  const ReactActual = require('react');
  const { View } = require('react-native');
  const insets = { top: 0, right: 0, bottom: 0, left: 0 };
  const frame = { x: 0, y: 0, width: 390, height: 844 };
  return {
    SafeAreaInsetsContext: ReactActual.createContext(insets),
    SafeAreaFrameContext: ReactActual.createContext(frame),
    initialWindowMetrics: { frame, insets },
    SafeAreaProvider: ({ children }: { children: React.ReactNode }) =>
      ReactActual.createElement(View, null, children),
    SafeAreaView: ({
      children,
      style,
    }: {
      children: React.ReactNode;
      style?: unknown;
    }) => ReactActual.createElement(View, { style }, children),
    useSafeAreaInsets: () => insets,
    useSafeAreaFrame: () => frame,
  };
});

import App from '../src/app/App';
import { saveParamedicAccess } from '../src/features/auth/services/paramedicAccess';
import {
  clearSyncOutbox,
  loadSyncOutboxSnapshot,
} from '../src/features/sync/services/syncOutbox';
import { extractNote } from '../src/features/clinical-note/services/api';
import {
  countPendingDrafts,
  loadHistory,
  loadHistoryNote,
  saveHistoryItem,
} from '../src/core/storage/storage';
import { buildPdfJsonFromNote } from '../src/features/export/utils/pdfPayload';
import {
  clearServerQueue,
  enqueueServerJson,
  loadServerQueueState,
  saveServerEndpoint,
  syncServerQueue,
} from '../src/features/sync/services/serverQueue';
import { dispatchGeneratedJson } from '../src/core/pipeline/jsonPipeline';
import { loadSavedPdfRef, savePdfRef } from '../src/core/storage/storage';
import {
  getOfflineDurationMs,
  shouldSendOfflineReminder,
} from '../src/features/sync/utils/offlineReminder';

beforeEach(() => {
  jest.useFakeTimers();
  for (const key of Object.keys(mockStore)) {
    delete mockStore[key];
  }
});

afterEach(() => {
  jest.useRealTimers();
});

test('renders passwordless access screen when unapproved and simplified layout when approved', async () => {
  const collectText = (
    node: ReactTestRenderer.ReactTestRendererJSON | ReactTestRenderer.ReactTestRendererJSON[] | string | null,
    parts: string[],
  ) => {
    if (node == null) {
      return;
    }
    if (typeof node === 'string') {
      parts.push(node);
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) {
        collectText(item, parts);
      }
      return;
    }
    if (node.children) {
      for (const child of node.children) {
        collectText(child as ReactTestRenderer.ReactTestRendererJSON | string, parts);
      }
    }
  };

  // Unapproved startup shows 3-field passwordless Paramedic Access Request UI (no Password, no Login tab)
  let accessTree: ReactTestRenderer.ReactTestRenderer | undefined;
  await ReactTestRenderer.act(async () => {
    accessTree = ReactTestRenderer.create(<App />);
  });
  const accessParts: string[] = [];
  collectText(accessTree?.toJSON() ?? null, accessParts);
  const accessSerialized = accessParts.join(' ');
  expect(accessSerialized).toContain('Cortex Nova');
  expect(accessSerialized).toContain('Paramedic Access Request');
  expect(accessSerialized).toContain('Name');
  expect(accessSerialized).toContain('Email');
  expect(accessSerialized).toContain('Hospital');
  expect(accessSerialized).toContain('Submit');
  expect(accessSerialized).toContain('Advanced');
  expect(accessSerialized).not.toContain('Password');
  expect(accessSerialized).not.toContain('Sign In');
  expect(accessSerialized).not.toContain('SHA-256');
  expect(accessSerialized).not.toContain('AES-256-GCM');
  expect(accessSerialized).not.toContain('Keystore');
  await ReactTestRenderer.act(async () => {
    accessTree?.unmount();
  });

  // Approved offline state opens MainTabs directly without requiring network
  await saveParamedicAccess({
    status: 'APPROVED',
    name: 'Jordan Alvarez',
    email: 'medic1@hospital.org',
    hospital: 'City General Hospital',
    deviceId: 'CN-DEV-TEST',
    requestId: 'REQ-1',
    claimSecret: 'CLM-1',
    accessToken: 'TOK-1',
    rejectionReason: null,
    approvedAt: '2026-12-23T00:00:00Z',
    updatedAt: '2026-12-23T00:00:00Z',
  });

  let tree: ReactTestRenderer.ReactTestRenderer | undefined;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<App />);
  });
  const textParts: string[] = [];
  collectText(tree?.toJSON() ?? null, textParts);
  const serialized = textParts.join(' ');
  expect(serialized).toMatch(/Synced|Offline|Pending/);
  expect(serialized).toContain('Record');
  expect(serialized).toContain('Patients');
  expect(serialized).toContain('Profile');
  expect(serialized).toContain('Type Note');
  expect(serialized).toContain('Save Draft');
  expect(serialized).toContain('Create Handover');
  expect(serialized).toContain('Edit Profile');
  expect(serialized).not.toContain('Paramedic & Unit');
  expect(serialized).not.toContain('Hospital Sync');
  expect(serialized).not.toContain('Voice Mode');
  expect(serialized).toContain('Enable Security');
  expect(serialized).toContain('App Lock');
  expect(serialized).not.toContain('Advanced');
  expect(serialized).not.toContain('Server Address');
  expect(serialized).not.toContain('Clear Saved Records');
  expect(serialized).toContain('Sign Out');
  expect(serialized).not.toContain('SHA-256');
  expect(serialized).not.toContain('AES-256-GCM');
  expect(serialized).not.toContain('Keystore');
  expect(serialized).not.toContain('EXTRACT JSON');
  expect(serialized).not.toContain('ONNX');
  expect(serialized).not.toContain('INT8');
  expect(serialized).not.toContain('Ledger');
  expect(serialized).not.toContain('QUEUE');
  expect(serialized).not.toContain('DEMO');
  expect(serialized).not.toContain('SAMPLE');
  await ReactTestRenderer.act(async () => {
    tree?.unmount();
  });
});

test('buildPdfJsonFromNote produces PDF generator ClinicalNote payload', () => {
  const payload = buildPdfJsonFromNote({
    resourceType: 'Bundle',
    encounterId: 'ENC-42',
    unit: 'Medic 4',
    clinician: 'R. Diaz',
    auditHash: 'abc123',
    transcript: 'Given morphine 4 mg IV.',
    entry: [
      {
        resource: 'MedicationAdministration',
        drug: 'Morphine',
        dosage: { value: 4, unit: 'mg', route: 'IV' },
        status: 'ADMINISTERED',
        effectiveTime: '10:48 AM',
      },
      {
        resource: 'Procedure',
        name: 'Oxygen supply',
        status: 'PERFORMED',
        performedTime: 'Unspecified',
        details: 'Flow rate: 4 L/min',
      },
    ],
    vitals: [
      { label: 'HR', value: '110', unit: 'bpm', abnormal: true },
      { label: 'HR', value: '96', unit: 'bpm', abnormal: false },
    ],
    warnings: ['MISSING_EVENT_TIME'],
  });
  expect(payload.encounterId).toBe('ENC-42');
  expect(payload.unit).toBe('Medic 4');
  expect(payload.clinician).toBe('R. Diaz');
  const meta = payload.recordMeta as Record<string, unknown>;
  expect(meta.verification_status).toBe('UNVERIFIED');
  expect(meta.block_hash).toBe('abc123');
  expect(payload.transcript).toBe('Given morphine 4 mg IV.');

  const noTranscript = buildPdfJsonFromNote(
    {
      resourceType: 'Bundle',
      encounterId: 'ENC-42',
      auditHash: 'abc123',
      transcript: 'Should be hidden',
      entry: [],
    },
    'Fallback hidden',
    true,
    { includeTranscript: false },
  );
  expect(noTranscript.transcript).toBeUndefined();
  expect((noTranscript.recordMeta as Record<string, unknown>).verification_status).toBe('VERIFIED');

  const unsealedPayload = buildPdfJsonFromNote({
    resourceType: 'Bundle',
    encounterId: 'DRAFT-1',
    auditHash: '',
    entry: [],
    vitals: [{ label: 'SpO2', value: '91', unit: '%', abnormal: true }],
    alerts: ['Allergy: Penicillin'],
    historicalContext: ['asthma'],
  });
  expect(unsealedPayload.auditHash).toBe('UNSEALED-OFFLINE');
  expect((unsealedPayload.recordMeta as Record<string, unknown>).block_hash).toBeNull();
  expect((unsealedPayload.recordMeta as Record<string, unknown>).verification_status).toBe('UNVERIFIED');
});

test('split storage indexes metadata separately from compact clinical payload', async () => {
  await saveHistoryItem({
    id: 'ENC-99',
    title: 'Morphine 4 mg IV',
    time: '2026-12-16T10:00:00Z',
    status: 'local',
    transcript: 'Administered morphine 4 mg IV.',
    note: {
      resourceType: 'Bundle',
      encounterId: 'ENC-99',
      auditHash: 'hash99',
      entry: [],
      pdfDocument: { large: 'should-be-omitted-from-disk' },
    },
  });
  await saveHistoryItem({
    id: 'DRAFT-1',
    title: 'Pending draft',
    time: '2026-12-16T10:05:00Z',
    status: 'pending',
    transcript: 'Administered aspirin 324 mg PO.',
  });

  const index = await loadHistory();
  expect(index.length).toBe(2);
  expect(index[1].note).toBeUndefined();
  expect(index[1].hasNote).toBe(true);

  const pending = await countPendingDrafts();
  expect(pending).toBe(1);

  const loadedNote = await loadHistoryNote('ENC-99');
  expect(loadedNote?.encounterId).toBe('ENC-99');
  expect(loadedNote?.pdfDocument).toBeUndefined();
});

test('extractNote runs purely on-device with zero fetch calls and seals with SHA-256', async () => {
  const fetchSpy = jest.fn(() => {
    throw new Error('Network must never be called in standalone mode');
  });
  (globalThis as { fetch?: unknown }).fetch = fetchSpy;

  const transcript =
    'Administered oxygen supply at 4L per minute. Given paracetomal 650.';
  const note = await extractNote(transcript);

  expect(fetchSpy).not.toHaveBeenCalled();
  expect(note.sealScope).toBe('local');
  expect(note.auditHash).toMatch(/^[0-9a-f]{64}$/);
  expect(note.transcript).toBe(transcript);
  expect(note.entry).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        resource: 'Procedure',
        name: 'Oxygen supply',
        details: 'Flow rate: 4 L/min',
        status: 'PERFORMED',
      }),
      expect.objectContaining({
        resource: 'MedicationAdministration',
        drug: 'paracetamol',
        dosage: expect.objectContaining({ value: 650, unit: 'mg' }),
        status: 'ADMINISTERED',
      }),
    ]),
  );
  expect(note.warnings?.[0]).toContain('OFFLINE RULE-BASED EXTRACTION');
});

test('on-device oxygen extraction preserves non-performed statuses', async () => {
  const cases = [
    ['Oxygen therapy was not administered at 4 L/min.', 'NOT_ADMINISTERED'],
    ['Withheld oxygen therapy at 4 L/min.', 'WITHHELD'],
    ['Plan oxygen therapy at 4 L/min.', 'PLANNED'],
  ];

  for (const [transcript, expectedStatus] of cases) {
    const note = await extractNote(transcript);
    expect(note.entry[0]).toEqual(
      expect.objectContaining({
        resource: 'Procedure',
        status: expectedStatus,
      }),
    );
  }
});

test('server queue keeps pending without endpoint, retries same ID, removes only on confirm', async () => {
  const samplePayload = {
    resourceType: 'Bundle',
    encounterId: 'REC-1',
    auditHash: 'hash1',
    reviewStatus: 'APPROVED' as const,
    entry: [],
  };
  const fetchSpy = jest.fn();
  (globalThis as { fetch?: unknown }).fetch = fetchSpy;

  await clearServerQueue();
  await saveServerEndpoint('');
  await enqueueServerJson({
    id: 'REC-1',
    title: 'Morphine 4 mg IV',
    payload: samplePayload,
  });
  await enqueueServerJson({
    id: 'REC-1',
    title: 'Morphine 4 mg IV (updated)',
    payload: samplePayload,
  });

  // Without a configured server endpoint, record stays pending and fetch is never called.
  const noEndpointRes = await syncServerQueue();
  expect(noEndpointRes.skippedReason).toBe('no_endpoint');
  expect(fetchSpy).not.toHaveBeenCalled();

  const before = await loadServerQueueState();
  expect(before.pending).toHaveLength(1);
  expect(before.pending[0].id).toBe('REC-1');
  expect(before.pending[0].status).toBe('pending');
  expect(before.pending[0].title).toBe('Morphine 4 mg IV (updated)');
  expect(before.sentCount).toBe(0);

  // Configure endpoint: unconfirmed 200 response must keep record pending.
  await saveServerEndpoint('https://server.test/api/records');
  fetchSpy.mockResolvedValueOnce({
    ok: true,
    status: 200,
    json: async () => ({ saved: false }),
  });
  const unconfirmed = await syncServerQueue();
  expect(unconfirmed.confirmed).toBe(0);
  expect(unconfirmed.failed).toBe(1);
  expect(unconfirmed.state.pending).toHaveLength(1);
  expect(unconfirmed.state.pending[0].attempts).toBe(1);
  expect(unconfirmed.state.pending[0].id).toBe('REC-1');

  // Retry must reuse the exact same ID in Idempotency-Key & body, then remove on confirmation.
  fetchSpy.mockResolvedValueOnce({
    ok: true,
    status: 200,
    json: async () => ({ saved: true, id: 'REC-1' }),
  });
  const confirmed = await syncServerQueue();
  expect(confirmed.confirmed).toBe(1);
  expect(confirmed.state.pending).toHaveLength(0);
  expect(confirmed.state.sent).toHaveLength(1);
  expect(confirmed.state.sent[0].id).toBe('REC-1');
  expect(confirmed.state.sent[0].status).toBe('sent');
  expect(confirmed.state.sent[0].sentAt).toBeTruthy();
  expect(confirmed.state.sentCount).toBe(1);
  expect(confirmed.state.lastSyncedAt).toBeTruthy();

  const firstCallInit = fetchSpy.mock.calls[0][1] as { headers: Record<string, string>; body: string };
  const secondCallInit = fetchSpy.mock.calls[1][1] as { headers: Record<string, string>; body: string };
  expect(firstCallInit.headers['Idempotency-Key']).toBe('REC-1');
  expect(secondCallInit.headers['Idempotency-Key']).toBe('REC-1');
  expect(JSON.parse(firstCallInit.body).encounterId).toBe('REC-1');
  expect(JSON.parse(secondCallInit.body).encounterId).toBe('REC-1');

  // Saved PDF ref is persisted and reused by the same record ID.
  await savePdfRef({
    recordId: 'REC-1',
    cacheKey: 'LETTER||payload',
    fileName: 'REC-1.pdf',
    filePath: '/cache/REC-1.pdf',
    uri: 'file:///cache/REC-1.pdf',
    pageCount: 1,
    sizeBytes: 1234,
    durationMs: 25,
  });
  const loadedPdf = await loadSavedPdfRef('REC-1');
  expect(loadedPdf?.fileName).toBe('REC-1.pdf');
  expect(loadedPdf?.recordId).toBe('REC-1');
});

test('dispatchGeneratedJson keeps unapproved notes local and queues only approved revisions', async () => {
  await clearSyncOutbox();
  await dispatchGeneratedJson({
    note: {
      resourceType: 'Bundle',
      encounterId: 'REC-77',
      auditHash: 'h1',
      reviewStatus: 'PENDING',
      timestamp: '2026-12-22T01:00:00Z',
      entry: [],
    },
    title: 'Initial note',
    transcript: 'Given aspirin 324 mg PO.',
    status: 'local',
  });
  await dispatchGeneratedJson({
    note: {
      resourceType: 'Bundle',
      encounterId: 'REC-77#v2',
      auditHash: 'h2',
      reviewStatus: 'EDITED',
      timestamp: '2026-12-22T01:02:00Z',
      entry: [],
    },
    title: 'Edited note v2',
    transcript: 'Given aspirin 324 mg PO.',
    status: 'local',
    previousId: 'REC-77',
  });

  // Unapproved notes stay local only — never queued for hospital submission.
  const beforeApproval = await loadSyncOutboxSnapshot();
  expect(beforeApproval.entries).toHaveLength(0);
  expect(beforeApproval.activePendingCount).toBe(0);

  await dispatchGeneratedJson({
    note: {
      resourceType: 'Bundle',
      encounterId: 'REC-77#v3',
      auditHash: 'h3',
      reviewStatus: 'APPROVED',
      timestamp: '2026-12-22T01:05:00Z',
      entry: [],
    },
    title: 'Approved note v3',
    transcript: 'Given aspirin 324 mg PO.',
    status: 'local',
    previousId: 'REC-77#v2',
  });
  await dispatchGeneratedJson({
    note: {
      resourceType: 'Bundle',
      encounterId: 'REC-77#v4',
      auditHash: 'h4',
      reviewStatus: 'APPROVED',
      timestamp: '2026-12-22T01:06:00Z',
      entry: [],
    },
    title: 'Amended approved note v4',
    transcript: 'Given aspirin 324 mg PO.',
    status: 'local',
    previousId: 'REC-77#v3',
  });

  const history = await loadHistory();
  expect(history).toHaveLength(1);
  expect(history[0].id).toBe('REC-77#v4');
  expect(history[0].title).toBe('Amended approved note v4');
  expect(history[0].reviewStatus).toBe('APPROVED');

  const outbox = await loadSyncOutboxSnapshot();
  expect(outbox.activePendingCount).toBe(1);
  const active = outbox.entries.find(e => !e.supersededByQueueId);
  expect(active?.encounterId).toBe('REC-77#v4');
  expect(active?.revision).toBe(4);
});

test('offline reminder triggers only when offline > 2 min with unsent records', () => {
  const base = 1_000_000;
  const twoMin = 2 * 60_000;
  expect(getOfflineDurationMs(base, base + twoMin)).toBe(twoMin);
  // At exactly 2 minutes (not exceeded), do not notify.
  expect(
    shouldSendOfflineReminder({
      isOnline: false,
      lastConnectedTime: base,
      nowMs: base + twoMin,
      unsentCount: 1,
      cutoffMs: twoMin,
      alreadyNotified: false,
    }),
  ).toBe(false);
  // Past 2 minutes offline with an unsent record, send notification.
  expect(
    shouldSendOfflineReminder({
      isOnline: false,
      lastConnectedTime: base,
      nowMs: base + twoMin + 1_000,
      unsentCount: 1,
      cutoffMs: twoMin,
      alreadyNotified: false,
    }),
  ).toBe(true);
  // Empty queue never triggers a notification even past 2 minutes.
  expect(
    shouldSendOfflineReminder({
      isOnline: false,
      lastConnectedTime: base,
      nowMs: base + twoMin + 60_000,
      unsentCount: 0,
      cutoffMs: twoMin,
      alreadyNotified: false,
    }),
  ).toBe(false);
  // Never spam again during same offline episode.
  expect(
    shouldSendOfflineReminder({
      isOnline: false,
      lastConnectedTime: base,
      nowMs: base + twoMin + 60_000,
      unsentCount: 2,
      cutoffMs: twoMin,
      alreadyNotified: true,
    }),
  ).toBe(false);
  // Never notify when online or lastConnectedTime unknown.
  expect(
    shouldSendOfflineReminder({
      isOnline: true,
      lastConnectedTime: base,
      nowMs: base + twoMin + 60_000,
      unsentCount: 1,
      cutoffMs: twoMin,
      alreadyNotified: false,
    }),
  ).toBe(false);
  expect(
    shouldSendOfflineReminder({
      isOnline: false,
      lastConnectedTime: null,
      nowMs: base + twoMin + 60_000,
      unsentCount: 1,
      cutoffMs: twoMin,
      alreadyNotified: false,
    }),
  ).toBe(false);
});
