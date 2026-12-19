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
import { checkBackend, extractNote, transcribeAudio } from '../src/api';
import { connectLiveTranscription } from '../src/liveTranscription';
import { NativeModules } from 'react-native';
import {
  countPendingDrafts,
  loadHistory,
  loadHistoryNote,
  saveHistoryItem,
} from '../src/storage';
import { buildPdfJsonFromNote } from '../src/utils/pdfPayload';

beforeEach(() => {
  jest.useFakeTimers();
  for (const key of Object.keys(mockStore)) {
    delete mockStore[key];
  }
  (globalThis as { fetch?: unknown }).fetch = jest.fn().mockResolvedValue({
    ok: true,
    json: async () => ({
      status: 'ok',
      offline: true,
      asr_model: 'base.en',
      stt_ready: true,
      nlp_ready: true,
      ner_enabled: false,
      ledger_blocks: 0,
    }),
  });
});

afterEach(() => {
  jest.useRealTimers();
});

test('renders main 3-tab layout cleanly', async () => {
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
  expect(serialized).toContain('RECORD');
  expect(serialized).toContain('HISTORY');
  expect(serialized).toContain('PROFILE');
  expect(serialized).toContain('TAP TO RECORD');
  expect(serialized).toContain('TYPED NOTES');
  expect(serialized).toContain('EXTRACT JSON');
  await ReactTestRenderer.act(async () => {
    tree?.unmount();
  });
});

test('buildPdfJsonFromNote produces JsonToPdfMapper schema fallback', () => {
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
    warnings: ['MISSING_EVENT_TIME'],
  });
  expect(payload.documentId).toBe('ENC-42');
  expect(payload.statusTag).toBe('NEEDS REVIEW');
  expect(Array.isArray(payload.tables)).toBe(true);
  const tables = payload.tables as Array<{ title: string; rows: string[][] }>;
  const procedureTable = tables.find(table => table.title === 'Procedures');
  expect(procedureTable?.rows[0][3]).toBe('Flow rate: 4 L/min');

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
    status: 'verified',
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

test('checkBackend probes local endpoints concurrently and caches responsive URL', async () => {
  (globalThis as { fetch?: unknown }).fetch = jest.fn(async (url: string) => {
    if (url.startsWith('http://10.0.2.2:8000')) {
      throw new Error('emulator unreachable');
    }
    return {
      ok: true,
      json: async () => ({
        status: 'ok',
        offline: true,
        asr_model: 'base.en',
        stt_ready: true,
        nlp_ready: true,
        ner_enabled: false,
        ledger_blocks: 0,
      }),
    };
  });

  const health = await checkBackend();
  expect(health?.status).toBe('ok');
  expect(mockStore['edge-server-url-v1']).toBe('http://127.0.0.1:8000');
});

test('extractNote extracts supported medication and oxygen events when offline', async () => {
  (globalThis as { fetch?: unknown }).fetch = jest.fn().mockRejectedValue(
    new Error('Network request failed'),
  );

  const transcript =
    'Administered oxygen supply at 4L per minute. Given paracetomal 650.';
  const note = await extractNote(transcript);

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

test('offline oxygen extraction preserves non-performed statuses', async () => {
  (globalThis as { fetch?: unknown }).fetch = jest.fn().mockRejectedValue(
    new Error('Network request failed'),
  );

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

test('transcribeAudio uses native PdfExportModule multipart upload when present', async () => {
  const uploadMock = jest.fn().mockResolvedValue({
    status: 200,
    body: JSON.stringify({
      text: '',
      silent: true,
      rms: 0.0004,
      peak: 0.004,
    }),
  });
  NativeModules.PdfExportModule = {
    uploadMultipartFile: uploadMock,
  };
  try {
    const res = await transcribeAudio(
      'file:///data/user/0/com.fieldtorecord/files/test.mp4',
    );
    expect(uploadMock).toHaveBeenCalledTimes(1);
    expect(res.silent).toBe(true);
    expect(res.text).toBe('');
  } finally {
    delete NativeModules.PdfExportModule;
  }
});

test('live transcription streams PCM and resolves the finalized transcript', async () => {
  const sent: Array<string | ArrayBuffer> = [];
  const sockets: MockWebSocket[] = [];
  class MockWebSocket {
    static OPEN = 1;
    readyState = MockWebSocket.OPEN;
    onmessage: ((event: { data: string }) => void) | null = null;
    onerror: (() => void) | null = null;
    onclose: (() => void) | null = null;
    constructor(_url: string) {
      sockets.push(this);
    }
    send(data: string | ArrayBuffer) {
      sent.push(data);
    }
    close() {
      this.readyState = 3;
      this.onclose?.();
    }
  }

  const originalWebSocket = globalThis.WebSocket;
  globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;
  try {
    const transcriptEvents: Array<{ type: string; text: string }> = [];
    const connected = connectLiveTranscription(
      event => transcriptEvents.push({ type: event.type, text: event.text }),
      message => {
        throw new Error(message);
      },
    );
    for (let attempt = 0; attempt < 10 && sockets.length === 0; attempt += 1) {
      await Promise.resolve();
    }
    const socket = sockets[0];
    if (!socket) {
      throw new Error('WebSocket was not created');
    }
    socket.onmessage?.({ data: JSON.stringify({ type: 'ready' }) });
    const session = await connected;
    expect(sent[0]).toBe(JSON.stringify({ type: 'start' }));

    session.sendPcmBase64('AQIDBA==');
    expect(Array.from(new Uint8Array(sent[1] as ArrayBuffer))).toEqual([
      1, 2, 3, 4,
    ]);
    socket.onmessage?.({
      data: JSON.stringify({ type: 'partial', utterance_id: 1, text: 'Hello' }),
    });
    expect(transcriptEvents).toEqual([{ type: 'partial', text: 'Hello' }]);

    const finished = session.finish();
    expect(sent[2]).toBe(JSON.stringify({ type: 'stop' }));
    socket.onmessage?.({
      data: JSON.stringify({ type: 'completed', transcript: 'Hello there.' }),
    });
    await expect(finished).resolves.toBe('Hello there.');
  } finally {
    globalThis.WebSocket = originalWebSocket;
  }
});
