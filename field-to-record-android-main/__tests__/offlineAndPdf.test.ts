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

import { checkBackend, extractNote } from '../src/api';
import { extractOfflineNoteData } from '../src/offlineExtraction';
import {
  clearAllLocalRecords,
  deleteHistoryItem,
  loadHistory,
  saveHistoryItem,
} from '../src/storage';
import { buildFhirR4Bundle } from '../src/utils/fhirExport';
import { buildPdfJsonFromNote } from '../src/utils/pdfPayload';

beforeEach(() => {
  for (const key of Object.keys(mockStore)) {
    delete mockStore[key];
  }
});

test('extractOfflineNoteData captures patient, procedures, vitals, alerts, and safe dosing', () => {
  const text =
    '45-year-old male, 72 kg, NKDA, with chest pain. ' +
    'BP 148/92, HR 118, SpO2 91%, Temp 38.4 C, Glucose 5.1 mmol/L, Pain 8/10. ' +
    'No anaphylaxis. PMH: HTN, DM2. ' +
    'Administered epinephrine .5 mg IM, ketamine 0.1 mg/kg IV, naloxone 2 mg IN, ' +
    'paracetamol 1,000 mg PO for pain in chest. ' +
    'Started 12-lead ECG and applied tourniquet. ' +
    'Patient denies nausea, reports dizziness. Transporting to City General ED.';

  const data = extractOfflineNoteData(text);
  expect(data.patient).toMatchObject({
    age: 45,
    age_unit: 'years',
    sex: 'male',
    weight: { value: 72, unit: 'kg' },
    allergy_status: 'NKDA',
  });
  expect(data.chiefComplaint).toBe('chest pain');
  expect(data.disposition).toBe('City General ED');
  expect(data.alerts).toEqual([]);
  expect(data.historicalContext).toEqual(['HTN', 'DM2']);

  const epi = data.entry.find(e => e.resource === 'MedicationAdministration' && e.drug === 'epinephrine');
  expect(epi?.resource === 'MedicationAdministration' && epi.dosage).toEqual({
    value: 0.5,
    unit: 'mg',
    route: 'INTRAMUSCULAR',
  });
  const ket = data.entry.find(e => e.resource === 'MedicationAdministration' && e.drug === 'ketamine');
  expect(ket?.resource === 'MedicationAdministration' && ket.dosage.unit).toBe('mg/kg');
  const narcan = data.entry.find(e => e.resource === 'MedicationAdministration' && e.drug === 'naloxone');
  expect(narcan?.resource === 'MedicationAdministration' && narcan.dosage.route).toBe('INTRANASAL');
  const pcm = data.entry.find(e => e.resource === 'MedicationAdministration' && e.drug === 'paracetamol');
  expect(pcm?.resource === 'MedicationAdministration' && pcm.dosage.route).toBe('ORAL');
  expect(pcm?.resource === 'MedicationAdministration' && pcm.dosage.value).toBe(1000);

  const procs = data.entry
    .filter(e => e.resource === 'Procedure')
    .map(e => e.name.toLowerCase());
  expect(procs).toEqual(expect.arrayContaining(['12-lead ecg', 'tourniquet']));

  expect(data.vitals.map(v => v.label)).toEqual(
    expect.arrayContaining(['BP', 'HR', 'SpO2', 'Temp', 'Glucose', 'Pain']),
  );
  const obsMap = new Map(data.observations.map(o => [o.observation.toLowerCase(), o.status]));
  expect(obsMap.get('nausea')).toBe('NEGATED');
  expect(obsMap.get('dizziness')).toBe('PRESENT');
});

test('buildPdfJsonFromNote rejects cached PDF when tampered and matches server mapper fields', () => {
  const doc = buildPdfJsonFromNote(
    {
      resourceType: 'Bundle',
      encounterId: 'ENC-77',
      auditHash: 'abcdef',
      patient: { age: 45, age_unit: 'years', sex: 'male', allergy_status: 'NKDA' },
      chiefComplaint: 'chest pain',
      entry: [
        {
          resource: 'MedicationAdministration',
          drug: 'aspirin',
          dosage: { value: 325, unit: 'mg', route: 'ORAL' },
          status: 'WITHHELD',
          reason: 'allergy',
          effectiveTime: '10:00 AM',
        },
        {
          resource: 'Procedure',
          name: 'Oxygen supply',
          status: 'PERFORMED',
          performedTime: '10:05 AM',
          confirmationTime: '10:15 AM',
          details: 'Flow rate: 4 L/min',
        },
      ],
      vitals: [{ label: 'SpO2', value: '88', unit: '%', abnormal: true }],
      pdfDocument: { statusTag: 'STALE VERIFIED' },
    },
    undefined,
    false,
  );

  expect(doc.statusTag).toBe('TAMPER DETECTED');
  expect(doc.statusSeverity).toBe('CRITICAL');
  const tables = doc.tables as Array<{ title: string; rows: string[][] }>;
  const procTable = tables.find(t => t.title === 'Procedures');
  expect(procTable?.rows[0][3]).toBe('Flow rate: 4 L/min | Confirmed: 10:15 AM');
  const medTable = tables.find(t => t.title === 'Medications');
  expect(medTable?.rows[0][0]).toContain('For: allergy');
  expect(doc.alerts as string[]).toEqual(
    expect.arrayContaining(['Withheld: aspirin', 'Abnormal vitals: SpO2: 88 %']),
  );
  const meta = doc.metadataPairs as Array<{ key: string; value: string }>;
  expect(meta.find(m => m.key === 'Age / Sex')?.value).toBe('45 years / Male');
  expect(meta.find(m => m.key === 'Summary')).toBeDefined();
});

test('checkBackend preserves custom LAN URL on timeout and extractNote surfaces HTTP errors', async () => {
  mockStore['edge-server-url-v1'] = 'http://192.168.1.55:8000';
  (globalThis as { fetch?: unknown }).fetch = jest.fn(async (url: string) => {
    if (url.startsWith('http://192.168.1.55:8000')) {
      throw new Error('LAN offline');
    }
    return { ok: true, json: async () => ({ status: 'ok' }) };
  });
  expect(await checkBackend()).toBeNull();
  expect(mockStore['edge-server-url-v1']).toBe('http://192.168.1.55:8000');

  mockStore['standalone-mode-v1'] = 'false';
  (globalThis as { fetch?: unknown }).fetch = jest.fn(async () => ({
    ok: false,
    status: 409,
    json: async () => ({ detail: 'Conflict' }),
  }));
  await expect(extractNote('morphine 4 mg IV', 'ENC-1')).rejects.toThrow('Conflict');
});

test('storage deletes legacy key on migration and supports delete/clear cleanly', async () => {
  mockStore['notes-history-v2'] = JSON.stringify([
    {
      id: 'OLD-1',
      title: 'Old note',
      time: '2026-12-01T00:00:00Z',
      status: 'pending',
      transcript: 'Old transcript',
    },
  ]);
  const migrated = await loadHistory();
  expect(migrated.length).toBe(1);
  expect(mockStore['notes-history-v2']).toBeUndefined();

  await saveHistoryItem({
    id: 'DRAFT-2',
    title: 'New draft',
    time: '2026-12-02T00:00:00Z',
    status: 'pending',
    transcript: 'New transcript',
  });
  await deleteHistoryItem('OLD-1');
  expect((await loadHistory()).map(i => i.id)).toEqual(['DRAFT-2']);

  await clearAllLocalRecords();
  expect(await loadHistory()).toEqual([]);
});

test('extractOfflineNoteData recovers spoken doses, ASR typos, INN suffixes, and isolates procedure zones', () => {
  const text =
    'Patient takes aspirin daily and was given four milligrams morphine IV, ' +
    'amioderone 150 mg IV, and 20 mg of xylocaine IV. ' +
    'Carvedilol 6.25 mg PO given. ' +
    'History of intubation. Established IV access 18G left A C on second attempt, ' +
    'and defibrillation held. Placed i-gel and suctioned airway. DNR, no CPR performed.';
  const data = extractOfflineNoteData(text);
  const meds = data.entry.filter(e => e.resource === 'MedicationAdministration');
  const medByName = new Map(meds.map(m => [m.drug.toLowerCase(), m]));

  expect(medByName.has('aspirin')).toBe(false);
  expect(medByName.get('morphine')?.dosage.value).toBe(4);
  expect(medByName.get('amiodarone')?.warnings).toContain('ASR_FUZZY_MATCH');
  expect(medByName.get('xylocaine')?.dosage.value).toBe(20);
  expect(medByName.get('carvedilol')?.dosage.value).toBe(6.25);

  const procs = data.entry.filter(e => e.resource === 'Procedure');
  const procByName = new Map(procs.map(p => [p.name.toLowerCase(), p]));
  expect(procByName.has('intubation')).toBe(false);
  expect(procByName.get('iv access')?.status).toBe('PERFORMED');
  expect(procByName.get('iv access')?.details).toContain('18G');
  expect(procByName.get('iv access')?.details).toContain('left AC');
  expect(procByName.get('iv access')?.details).toContain('2 attempts');
  expect(procByName.get('defibrillation')?.status).toBe('WITHHELD');
  expect(procByName.get('defibrillation')?.details).toBeNull();
  expect(procByName.has('i-gel')).toBe(true);
  expect(procByName.has('suctioned')).toBe(true);
  expect(procByName.get('cpr')?.status).toBe('NOT_ADMINISTERED');
});

test('extractOfflineNoteData expands India/US/UK brands and combos with spoken brand trail in PDF and FHIR', () => {
  const text =
    'Administered Calpol 650 PO, Dolo-650 PO, Augmentin 625 PO, Combiflam PO, Duolin, ' +
    'Pan-D PO, Nitrostat 0.4 mg SL, Benadryl 25 mg PO, Pan 40. Put pan on table. ' +
    'Epinephrine 3 mg IM, aspirin 325 mg IV.';
  const data = extractOfflineNoteData(text);
  const meds = data.entry.filter(e => e.resource === 'MedicationAdministration');

  expect(meds.some(m => m.drug === 'paracetamol' && m.dosage.value === 650 && m.brandName === 'Calpol' && m.spokenPhrase === 'Calpol 650')).toBe(true);
  expect(meds.some(m => m.drug === 'paracetamol' && m.dosage.value === 650 && m.brandName === 'Dolo')).toBe(true);
  expect(meds.some(m => m.drug === 'nitroglycerin' && m.dosage.value === 0.4)).toBe(true);
  expect(meds.some(m => m.drug === 'diphenhydramine' && m.dosage.value === 25)).toBe(true);
  expect(meds.filter(m => m.brandName === 'Pan')).toHaveLength(1);

  const aug = meds.filter(m => m.brandName === 'Augmentin');
  expect(aug.map(m => [m.drug, m.dosage.value, m.dosage.unit])).toEqual([
    ['amoxicillin', 500, 'mg'],
    ['clavulanic acid', 125, 'mg'],
  ]);
  const combi = meds.filter(m => m.brandName === 'Combiflam');
  expect(combi.map(m => [m.drug, m.dosage.value, m.dosage.unit])).toEqual([
    ['ibuprofen', 400, 'mg'],
    ['paracetamol', 325, 'mg'],
  ]);
  const duolin = meds.filter(m => m.brandName === 'Duolin');
  expect(duolin.map(m => m.drug)).toEqual(['ipratropium bromide', 'levosalbutamol']);
  expect(duolin.every(m => m.dosage.value === null && m.warnings?.includes('MISSING_DOSE'))).toBe(true);
  const pand = meds.filter(m => m.brandName === 'Pan-D');
  expect(pand.map(m => [m.drug, m.dosage.value])).toEqual([
    ['pantoprazole', 40],
    ['domperidone', 30],
  ]);

  expect(meds.some(m => m.drug === 'epinephrine' && m.warnings?.includes('DOSE_OUT_OF_RANGE'))).toBe(true);
  expect(meds.some(m => m.drug === 'aspirin' && m.warnings?.includes('UNUSUAL_ROUTE'))).toBe(true);

  const note = {
    resourceType: 'Bundle',
    encounterId: 'ENC-BRAND-TS',
    auditHash: 'abcdef',
    sealScope: 'local' as const,
    entry: meds,
  };
  const pdf = buildPdfJsonFromNote(note, text, true);
  const tables = pdf.tables as Array<{ title: string; rows: string[][] }>;
  const medTable = tables.find(t => t.title === 'Medications');
  expect(medTable?.rows.some(r => r[0].includes('Paracetamol') && r[0].includes('Spoken brand: "Calpol 650"'))).toBe(true);
  expect(medTable?.rows.some(r => r[0].includes('Amoxicillin') && r[0].includes('Spoken brand: "Augmentin 625"'))).toBe(true);

  const fhir = buildFhirR4Bundle(note) as { entry: Array<{ resource: { resourceType: string; medicationCodeableConcept?: { text: string } } }> };
  expect(
    fhir.entry.some(
      e => e.resource.resourceType === 'MedicationAdministration' && e.resource.medicationCodeableConcept?.text.includes('Calpol 650'),
    ),
  ).toBe(true);
});
