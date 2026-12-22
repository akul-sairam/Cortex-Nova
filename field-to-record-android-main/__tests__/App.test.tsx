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

import App from '../App';
import { extractNote } from '../src/api';
import {
  countPendingDrafts,
  loadHistory,
  loadHistoryNote,
  saveHistoryItem,
} from '../src/storage';
import { buildPdfJsonFromNote } from '../src/utils/pdfPayload';
import {
  clearServerQueue,
  enqueueServerJson,
  loadServerQueueState,
  saveServerEndpoint,
  syncServerQueue,
} from '../src/serverQueue';
import { dispatchGeneratedJson } from '../src/jsonPipeline';
import { loadSavedPdfRef, savePdfRef } from '../src/storage';
import {
  getOfflineDurationMs,
  shouldSendOfflineReminder,
} from '../src/utils/offlineReminder';

beforeEach(() => {
  jest.useFakeTimers();
  for (const key of Object.keys(mockStore)) {
    delete mockStore[key];
  }
});

afterEach(() => {
  jest.useRealTimers();
});

test('renders standalone Cortex Nova 3-tab layout cleanly', async () => {
  let tree: ReactTestRenderer.ReactTestRenderer | undefined;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<App />);
  });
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
  const textParts: string[] = [];
  collectText(tree?.toJSON() ?? null, textParts);
  const serialized = textParts.join(' ');
  expect(serialized).toContain('CORTEX NOVA');
  expect(serialized).toMatch(/ONLINE|OFFLINE/);
  expect(serialized).toContain('Last:');
  expect(serialized).toContain('RECORD');
  expect(serialized).toContain('HISTORY');
  expect(serialized).toContain('QUEUE');
  expect(serialized).toContain('PROFILE');
  expect(serialized).toContain('TAP TO RECORD');
  expect(serialized).toContain('TYPED NOTES');
  expect(serialized).toContain('EXTRACT JSON');
  expect(serialized).not.toContain('DEMO');
  expect(serialized).not.toContain('SAMPLE');
  await ReactTestRenderer.act(async () => {
    tree?.unmount();
  });
});

test('buildPdfJsonFromNote produces Cortex Nova JsonToPdfMapper schema with vital trends', () => {
  const payload = buildPdfJsonFromNote({
    resourceType: 'Bundle',
    encounterId: 'ENC-42',
    unit: 'Medic 4',
    clinician: 'R. Diaz',
    auditHash: 'abc123',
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
  expect(payload.documentTitle).toBe('Cortex Nova · Emergency Handover');
  expect(payload.documentId).toBe('ENC-42');
  expect(payload.statusTag).toBe('NEEDS REVIEW');
  const tables = payload.tables as Array<{ title: string; rows: string[][] }>;
  const procedureTable = tables.find(table => table.title === 'Procedures');
  expect(procedureTable?.rows[0][3]).toBe('Flow rate: 4 L/min');
  const vitalTable = tables.find(table => table.title === 'Vital Signs');
  expect(vitalTable?.rows[1][1]).toContain('↓');

  const unsealedPayload = buildPdfJsonFromNote({
    resourceType: 'Bundle',
    encounterId: 'DRAFT-1',
    auditHash: '',
    entry: [],
    vitals: [{ label: 'SpO2', value: '91', unit: '%', abnormal: true }],
    alerts: ['Allergy: Penicillin'],
    historicalContext: ['asthma'],
  });
  expect(unsealedPayload.statusTag).toBe('PROVISIONAL / ALERT');
  expect(unsealedPayload.statusSeverity).toBe('CRITICAL');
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

test('dispatchGeneratedJson deduplicates History amendments and queues same root ID', async () => {
  await clearServerQueue();
  await dispatchGeneratedJson({
    note: {
      resourceType: 'Bundle',
      encounterId: 'REC-77',
      auditHash: 'h1',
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
      timestamp: '2026-12-22T01:05:00Z',
      entry: [],
    },
    title: 'Amended note v2',
    transcript: 'Given aspirin 324 mg PO.',
    status: 'local',
    previousId: 'REC-77',
  });

  const history = await loadHistory();
  expect(history).toHaveLength(1);
  expect(history[0].id).toBe('REC-77#v2');
  expect(history[0].title).toBe('Amended note v2');

  const queue = await loadServerQueueState();
  expect(queue.pending).toHaveLength(1);
  expect(queue.pending[0].id).toBe('REC-77');
  expect(queue.pending[0].title).toBe('Amended note v2');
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
