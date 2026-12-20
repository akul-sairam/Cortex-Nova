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

import { extractNote } from '../src/api';
import {
  amendLocalRecord,
  clearLocalLedger,
  verifyLocalLedger,
} from '../src/localLedger';
import { extractOfflineNoteData } from '../src/offlineExtraction';
import {
  createDemoChain,
  tamperDemoChainDose,
  verifyDemoChain,
} from '../src/utils/demoTamperLedger';
import { buildFhirR4Bundle } from '../src/utils/fhirExport';
import { buildPdfJsonFromNote } from '../src/utils/pdfPayload';
import {
  buildHandoverQrPayload,
  computeFormatBitsEcL,
  computeVersionBits,
  encodeQrMatrix,
} from '../src/utils/qrCode';
import { findMedicalTermSuggestions } from '../src/medicalTermCorrector';
import { sha256Hex } from '../src/utils/sha256';

beforeEach(() => {
  for (const key of Object.keys(mockStore)) {
    delete mockStore[key];
  }
});

test('sha256Hex matches standard NIST vectors', () => {
  expect(sha256Hex('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
  expect(sha256Hex('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
});

test('extractOfflineNoteData has full Step 3 clinical parity', () => {
  const text =
    'CAD #INC-902, scene location: 42 Oak St, ETA 8 min, code 3. ' +
    'Patient DOB 1981-04-12, speaks Spanish, not pregnant. ' +
    'Allergy to morphine (hives). Administered morphine 4 mg IV. ' +
    'Established IV access 18G left AC, 1 attempt. Defibrillation 200 J, ROSC achieved. ' +
    'Last oral intake 08:00 AM. Events leading up: witnessed collapse.';

  const data = extractOfflineNoteData(text);
  expect(data.patient).toMatchObject({
    dob: '1981-04-12',
    language: 'Spanish',
    pregnancy_status: 'not_pregnant',
  });
  expect(data.incident).toEqual({
    incident_id: 'INC-902',
    location: '42 Oak St',
    eta: '8 min',
    transport_priority: 'EMERGENT',
  });
  expect(data.allergiesStructured).toEqual([
    expect.objectContaining({ allergen: 'morphine', reaction: 'hives' }),
  ]);
  expect(data.allergyMedicationConflicts).toHaveLength(1);
  expect(data.alerts.some(a => a.toLowerCase().includes('allergy conflict'))).toBe(true);

  const ivProc = data.entry.find(e => e.resource === 'Procedure' && e.name.toLowerCase().includes('iv'));
  expect(ivProc?.resource === 'Procedure' && ivProc.details).toContain('18G');
  const defib = data.entry.find(e => e.resource === 'Procedure' && e.name.toLowerCase().includes('defibrillation'));
  expect(defib?.resource === 'Procedure' && defib.details).toContain('200 J');
  expect(defib?.resource === 'Procedure' && defib.details).toContain('ROSC');
  expect(data.handoverSummary.SAMPLE.last_oral_intake).toBe('08:00 AM');
  expect(data.handoverSummary.MIST.mechanism).toContain('witnessed collapse');
});

test('standalone extractNote seals on-device, amends #v2, detects tampering, and builds FHIR + PDF', async () => {
  // Default standalone mode never calls fetch.
  const fetchSpy = jest.fn(() => {
    throw new Error('Network should not be called in standalone mode');
  });
  (globalThis as { fetch?: unknown }).fetch = fetchSpy;

  const note = await extractNote(
    'CAD #RUN-10. 45-year-old male with chest pain. Administered aspirin 325 mg PO. BP 148/92. Allergy to penicillin (rash).',
    'LOC-100',
  );
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(note.sealScope).toBe('local');
  expect(note.auditHash).toHaveLength(64);
  expect(note.auditHash).not.toBe('UNSEALED-OFFLINE');

  // Verify intact local chain
  let check = await verifyLocalLedger();
  expect(check.valid).toBe(true);
  expect(check.block_count).toBe(1);

  // Append-only local amendment
  const amended = await amendLocalRecord('LOC-100', {
    ...note,
    reviewStatus: 'APPROVED',
    amendmentNote: 'Reviewed on scene',
  });
  expect(amended.encounterId).toBe('LOC-100#v2');
  expect(amended.supersedes).toBe('LOC-100');
  expect(amended.sealScope).toBe('local');
  check = await verifyLocalLedger();
  expect(check.valid).toBe(true);
  expect(check.block_count).toBe(2);

  // On-device FHIR R4 Bundle
  const fhir = buildFhirR4Bundle(amended);
  expect(fhir.resourceType).toBe('Bundle');
  expect(fhir.type).toBe('collection');
  const rtypes = new Set(
    (fhir.entry as Array<{ resource: { resourceType: string } }>).map(e => e.resource.resourceType),
  );
  expect(Array.from(rtypes)).toEqual(
    expect.arrayContaining(['Patient', 'Encounter', 'MedicationAdministration', 'Observation', 'AllergyIntolerance']),
  );

  // On-device PDF JSON honestly labels LOCAL SEAL (never claims server VERIFIED)
  const pdf = buildPdfJsonFromNote(amended, amended.transcript, true);
  expect(String(pdf.statusTag)).toContain('LOCAL SEAL');
  const meta = pdf.metadataPairs as Array<{ key: string; value: string }>;
  expect(meta.find(m => m.key === 'Incident / CAD ID')?.value).toBe('RUN-10');

  // Detect tampering of title/transcript in local storage
  const raw = JSON.parse(mockStore['local-ledger-blocks-v1']);
  raw[0].title = 'TAMPERED';
  mockStore['local-ledger-blocks-v1'] = JSON.stringify(raw);
  check = await verifyLocalLedger();
  expect(check.valid).toBe(false);
  expect(check.invalid_blocks).toEqual([1]);

  await clearLocalLedger();
  expect((await verifyLocalLedger()).block_count).toBe(0);
});

test('demo tamper ledger detects dose mutation without touching AsyncStorage', () => {
  const intact = createDemoChain();
  expect(verifyDemoChain(intact).valid).toBe(true);
  const tampered = tamperDemoChainDose(intact);
  const check = verifyDemoChain(tampered);
  expect(check.valid).toBe(false);
  expect(check.invalid_blocks).toEqual([2]);
  expect(mockStore['local-ledger-blocks-v1']).toBeUndefined();
});

test('localLedger uses v2 canonical hash format matching spec vector', async () => {
  const note = await extractNote('Given aspirin 325 mg PO.', 'VEC-1');
  const blocks = JSON.parse(mockStore['local-ledger-blocks-v1']);
  const b = blocks[0];
  const expected = sha256Hex(
    JSON.stringify([
      'v2',
      b.encounterId,
      b.timestamp,
      b.unit,
      b.clinician,
      b.title,
      b.transcript,
      b.payloadHash,
      b.previousHash,
    ]),
  );
  expect(note.auditHash).toBe(expected);
});

test('QR encoder matches ISO 18004 format/version vectors and encodes compact handover', () => {
  expect(computeFormatBitsEcL(0)).toBe(0x77c4);
  expect(computeVersionBits(7)).toBe(0x07c94);
  const matrix = encodeQrMatrix('CORTEX NOVA OFFLINE');
  expect(matrix.length).toBe(25); // Version 2 (19 bytes > V1 17-byte cap)
  expect(matrix[matrix.length - 8][8]).toBe(true); // Dark module
  expect(matrix[0][0]).toBe(true); // Top-left finder corner
  expect(matrix[0][matrix.length - 1]).toBe(true); // Top-right finder corner
  expect(matrix[matrix.length - 1][0]).toBe(true); // Bottom-left finder corner

  const qrPayload = buildHandoverQrPayload({
    resourceType: 'Bundle',
    encounterId: 'LOC-99',
    unit: 'Medic 7',
    chiefComplaint: 'chest pain',
    auditHash: '0123456789abcdef9999',
    entry: [
      {
        resource: 'MedicationAdministration',
        drug: 'paracetamol',
        dosage: { value: 650, unit: 'mg', route: 'ORAL' },
        effectiveTime: '10:00 AM',
      },
    ],
    allergiesStructured: [{ allergen: 'penicillin', severity: 'SEVERE' }],
    allergyMedicationConflicts: [],
  });
  expect(qrPayload.length).toBeLessThanOrEqual(270);
  expect(encodeQrMatrix(qrPayload).length).toBeGreaterThanOrEqual(21);
});

test('medicalTermCorrector loads shared med_lexicon brands without corrupting dosed aliases', () => {
  const res = findMedicalTermSuggestions('Given call pole 650 and eco sprin 150 and dolo650');
  const map = new Map(res.map(s => [s.original.toLowerCase(), s.replacement.toLowerCase()]));
  expect(map.get('call pole')).toBe('calpol');
  expect(map.get('eco sprin')).toBe('ecosprin');
  expect(map.has('dolo650')).toBe(false);
});

test('cross-class allergy conflict, relative time, vital severity, and home meds extraction', () => {
  const text =
    'Patient allergic to penicillin (severe rash). Administered Augmentin 625 PO and Combiflam PO 5 minutes ago. ' +
    'BP 188/124, HR 146, SpO2 88%. No LOC. Known diabetic on metformin 500 mg daily.';
  const data = extractOfflineNoteData(text);
  // Penicillin cross-reacts with Amoxicillin expanded from Augmentin 625
  expect(
    data.allergyMedicationConflicts.some(
      c => c.medication.toLowerCase() === 'amoxicillin' && c.allergen.toLowerCase().includes('penicillin'),
    ),
  ).toBe(true);
  // Vital severities distinguish CRIT
  const bp = data.vitals.find(v => v.label === 'BP');
  const hr = data.vitals.find(v => v.label === 'HR');
  const spo2 = data.vitals.find(v => v.label === 'SpO2');
  expect(bp?.severity).toBe('CRIT');
  expect(hr?.severity).toBe('CRIT');
  expect(spo2?.severity).toBe('CRIT');
  // Relative time resolved with approximate clock
  const amox = data.entry.find(e => e.resource === 'MedicationAdministration' && e.drug === 'amoxicillin');
  expect(amox?.resource === 'MedicationAdministration' && amox.effectiveTime).toContain('5 minutes ago');
  expect(amox?.resource === 'MedicationAdministration' && amox.effectiveTime).toContain('(~');
  // Known diabetic & home med captured in historicalContext (NOT administered meds)
  expect(data.historicalContext).toEqual(expect.arrayContaining(['Diabetes', 'Home med: metformin 500 mg daily']));
  expect(data.entry.some(e => e.resource === 'MedicationAdministration' && e.drug === 'metformin')).toBe(false);
  // PDF includes FHIR Bundle ID and Prior Conditions heading before Raw Appendix
  const pdf = buildPdfJsonFromNote({
    resourceType: 'Bundle',
    encounterId: 'ENC-P1',
    auditHash: 'abcdef',
    sealScope: 'local',
    entry: data.entry,
    vitals: data.vitals,
    alerts: data.alerts,
    allergyMedicationConflicts: data.allergyMedicationConflicts,
    historicalContext: data.historicalContext,
  }, text, true);
  const meta = pdf.metadataPairs as Array<{ key: string; value: string }>;
  expect(meta.find(m => m.key === 'FHIR Bundle ID')?.value).toBe('bundle-ENC-P1');
  const sections = pdf.textSections as Array<{ heading: string }>;
  expect(sections[0].heading).toBe('Prior Conditions & Historical Medications');
  expect(sections[1].heading).toContain('Appendix');
});
