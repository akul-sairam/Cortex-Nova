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
    startRecorder: jest.fn(async () => ''),
    stopRecorder: jest.fn(async () => ''),
    startPlayer: jest.fn(async () => ''),
    stopPlayer: jest.fn(async () => ''),
    addPlaybackEndListener: jest.fn(),
    removePlayBackListener: jest.fn(),
    removePlaybackEndListener: jest.fn(),
  },
}));

jest.mock('react-native-safe-area-context', () => {
  const ReactActual = require('react');
  const { View } = require('react-native');
  const insets = { top: 0, right: 0, bottom: 0, left: 0 };
  return {
    useSafeAreaInsets: () => insets,
    SafeAreaView: ({ children }: { children: React.ReactNode }) =>
      ReactActual.createElement(View, null, children),
  };
});

import { extractNote } from '../src/features/clinical-note/services/api';
import { extractOfflineNoteData } from '../src/features/clinical-note/nlp/offlineExtraction';
import { LiveHospitalClient } from '../src/features/sync/services/hospitalClient';
import { DEFAULT_SERVER_API_BASE_URL } from '../src/core/config/hospitalConfig';
import { buildPdfJsonFromNote } from '../src/features/export/utils/pdfPayload';
import NoteScreen from '../src/features/clinical-note/screens/NoteScreen';
import type { NoteEntry } from '../src/core/types/types';

type MedEntry = Extract<NoteEntry, { resource: 'MedicationAdministration' }>;

function medsOf(text: string): MedEntry[] {
  return extractOfflineNoteData(text).entry.filter(
    (e): e is MedEntry => e.resource === 'MedicationAdministration',
  );
}

beforeEach(() => {
  for (const key of Object.keys(mockStore)) {
    delete mockStore[key];
  }
  jest.restoreAllMocks();
});

test('extracts exact name, dosage, route, and timing across required clinical dictation phrases', () => {
  // 1. Dolo 650 orally 15 minutes ago
  const dolo = medsOf('Dolo 650 orally 15 minutes ago');
  expect(dolo).toHaveLength(1);
  expect(dolo[0]).toMatchObject({
    drug: 'paracetamol',
    brandName: 'Dolo',
    spokenPhrase: 'Dolo 650',
    dose: '650 mg',
    unit: 'mg',
    route: 'PO',
    dosage: { value: 650, unit: 'mg', route: 'PO' },
  });
  expect(dolo[0].effectiveTime).toContain('15 minutes ago');

  // 2. Asthalin 2.5 milligrams nebulized 5 minutes ago
  const asthalin = medsOf('Asthalin 2.5 milligrams nebulized 5 minutes ago');
  expect(asthalin).toHaveLength(1);
  expect(asthalin[0]).toMatchObject({
    drug: 'salbutamol',
    brandName: 'Asthalin',
    dose: '2.5 mg',
    unit: 'mg',
    route: 'Nebulized',
    dosage: { value: 2.5, unit: 'mg', route: 'Nebulized' },
  });
  expect(asthalin[0].effectiveTime).toContain('5 minutes ago');

  // 3. Duolin nebulized 2 minutes ago
  const duolin = medsOf('Duolin nebulized 2 minutes ago');
  expect(duolin).toHaveLength(2);
  expect(duolin.map(m => [m.drug, m.route, m.dosage.route])).toEqual([
    ['ipratropium bromide', 'Nebulized', 'Nebulized'],
    ['levosalbutamol', 'Nebulized', 'Nebulized'],
  ]);
  expect(duolin[0].effectiveTime).toContain('2 minutes ago');

  // 4. Sorbitrate 5 milligrams sublingual 5 minutes ago
  const sorbitrate = medsOf('Sorbitrate 5 milligrams sublingual 5 minutes ago');
  expect(sorbitrate).toHaveLength(1);
  expect(sorbitrate[0]).toMatchObject({
    drug: 'isosorbide dinitrate',
    brandName: 'Sorbitrate',
    dose: '5 mg',
    unit: 'mg',
    route: 'SL',
    dosage: { value: 5, unit: 'mg', route: 'SL' },
  });
  expect(sorbitrate[0].effectiveTime).toContain('5 minutes ago');

  // 5. Ondansetron 4 milligrams IV 2 minutes ago
  const ond = medsOf('Ondansetron 4 milligrams IV 2 minutes ago');
  expect(ond).toHaveLength(1);
  expect(ond[0]).toMatchObject({
    drug: 'ondansetron',
    dose: '4 mg',
    unit: 'mg',
    route: 'IV',
    dosage: { value: 4, unit: 'mg', route: 'IV' },
  });
  expect(ond[0].effectiveTime).toContain('2 minutes ago');

  // 6. Augmentin 625 orally
  const aug = medsOf('Augmentin 625 orally');
  expect(aug).toHaveLength(2);
  expect(aug.map(m => [m.drug, m.dose, m.route])).toEqual([
    ['amoxicillin', '500 mg', 'PO'],
    ['clavulanic acid', '125 mg', 'PO'],
  ]);

  // 7. Thyroxine 50 micrograms daily (home med)
  const thyData = extractOfflineNoteData('Thyroxine 50 micrograms daily');
  const thyEntry = thyData.entry.filter(
    (e): e is MedEntry => e.resource === 'MedicationAdministration',
  );
  expect(thyEntry[0]).toMatchObject({
    drug: 'levothyroxine',
    dose: '50 mcg',
    unit: 'mcg',
    frequency: 'daily',
    status: 'HOME_MED',
    dosage: { value: 50, unit: 'mcg', route: 'UNSPECIFIED' },
  });
  expect(thyData.homeMedications[0]).toMatchObject({
    drug: 'levothyroxine',
    dose: '50 mcg',
    frequency: 'daily',
  });

  // 8. IV Ondansetron 4mg (route before drug + unspaced unit)
  const ivFirst = medsOf('IV Ondansetron 4mg');
  expect(ivFirst).toHaveLength(1);
  expect(ivFirst[0]).toMatchObject({
    drug: 'ondansetron',
    dose: '4 mg',
    route: 'IV',
    dosage: { value: 4, unit: 'mg', route: 'IV' },
  });

  // 9. Multi-drug isolation (zero cross-bleed of doses or routes)
  const multi = medsOf('Asthalin 2.5 mg nebulized, Duolin nebulized, and Dolo 650 orally');
  expect(multi.map(m => [m.drug, m.dose, m.route])).toEqual([
    ['salbutamol', '2.5 mg', 'Nebulized'],
    ['ipratropium bromide', null, 'Nebulized'],
    ['levosalbutamol', null, 'Nebulized'],
    ['paracetamol', '650 mg', 'PO'],
  ]);
});

test('handles dotted/spaced routes, single-digit bare brand strength, ecosprin 75, and oxygen delivery route', () => {
  expect(medsOf('I.V. Ondansetron 4mg')[0]).toMatchObject({
    drug: 'ondansetron',
    dose: '4 mg',
    route: 'IV',
  });
  expect(medsOf('P.O. Calpol 650')[0]).toMatchObject({
    drug: 'paracetamol',
    dose: '650 mg',
    route: 'PO',
  });
  expect(medsOf('Sorbitrate 5 sub lingual')[0]).toMatchObject({
    drug: 'isosorbide dinitrate',
    dose: '5 mg',
    route: 'SL',
  });
  expect(medsOf('Ecosprin 75 by mouth')[0]).toMatchObject({
    drug: 'aspirin',
    dose: '75 mg',
    route: 'PO',
  });

  const nebData = extractOfflineNoteData('Asthalin 2.5 mg via nebulizer');
  expect(nebData.entry.filter(e => e.resource === 'MedicationAdministration')[0]).toMatchObject({
    drug: 'salbutamol',
    dose: '2.5 mg',
    route: 'Nebulized',
  });
  expect(nebData.entry.filter(e => e.resource === 'Procedure')).toHaveLength(0);

  const o2Data = extractOfflineNoteData('Oxygen 4 liters per minute via face mask');
  const o2Procs = o2Data.entry.filter(e => e.resource === 'Procedure');
  expect(o2Procs).toHaveLength(1);
  expect(o2Procs[0].resource === 'Procedure' && o2Procs[0].details).toContain('4 L/min');
  expect(o2Procs[0].resource === 'Procedure' && o2Procs[0].details).toContain('Face Mask');
});

test('dosage and route survive through NoteScreen, pdfPayload, and outgoing records/ingest JSON', async () => {
  const note = await extractNote('Dolo 650 orally 15 minutes ago', 'ENC-DR-1');

  // 1. pdfPayload preserves dosage, dose, unit, route, timing
  const pdf = buildPdfJsonFromNote(note, note.transcript, true);
  const pdfMed = (pdf.entry as MedEntry[])[0];
  expect(pdfMed).toMatchObject({
    drug: 'paracetamol',
    dose: '650 mg',
    unit: 'mg',
    route: 'PO',
    dosage: { value: 650, unit: 'mg', route: 'PO' },
  });

  // 2. LiveHospitalClient POST /records/ingest sends exact fields verbatim
  const fetchSpy = jest.fn().mockResolvedValueOnce({
    ok: true,
    status: 201,
    json: async () => ({ record_id: 'SRV-1' }),
  });
  (globalThis as { fetch?: unknown }).fetch = fetchSpy;
  const live = new LiveHospitalClient(DEFAULT_SERVER_API_BASE_URL);
  const ingestRes = await live.ingestRecord({
    payload: note,
    accessToken: 'TOK-1',
    idempotencyKey: 'KEY-1',
  });
  expect(ingestRes.outcome).toBe('CREATED');
  const sentBody = JSON.parse(fetchSpy.mock.calls[0][1].body as string);
  expect(sentBody.entry[0]).toMatchObject({
    drug: 'paracetamol',
    dose: '650 mg',
    unit: 'mg',
    route: 'PO',
    dosage: { value: 650, unit: 'mg', route: 'PO' },
  });

  // 3. NoteScreen renders dosage (650 mg) and route (PO)
  let tree: ReactTestRenderer.ReactTestRenderer | undefined;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <NoteScreen
        navigation={{ navigate: jest.fn(), popToTop: jest.fn() } as never}
        route={{
          key: 'Note-1',
          name: 'Note',
          params: {
            transcript: note.transcript || '',
            savedNote: note,
            verificationValid: true,
          },
        }}
      />,
    );
  });
  const serialized = JSON.stringify(tree?.toJSON());
  expect(serialized).toContain('paracetamol');
  expect(serialized).toContain('650 mg');
  expect(serialized).toContain('PO');
  await ReactTestRenderer.act(async () => {
    tree?.unmount();
  });
});
