import React from 'react';
import { Alert, TextInput, TouchableOpacity } from 'react-native';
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

jest.mock('../src/core/native/PdfExport', () => ({
  PdfExport: {
    encryptSensitiveText: jest.fn(async (plain: string) => `CNENC1:mock:${plain}`),
    decryptSensitiveText: jest.fn(async (env: string) => env.replace(/^CNENC1:mock:/, '')),
    confirmDeviceCredential: jest.fn(async () => true),
  },
}));

import { extractNote } from '../src/features/clinical-note/services/api';
import { extractOfflineNoteData } from '../src/features/clinical-note/nlp/offlineExtraction';
import { loadHistoryNote } from '../src/core/storage/storage';
import { LiveHospitalClient } from '../src/features/sync/services/hospitalClient';
import { DEFAULT_SERVER_API_BASE_URL } from '../src/core/config/hospitalConfig';
import { buildPdfJsonFromNote } from '../src/features/export/utils/pdfPayload';
import NoteScreen, { validateHandoverNote } from '../src/features/clinical-note/screens/NoteScreen';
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

const STEMI_PASSAGE =
  'Unit Alpha 4 handing over a 59-year-old male with sudden crushing central chest pain radiating to his left arm and jaw, started about 25 minutes ago at home. ' +
  'Patient is sweating and reports mild nausea. ' +
  'Known history of hypertension and type 2 diabetes, taking Metformin 500 milligrams twice daily and Ecosprin 75 daily. ' +
  'Documented allergy to Penicillin. ' +
  'Patient denies loss of consciousness, no vomiting, and no recent bleeding or head injury. ' +
  'Initial vitals: blood pressure 138 over 88, heart rate 108, respiratory rate 22, SpO2 92 percent on room air, GCS 15, and blood glucose 192. ' +
  'Established an 18-gauge IV in the left antecubital vein successfully on the first attempt and completed a 12-lead ECG showing ST elevation. ' +
  'Started oxygen at 2 liters per minute via nasal cannula. ' +
  'Gave Aspirin 325 milligrams chewed orally 12 minutes ago, Sorbitrate 5 milligrams sublingual 6 minutes ago, and Ondansetron 4 milligrams IV 3 minutes ago for nausea.';

test('extracts exact STEMI handover medications, oxygen flow rate/route, and ASR variants cleanly', () => {
  const data = extractOfflineNoteData(STEMI_PASSAGE);
  const meds = data.entry.filter(
    (e): e is MedEntry => e.resource === 'MedicationAdministration',
  );
  expect(meds).toHaveLength(5);

  const findMed = (drug: string, status: string) =>
    meds.find(m => m.drug === drug && m.status === status);

  expect(findMed('metformin', 'HOME_MED')).toMatchObject({
    dose: '500 mg',
    unit: 'mg',
    dosage: { value: 500, unit: 'mg', route: 'UNSPECIFIED' },
    effectiveTime: 'twice daily',
    warnings: [],
  });
  expect(findMed('aspirin', 'HOME_MED')).toMatchObject({
    brandName: 'Ecosprin',
    spokenPhrase: 'Ecosprin 75',
    dose: '75 mg',
    unit: 'mg',
    dosage: { value: 75, unit: 'mg', route: 'UNSPECIFIED' },
    effectiveTime: 'daily',
    warnings: [],
  });
  expect(findMed('aspirin', 'ADMINISTERED')).toMatchObject({
    dose: '325 mg',
    unit: 'mg',
    route: 'PO',
    dosage: { value: 325, unit: 'mg', route: 'PO' },
    warnings: [],
  });
  expect(findMed('aspirin', 'ADMINISTERED')?.effectiveTime).toContain('12 minutes ago');

  expect(findMed('isosorbide dinitrate', 'ADMINISTERED')).toMatchObject({
    brandName: 'Sorbitrate',
    dose: '5 mg',
    unit: 'mg',
    route: 'SL',
    dosage: { value: 5, unit: 'mg', route: 'SL' },
    warnings: [],
  });
  expect(findMed('isosorbide dinitrate', 'ADMINISTERED')?.effectiveTime).toContain('6 minutes ago');

  expect(findMed('ondansetron', 'ADMINISTERED')).toMatchObject({
    dose: '4 mg',
    unit: 'mg',
    route: 'IV',
    dosage: { value: 4, unit: 'mg', route: 'IV' },
    reason: 'nausea',
    warnings: [],
  });
  expect(findMed('ondansetron', 'ADMINISTERED')?.effectiveTime).toContain('3 minutes ago');

  // No phantom duplicate dose:null home med from historicalContext
  expect(data.homeMedications).toHaveLength(2);
  expect(data.homeMedications.map(hm => [hm.drug, hm.dose])).toEqual([
    ['metformin', '500 mg'],
    ['aspirin', '75 mg'],
  ]);

  // Oxygen flow rate & delivery route extracted without false missing flow-rate warning
  const oxygen = data.entry.find(
    e => e.resource === 'Procedure' && e.name.toLowerCase() === 'oxygen',
  );
  expect(oxygen?.resource === 'Procedure' && oxygen.details).toBe(
    'Flow rate: 2 L/min · Route: Nasal Cannula',
  );
  expect(oxygen?.warnings).not.toContain('MISSING_OXYGEN_FLOW_RATE');
  expect(data.warnings).not.toContain('MISSING_OXYGEN_FLOW_RATE');
  expect(data.warnings).not.toContain('MISSING_DOSE');
  expect(data.warnings).not.toContain('MISSING_ROUTE');

  // HOME_MED without spoken route does not fail handover validation
  const validation = validateHandoverNote({
    resourceType: 'Bundle',
    auditHash: 'abc',
    patient: { name: 'Test Patient', patient_id: 'PT-1', sex: 'male' },
    entry: data.entry,
  });
  expect(validation.valid).toBe(true);

  // ASR variants: number words, punctuation, spaced routes, bare oxygen liters
  expect(medsOf('Aspirin 325mg chewed orally 12 minutes ago')[0]).toMatchObject({
    drug: 'aspirin',
    dose: '325 mg',
    route: 'PO',
  });
  expect(medsOf('Aspirin 325, mg chewed orally 12 minutes ago')[0]).toMatchObject({
    drug: 'aspirin',
    dose: '325 mg',
    route: 'PO',
  });
  expect(medsOf('Aspirin three hundred twenty five milligrams chewed orally')[0]).toMatchObject({
    drug: 'aspirin',
    dose: '325 mg',
    route: 'PO',
  });
  expect(medsOf('Sorbitrate five milligrams sub lingual 6 minutes ago')[0]).toMatchObject({
    drug: 'isosorbide dinitrate',
    dose: '5 mg',
    route: 'SL',
  });
  expect(medsOf('Ondansetron four milligrams IV 3 minutes ago')[0]).toMatchObject({
    drug: 'ondansetron',
    dose: '4 mg',
    route: 'IV',
  });
  expect(medsOf('Metformin 500 milligram twice daily')[0]).toMatchObject({
    drug: 'metformin',
    dose: '500 mg',
    status: 'HOME_MED',
    warnings: [],
  });
  expect(medsOf('Ecosprin 75 daily')[0]).toMatchObject({
    drug: 'aspirin',
    dose: '75 mg',
    status: 'HOME_MED',
    warnings: [],
  });
  expect(medsOf('Ecosprin seventy five daily')[0]).toMatchObject({
    drug: 'aspirin',
    dose: '75 mg',
    status: 'HOME_MED',
    warnings: [],
  });

  const o2Words = extractOfflineNoteData('Started oxygen at two liters per minute via nasal cannula');
  expect(
    o2Words.entry.find(e => e.resource === 'Procedure' && e.name.toLowerCase() === 'oxygen'),
  ).toMatchObject({
    details: 'Flow rate: 2 L/min · Route: Nasal Cannula',
  });
  const o2Bare = extractOfflineNoteData('oxygen at 2L');
  expect(
    o2Bare.entry.find(e => e.resource === 'Procedure' && e.name.toLowerCase() === 'oxygen'),
  ).toMatchObject({
    details: 'Flow rate: 2 L/min',
  });
  const o2Nrb = extractOfflineNoteData('Started oxygen at 15 LPM via non-rebreather mask');
  expect(
    o2Nrb.entry.find(e => e.resource === 'Procedure' && e.name.toLowerCase() === 'oxygen'),
  ).toMatchObject({
    details: 'Flow rate: 15 L/min · Route: Non-Rebreather Mask',
  });
  // Fluid 2 L normal saline must not emit a bogus Oxygen procedure
  expect(
    extractOfflineNoteData('Patient given 2 L normal saline').entry.filter(
      e => e.resource === 'Procedure',
    ),
  ).toHaveLength(0);
});

test('NoteScreen Edit Mode binds STEMI doses and routes and Save Changes preserves them through pdfPayload and /records/ingest', async () => {
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const note = await extractNote(STEMI_PASSAGE, 'ENC-STEMI-1');

  let tree: ReactTestRenderer.ReactTestRenderer | undefined;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <NoteScreen
        navigation={{ navigate: jest.fn(), popToTop: jest.fn() } as never}
        route={{
          key: 'Note-STEMI',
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

  // Open Edit Mode
  const editButton = tree!.root
    .findAllByType(TouchableOpacity)
    .find(btn => btn.props.accessibilityLabel === 'Edit note');
  expect(editButton).toBeDefined();
  await ReactTestRenderer.act(async () => {
    editButton!.props.onPress();
  });

  const inputByLabel = (label: string) =>
    tree!.root
      .findAllByType(TextInput)
      .find(inp => inp.props.accessibilityLabel === label);

  // Entry indices in note.entry: 0=metformin, 1=aspirin(75), 2=ECG, 3=Oxygen, 4=aspirin(325), 5=sorbitrate(5), 6=ondansetron(4)
  expect(inputByLabel('Medication 1 dose')?.props.value).toBe('500');
  expect(inputByLabel('Medication 1 unit')?.props.value).toBe('mg');
  expect(inputByLabel('Medication 1 route')?.props.value).toBe('');

  expect(inputByLabel('Medication 2 dose')?.props.value).toBe('75');
  expect(inputByLabel('Medication 2 unit')?.props.value).toBe('mg');
  expect(inputByLabel('Medication 2 route')?.props.value).toBe('');

  expect(inputByLabel('Medication 5 dose')?.props.value).toBe('325');
  expect(inputByLabel('Medication 5 unit')?.props.value).toBe('mg');
  expect(inputByLabel('Medication 5 route')?.props.value).toBe('PO');

  expect(inputByLabel('Medication 6 dose')?.props.value).toBe('5');
  expect(inputByLabel('Medication 6 unit')?.props.value).toBe('mg');
  expect(inputByLabel('Medication 6 route')?.props.value).toBe('SL');

  expect(inputByLabel('Medication 7 dose')?.props.value).toBe('4');
  expect(inputByLabel('Medication 7 unit')?.props.value).toBe('mg');
  expect(inputByLabel('Medication 7 route')?.props.value).toBe('IV');

  // Save Changes and verify persisted note -> pdfPayload -> LiveHospitalClient POST /records/ingest
  const saveButton = tree!.root
    .findAllByType(TouchableOpacity)
    .find(btn => btn.props.accessibilityLabel === 'Save Changes');
  expect(saveButton).toBeDefined();
  await ReactTestRenderer.act(async () => {
    await saveButton!.props.onPress();
  });

  const saved = await loadHistoryNote('ENC-STEMI-1#v2');
  expect(saved).not.toBeNull();
  const savedMeds = saved!.entry.filter(
    (e): e is MedEntry => e.resource === 'MedicationAdministration',
  );
  expect(savedMeds.map(m => [m.drug, m.dose, m.dosage.value, m.dosage.route])).toEqual([
    ['metformin', '500 mg', 500, 'UNSPECIFIED'],
    ['aspirin', '75 mg', 75, 'UNSPECIFIED'],
    ['aspirin', '325 mg', 325, 'PO'],
    ['isosorbide dinitrate', '5 mg', 5, 'SL'],
    ['ondansetron', '4 mg', 4, 'IV'],
  ]);
  expect(saved!.warnings).not.toContain('MISSING_DOSE');
  expect(saved!.warnings).not.toContain('MISSING_ROUTE');
  expect(saved!.warnings).not.toContain('MISSING_OXYGEN_FLOW_RATE');

  // Verify pdfPayload carries all 5 meds + oxygen verbatim
  const pdf = buildPdfJsonFromNote(saved!, saved!.transcript, true);
  const pdfMeds = (pdf.entry as NoteEntry[]).filter(
    (e): e is MedEntry => e.resource === 'MedicationAdministration',
  );
  expect(pdfMeds.map(m => [m.drug, m.dose, m.dosage.route])).toEqual([
    ['metformin', '500 mg', 'UNSPECIFIED'],
    ['aspirin', '75 mg', 'UNSPECIFIED'],
    ['aspirin', '325 mg', 'PO'],
    ['isosorbide dinitrate', '5 mg', 'SL'],
    ['ondansetron', '4 mg', 'IV'],
  ]);
  const pdfO2 = (pdf.entry as NoteEntry[]).find(
    e => e.resource === 'Procedure' && e.name.toLowerCase() === 'oxygen',
  );
  expect(pdfO2?.resource === 'Procedure' && pdfO2.details).toBe(
    'Flow rate: 2 L/min · Route: Nasal Cannula',
  );

  // Verify LiveHospitalClient POST /records/ingest sends exact values verbatim
  const fetchSpy = jest.fn().mockResolvedValueOnce({
    ok: true,
    status: 201,
    json: async () => ({ record_id: 'SRV-STEMI-1' }),
  });
  (globalThis as { fetch?: unknown }).fetch = fetchSpy;
  const live = new LiveHospitalClient(DEFAULT_SERVER_API_BASE_URL);
  const ingestRes = await live.ingestRecord({
    payload: saved!,
    accessToken: 'TOK-STEMI',
    idempotencyKey: 'KEY-STEMI',
  });
  expect(ingestRes.outcome).toBe('CREATED');
  const sentBody = JSON.parse(fetchSpy.mock.calls[0][1].body as string);
  const sentMeds = (sentBody.entry as NoteEntry[]).filter(
    (e): e is MedEntry => e.resource === 'MedicationAdministration',
  );
  expect(sentMeds.map(m => [m.drug, m.dose, m.dosage.value, m.dosage.route])).toEqual([
    ['metformin', '500 mg', 500, 'UNSPECIFIED'],
    ['aspirin', '75 mg', 75, 'UNSPECIFIED'],
    ['aspirin', '325 mg', 325, 'PO'],
    ['isosorbide dinitrate', '5 mg', 5, 'SL'],
    ['ondansetron', '4 mg', 4, 'IV'],
  ]);

  await ReactTestRenderer.act(async () => {
    tree?.unmount();
  });
});

test('NoteScreen Save Changes clears stale MISSING_DOSE and MISSING_ROUTE warnings after user fills them', async () => {
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const staleNote = await extractNote('Aspirin 325 mg chewed orally 12 minutes ago', 'ENC-STALE-1');
  // Simulate a stale note extracted before the fix (missing value/route + stale flags)
  staleNote.entry = staleNote.entry.map(e =>
    e.resource === 'MedicationAdministration'
      ? {
          ...e,
          dosage: { value: null, unit: 'mg', route: 'UNSPECIFIED' },
          dose: null,
          route: 'UNSPECIFIED',
          warnings: ['MISSING_DOSE', 'MISSING_ROUTE'],
        }
      : e,
  );
  staleNote.warnings = [
    ...(staleNote.warnings ?? []),
    'MISSING_DOSE',
    'MISSING_ROUTE',
  ];

  let tree: ReactTestRenderer.ReactTestRenderer | undefined;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <NoteScreen
        navigation={{ navigate: jest.fn(), popToTop: jest.fn() } as never}
        route={{
          key: 'Note-Stale',
          name: 'Note',
          params: {
            transcript: staleNote.transcript || '',
            savedNote: staleNote,
            verificationValid: true,
          },
        }}
      />,
    );
  });

  const editButton = tree!.root
    .findAllByType(TouchableOpacity)
    .find(btn => btn.props.accessibilityLabel === 'Edit note');
  await ReactTestRenderer.act(async () => {
    editButton!.props.onPress();
  });

  const doseInput = tree!.root
    .findAllByType(TextInput)
    .find(inp => inp.props.accessibilityLabel === 'Medication 1 dose');
  const routeInput = tree!.root
    .findAllByType(TextInput)
    .find(inp => inp.props.accessibilityLabel === 'Medication 1 route');
  await ReactTestRenderer.act(async () => {
    doseInput!.props.onChangeText('325');
    routeInput!.props.onChangeText('PO');
  });

  const saveButton = tree!.root
    .findAllByType(TouchableOpacity)
    .find(btn => btn.props.accessibilityLabel === 'Save Changes');
  await ReactTestRenderer.act(async () => {
    await saveButton!.props.onPress();
  });

  const updated = await loadHistoryNote('ENC-STALE-1#v2');
  expect(updated).not.toBeNull();
  const med = updated!.entry[0] as MedEntry;
  expect(med.dosage).toEqual({ value: 325, unit: 'mg', route: 'PO' });
  expect(med.dose).toBe('325 mg');
  expect(med.warnings).not.toContain('MISSING_DOSE');
  expect(med.warnings).not.toContain('MISSING_ROUTE');
  expect(updated!.warnings).not.toContain('MISSING_DOSE');
  expect(updated!.warnings).not.toContain('MISSING_ROUTE');

  await ReactTestRenderer.act(async () => {
    tree?.unmount();
  });
});
