import React from 'react';
import { Alert } from 'react-native';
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
    stopRecorder: jest.fn(async () => ''),
    startPlayer: jest.fn(async () => ''),
    stopPlayer: jest.fn(async () => ''),
    pausePlayer: jest.fn(async () => ''),
    resumePlayer: jest.fn(async () => ''),
    seekToPlayer: jest.fn(async () => ''),
    setSubscriptionDuration: jest.fn(),
    addPlayBackListener: jest.fn(),
    addPlaybackEndListener: jest.fn(),
    removePlayBackListener: jest.fn(),
    removePlaybackEndListener: jest.fn(),
  },
}));

jest.mock('react-native-safe-area-context', () => {
  const insets = { top: 0, right: 0, bottom: 0, left: 0 };
  return {
    useSafeAreaInsets: () => insets,
  };
});

jest.mock('../src/core/native/PdfExport', () => ({
  PdfExport: {
    encryptSensitiveText: jest.fn(async (plain: string) => `CNENC1:mock:${plain}`),
    decryptSensitiveText: jest.fn(async (env: string) => env.replace(/^CNENC1:mock:/, '')),
    confirmDeviceCredential: jest.fn(async () => true),
  },
}));

import NoteScreen from '../src/features/clinical-note/screens/NoteScreen';
import { sealLocalRecord } from '../src/core/ledger/localLedger';
import { loadHistory, loadHistoryNote } from '../src/core/storage/storage';
import { buildPdfJsonFromNote } from '../src/features/export/utils/pdfPayload';
import {
  clearSyncOutbox,
  loadSyncOutboxSnapshot,
} from '../src/features/sync/services/syncOutbox';
import type { ClinicalNote, RootStackParamList } from '../src/core/types/types';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';

type NoteScreenProps = NativeStackScreenProps<RootStackParamList, 'Note'>;

function collectText(
  node:
    | ReactTestRenderer.ReactTestRendererJSON
    | ReactTestRenderer.ReactTestRendererJSON[]
    | string
    | null,
  parts: string[],
) {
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
}

function getRenderedText(tree: ReactTestRenderer.ReactTestRenderer): string {
  const parts: string[] = [];
  collectText(tree.toJSON(), parts);
  return parts.join(' ');
}

function makeBaseNote(): ClinicalNote {
  return {
    resourceType: 'Bundle',
    encounterId: 'LOC-PC-1',
    timestamp: '2026-12-23T10:00:00Z',
    unit: 'Medic 7',
    clinician: 'Jordan Alvarez',
    title: 'Aspirin 324 mg PO',
    transcript: '58yo male with chest pain, history of COPD.',
    reviewStatus: 'PENDING',
    auditHash: 'UNSEALED-OFFLINE',
    patient: {
      name: 'Ramesh Rao',
      age: 58,
      age_unit: 'years',
      sex: 'male',
      allergy_status: 'NKDA',
    },
    chiefComplaint: 'Chest pain',
    disposition: 'City General ED',
    vitals: [{ label: 'BP', value: '138/84', unit: 'mmHg', abnormal: false, severity: 'NORMAL' }],
    entry: [
      {
        resource: 'MedicationAdministration',
        drug: 'aspirin',
        dosage: { value: 324, unit: 'mg', route: 'PO' },
        dose: '324 mg',
        unit: 'mg',
        route: 'PO',
        status: 'ADMINISTERED',
        effectiveTime: '10:00 AM',
      },
    ],
    homeMedications: [
      {
        drug: 'lisinopril',
        dosage: { value: 10, unit: 'mg', route: 'PO' },
        dose: '10 mg',
        unit: 'mg',
        route: 'PO',
        frequency: 'daily',
      },
    ],
    historicalContext: ['COPD'],
    handoverSummary: {
      SAMPLE: {
        symptoms: ['chest pain'],
        allergies: ['NKDA'],
        medications: ['aspirin'],
        past_history: ['COPD'],
        last_oral_intake: '08:00 AM',
        events_leading_up: 'at rest',
      },
      MIST: {
        mechanism: null,
        injuries_or_illness: ['chest pain'],
        signs_vitals: ['BP 138/84 mmHg'],
        treatments: ['aspirin'],
      },
    },
  };
}

function makeProps(savedNote: ClinicalNote): NoteScreenProps {
  return {
    navigation: {
      navigate: jest.fn(),
      popToTop: jest.fn(),
    } as unknown as NoteScreenProps['navigation'],
    route: {
      key: 'Note-1',
      name: 'Note',
      params: {
        transcript: savedNote.transcript || '',
        savedNote,
        verificationValid: true,
      },
    },
  };
}

beforeEach(async () => {
  for (const key of Object.keys(mockStore)) {
    delete mockStore[key];
  }
  await clearSyncOutbox();
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

test('prior conditions support chip toggle deselection and remove (×) icon while updating summary and submission', async () => {
  const { sealedNote } = await sealLocalRecord(makeBaseNote());
  let tree: ReactTestRenderer.ReactTestRenderer | undefined;

  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<NoteScreen {...makeProps(sealedNote)} />);
  });

  // Select "Diabetes" chip
  const addDiabetesChip = tree!.root.findByProps({ accessibilityLabel: 'Add Diabetes' });
  await ReactTestRenderer.act(async () => {
    await addDiabetesChip.props.onPress();
  });

  // Chip switches to selected state and Summary Notes P: includes Diabetes
  const removeDiabetesNodes = tree!.root.findAll(
    node =>
      node.props.accessibilityLabel === 'Remove Diabetes' &&
      node.props.accessibilityRole === 'button' &&
      typeof node.props.onPress === 'function',
  );
  const chipButton = removeDiabetesNodes.find(
    node => node.props.accessibilityState?.selected === true,
  );
  const rowRemoveButton = removeDiabetesNodes.find(
    node => node.props.accessibilityState?.selected !== true,
  );
  expect(chipButton).toBeTruthy();
  expect(rowRemoveButton).toBeTruthy();
  expect(getRenderedText(tree!)).toMatch(/P:\s+COPD,\s*Diabetes/);

  // Tap the selected chip again to deselect "Diabetes"
  await ReactTestRenderer.act(async () => {
    await chipButton!.props.onPress();
  });

  expect(getRenderedText(tree!)).toMatch(/P:\s+COPD(?!,)/);
  expect(getRenderedText(tree!)).not.toMatch(/P:\s+COPD,\s*Diabetes/);
  expect(tree!.root.findByProps({ accessibilityLabel: 'Add Diabetes' })).toBeTruthy();

  // Tap the × icon on the existing extracted "COPD" condition row
  const removeCopdBtn = tree!.root.findByProps({ accessibilityLabel: 'Remove COPD' });
  await ReactTestRenderer.act(async () => {
    await removeCopdBtn.props.onPress();
  });

  expect(getRenderedText(tree!)).toMatch(/P:\s+None/);

  // Verify persisted History note, PDF payload, and Sync Outbox submission exclude removed conditions
  // while preserving all other patient details.
  const history = await loadHistory();
  expect(history).toHaveLength(1);
  const saved = await loadHistoryNote(history[0].id);
  expect(saved).not.toBeNull();
  expect(saved!.historicalContext).toEqual([]);
  expect(saved!.handoverSummary?.SAMPLE.past_history).toEqual([]);
  expect(saved!.handoverSummary?.SAMPLE.symptoms).toEqual(['chest pain']);
  expect(saved!.handoverSummary?.SAMPLE.last_oral_intake).toBe('08:00 AM');
  expect(saved!.patient).toEqual(
    expect.objectContaining(sealedNote.patient!),
  );
  expect(saved!.patient?.patient_id).toMatch(/^PT-[A-Z0-9]+-[A-Z0-9]+$/);
  expect(saved!.chiefComplaint).toBe('Chest pain');
  expect(saved!.disposition).toBe('City General ED');
  expect(saved!.homeMedications).toEqual(sealedNote.homeMedications);
  expect(saved!.vitals).toEqual(sealedNote.vitals);
  expect(saved!.entry).toEqual(sealedNote.entry);

  const pdfPayload = buildPdfJsonFromNote(saved!);
  expect(pdfPayload.historicalContext).toEqual([]);
  expect(
    (pdfPayload.handoverSummary as ClinicalNote['handoverSummary'])?.SAMPLE.past_history,
  ).toEqual([]);

  // Unapproved edits remain local only and are NOT queued for hospital submission yet.
  const outboxBeforeSignOff = await loadSyncOutboxSnapshot();
  expect(outboxBeforeSignOff.activePendingCount).toBe(0);
  expect(outboxBeforeSignOff.entries).toHaveLength(0);

  // Quick toggles should not pop disruptive modal alerts
  expect(Alert.alert).not.toHaveBeenCalled();

  // After paramedic signs off, the queued submission excludes removed prior conditions.
  await ReactTestRenderer.act(async () => {
    await tree!.root.findByProps({ accessibilityLabel: 'Sign Off' }).props.onPress();
  });

  const outbox = await loadSyncOutboxSnapshot();
  const activeSubmission = outbox.entries.find(e => !e.supersededByQueueId);
  expect(activeSubmission).toBeTruthy();
  expect(activeSubmission!.payload.reviewStatus).toBe('APPROVED');
  expect(activeSubmission!.payload.historicalContext).toEqual([]);
  expect(activeSubmission!.payload.handoverSummary?.SAMPLE.past_history).toEqual([]);

  await ReactTestRenderer.act(async () => {
    tree?.unmount();
  });
}, 15000);

test('removing a prior condition in edit mode preserves unsaved patient edits', async () => {
  const { sealedNote } = await sealLocalRecord(makeBaseNote());
  let tree: ReactTestRenderer.ReactTestRenderer | undefined;

  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<NoteScreen {...makeProps(sealedNote)} />);
  });

  // Enter edit mode and edit Chief Complaint
  await ReactTestRenderer.act(async () => {
    tree!.root.findByProps({ accessibilityLabel: 'Edit note' }).props.onPress();
  });

  const ccInput = tree!.root.findByProps({ placeholder: 'e.g. chest pain' });
  await ReactTestRenderer.act(async () => {
    ccInput.props.onChangeText('Severe chest tightness');
  });

  // Remove COPD while editing — unsaved Chief Complaint edit must stay intact
  await ReactTestRenderer.act(async () => {
    await tree!.root.findByProps({ accessibilityLabel: 'Remove COPD' }).props.onPress();
  });

  const ccInputAfter = tree!.root.findByProps({ placeholder: 'e.g. chest pain' });
  expect(ccInputAfter.props.value).toBe('Severe chest tightness');
  expect(getRenderedText(tree!)).toMatch(/P:\s+None/);

  // Save Changes persists both the edited Chief Complaint and removed prior condition
  await ReactTestRenderer.act(async () => {
    await tree!.root.findByProps({ accessibilityLabel: 'Save Changes' }).props.onPress();
  });

  const history = await loadHistory();
  const saved = await loadHistoryNote(history[0].id);
  expect(saved!.chiefComplaint).toBe('Severe chest tightness');
  expect(saved!.historicalContext).toEqual([]);
  expect(saved!.handoverSummary?.SAMPLE.past_history).toEqual([]);
  expect(saved!.patient).toEqual(
    expect.objectContaining(sealedNote.patient!),
  );
  expect(saved!.patient?.patient_id).toMatch(/^PT-[A-Z0-9]+-[A-Z0-9]+$/);
  expect(saved!.disposition).toBe('City General ED');

  await ReactTestRenderer.act(async () => {
    tree?.unmount();
  });
}, 15000);
