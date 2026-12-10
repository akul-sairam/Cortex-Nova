/**
 * @format
 */

import React from 'react';
import ReactTestRenderer from 'react-test-renderer';
import {
  downloadResilientPdf,
  fetchHealth,
  processClinicalText,
} from '../src/api';
import { arrayBufferToBase64, isPdfMagicHeader } from '../src/native/emsPdf';
import { normalizeServerUrl } from '../src/storage';
import App from '../App';

jest.mock('@react-native-async-storage/async-storage', () => {
  const store: Record<string, string> = {};
  return {
    __esModule: true,
    default: {
      getItem: jest.fn(async (k: string) => store[k] ?? null),
      setItem: jest.fn(async (k: string, v: string) => {
        store[k] = v;
      }),
      removeItem: jest.fn(async (k: string) => {
        delete store[k];
      }),
    },
  };
});

jest.mock('react-native-nitro-sound', () => ({
  __esModule: true,
  AudioSourceAndroidType: { VOICE_RECOGNITION: 6 },
  OutputFormatAndroidType: { MPEG_4: 2 },
  AudioEncoderAndroidType: { AAC: 3 },
  default: {
    setSubscriptionDuration: jest.fn(),
    addRecordBackListener: jest.fn(),
    removeRecordBackListener: jest.fn(),
    addPlaybackEndListener: jest.fn(),
    removePlaybackEndListener: jest.fn(),
    startRecorder: jest.fn(async () => 'file:///tmp/test.mp4'),
    stopRecorder: jest.fn(async () => 'file:///tmp/test.mp4'),
    startPlayer: jest.fn(async () => ''),
    stopPlayer: jest.fn(async () => ''),
  },
}));

describe('MedicScribe EMS Android App', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('renders clinical EMS workspace without crashing', async () => {
    (globalThis as any).fetch = jest.fn(async () => ({
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      json: async () => ({
        status: 'online',
        mode: 'offline-edge',
        cpu_threads: 8,
        whisper_model: 'tiny.en',
        whisper_compute_type: 'int8',
        asr_engine: 'stt-engine (tiny.en int8)',
        vad_available: true,
        text_to_json_engine: 'field-to-record-nlp',
        llm_configured: false,
        ledger_block_height: 3,
        latest_block_hash: 'abc123',
        timestamp: '2026-12-09T12:00:00Z',
      }),
    }));

    let renderer: ReactTestRenderer.ReactTestRenderer | undefined;
    await ReactTestRenderer.act(async () => {
      renderer = ReactTestRenderer.create(<App />);
    });
    expect(renderer).toBeDefined();
    await ReactTestRenderer.act(async () => {
      renderer?.unmount();
    });
  });

  test('normalizes edge server URLs cleanly', () => {
    expect(normalizeServerUrl('192.168.1.50:8000/')).toBe('http://192.168.1.50:8000');
    expect(normalizeServerUrl('http://10.0.2.2:8000/')).toBe('http://10.0.2.2:8000');
    expect(normalizeServerUrl('')).toBe('http://127.0.0.1:8000');
  });

  test('validates PDF magic bytes and base64 conversion', () => {
    const validBytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e]).buffer;
    expect(isPdfMagicHeader(validBytes)).toBe(true);
    expect(arrayBufferToBase64(validBytes)).toBe('JVBERi0xLg==');

    const badBytes = new Uint8Array([0x7b, 0x22, 0x6f, 0x6b]).buffer;
    expect(isPdfMagicHeader(badBytes)).toBe(false);
  });

  test('downloadResilientPdf falls back to POST /api/generate-pdf when GET returns 404', async () => {
    const fakePdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]).buffer;
    const mockFetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 404,
        headers: { get: () => 'application/json' },
        json: async () => ({ detail: 'Not found' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: {
          get: (k: string) =>
            k.toLowerCase() === 'content-type'
              ? 'application/pdf'
              : k.toLowerCase() === 'x-audit-block-index'
              ? '7'
              : 'deadbeef',
        },
        arrayBuffer: async () => fakePdf,
      });
    (globalThis as any).fetch = mockFetch;

    const result = await downloadResilientPdf({
      encounterId: 'EMS-999',
      clinicalData: {
        patient: { call_sign_or_unit: 'Medic 4' },
        vitals: [],
        medications: [],
        procedures: [],
        narrative_summary: 'Test',
        flags_or_allergies: [],
      },
      auditBlock: {
        index: 7,
        timestamp: '2026-12-09T12:00:00Z',
        encounter_id: 'EMS-999',
        payload_hash: 'aa',
        prev_hash: 'bb',
        block_hash: 'cc',
        payload: {},
      },
      serverUrl: 'http://127.0.0.1:8000',
    });

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(result.method).toBe('post_fallback');
    expect(result.fileName).toBe('handover_EMS-999_7.pdf');
    expect(result.sizeBytes).toBe(6);
  });

  test('downloadResilientPdf falls back to POST /api/generate-pdf without an auditBlock', async () => {
    const fakePdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]).buffer;
    const mockFetch = jest
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 404,
        headers: { get: () => 'application/json' },
        json: async () => ({ detail: 'Not found' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        headers: {
          get: (k: string) =>
            k.toLowerCase() === 'content-type' ? 'application/pdf' : null,
        },
        arrayBuffer: async () => fakePdf,
      });
    (globalThis as any).fetch = mockFetch;

    const result = await downloadResilientPdf({
      encounterId: 'UNSAVED-1',
      clinicalData: {
        patient: { call_sign_or_unit: 'Medic 4' },
        vitals: [],
        medications: [],
        procedures: [],
        narrative_summary: 'Unsaved encounter test',
        flags_or_allergies: [],
      },
      auditBlock: null,
      fhirBundleId: 'bundle-unsaved-1',
      transcript: 'Patient report',
      serverUrl: 'http://127.0.0.1:8000',
    });

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(result.method).toBe('post_fallback');
    expect(result.fileName).toBe('handover_UNSAVED-1_0.pdf');
  });

  test('fetchHealth and processClinicalText talk to FastAPI endpoints', async () => {
    const mockFetch = jest.fn(async (url: string) => {
      if (url.endsWith('/api/health')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ status: 'online', whisper_model: 'tiny.en' }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          encounter_id: 'EMS-1',
          transcript: 'Gave 324 mg aspirin',
          clinical_data: { patient: {}, vitals: [], medications: [], procedures: [], narrative_summary: '', flags_or_allergies: [] },
          processing_time_ms: 12,
        }),
      };
    });
    (globalThis as any).fetch = mockFetch;

    const h = await fetchHealth('http://127.0.0.1:8000');
    expect(h.status).toBe('online');

    const res = await processClinicalText('Gave 324 mg aspirin', null, 'Medic 4', 'http://127.0.0.1:8000');
    expect(res.encounter_id).toBe('EMS-1');
  });
});
