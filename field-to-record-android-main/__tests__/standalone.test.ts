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
import { buildFhirR4Bundle } from '../src/utils/fhirExport';
import { buildPdfJsonFromNote } from '../src/utils/pdfPayload';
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
