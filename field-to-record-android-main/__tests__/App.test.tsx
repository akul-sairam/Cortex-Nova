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
    SafeAreaView: ({ children, style }: { children: React.ReactNode; style?: unknown }) =>
      ReactActual.createElement(View, { style }, children),
    useSafeAreaInsets: () => insets,
    useSafeAreaFrame: () => frame,
  };
});

import App from '../App';
import { checkBackend, transcribeAudio } from '../src/api';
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
  const serialized = JSON.stringify(tree?.toJSON());
  expect(serialized).toContain('REC');
  expect(serialized).toContain('VIEW REC');
  expect(serialized).toContain('PROFILE');
  expect(serialized).toContain('MIC');
  expect(serialized).toContain('TEXT');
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
    ],
    warnings: ['MISSING_EVENT_TIME'],
  });
  expect(payload.documentId).toBe('ENC-42');
  expect(payload.statusTag).toBe('NEEDS REVIEW');
  expect(Array.isArray(payload.tables)).toBe(true);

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
    const res = await transcribeAudio('file:///data/user/0/com.fieldtorecord/files/test.mp4');
    expect(uploadMock).toHaveBeenCalledTimes(1);
    expect(res.silent).toBe(true);
    expect(res.text).toBe('');
  } finally {
    delete NativeModules.PdfExportModule;
  }
});
