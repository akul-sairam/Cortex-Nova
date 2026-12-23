import React from 'react';
import { Alert, ScrollView } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';

const mockStore: Record<string, string> = {};
let mockPlayBackCb: ((e: { currentPosition: number; duration: number }) => void) | null = null;
let mockEndCb: ((e: { currentPosition: number; duration: number }) => void) | null = null;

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
    pausePlayer: jest.fn(async () => ''),
    resumePlayer: jest.fn(async () => ''),
    seekToPlayer: jest.fn(async () => ''),
    setSubscriptionDuration: jest.fn(),
    addPlayBackListener: jest.fn((cb: (e: { currentPosition: number; duration: number }) => void) => {
      mockPlayBackCb = cb;
    }),
    removePlayBackListener: jest.fn(() => {
      mockPlayBackCb = null;
    }),
    addPlaybackEndListener: jest.fn((cb: (e: { currentPosition: number; duration: number }) => void) => {
      mockEndCb = cb;
    }),
    removePlaybackEndListener: jest.fn(() => {
      mockEndCb = null;
    }),
  },
}));

import Sound from 'react-native-nitro-sound';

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

import NoteScreen, {
  validateHandoverNote,
} from '../src/features/clinical-note/screens/NoteScreen';
import { sealLocalRecord } from '../src/core/ledger/localLedger';
import { loadHistory, loadHistoryNote } from '../src/core/storage/storage';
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

function makeNote(overrides?: Partial<ClinicalNote>): ClinicalNote {
  return {
    resourceType: 'Bundle',
    encounterId: 'LOC-HV-1',
    timestamp: '2026-12-23T10:00:00Z',
    unit: 'Medic 7',
    clinician: 'Jordan Alvarez',
    title: 'Aspirin',
    transcript: 'Given aspirin.',
    reviewStatus: 'PENDING',
    auditHash: 'UNSEALED-OFFLINE',
    audioPath: '/cache/rec1.m4a',
    patient: {
      name: '',
      patient_id: '',
      sex: '',
      age: 42,
      age_unit: 'years',
    },
    chiefComplaint: 'Chest pain',
    disposition: 'City General ED',
    entry: [
      {
        resource: 'MedicationAdministration',
        drug: 'aspirin',
        dosage: { value: null, unit: 'mg', route: 'UNSPECIFIED' },
        dose: null,
        unit: 'mg',
        route: 'UNSPECIFIED',
        status: 'ADMINISTERED',
        effectiveTime: '10:00 AM',
      },
      {
        resource: 'Procedure',
        name: 'Oxygen supply',
        status: 'PERFORMED',
        performedTime: '10:01 AM',
      },
    ],
    ...overrides,
  };
}

function makeProps(savedNote: ClinicalNote): {
  props: NoteScreenProps;
  navigate: jest.Mock;
} {
  const navigate = jest.fn();
  const props: NoteScreenProps = {
    navigation: {
      navigate,
      popToTop: jest.fn(),
    } as unknown as NoteScreenProps['navigation'],
    route: {
      key: 'Note-1',
      name: 'Note',
      params: {
        transcript: savedNote.transcript || '',
        savedNote,
        audioPath: savedNote.audioPath,
        verificationValid: true,
      },
    },
  };
  return { props, navigate };
}

beforeEach(() => {
  jest.useFakeTimers();
  for (const key of Object.keys(mockStore)) {
    delete mockStore[key];
  }
  jest.clearAllMocks();
  mockPlayBackCb = null;
  mockEndCb = null;
  jest.spyOn(Alert, 'alert').mockImplementation(() => {});
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

test('validateHandoverNote flags mandatory patient and medication fields in top-to-bottom order', () => {
  const missingAll = validateHandoverNote(makeNote());
  expect(missingAll.valid).toBe(false);
  expect(missingAll.patientName).toBe('Patient name is required.');
  expect(missingAll.patientId).toBe('Patient identity is required.');
  expect(missingAll.gender).toBe('Gender is required.');
  expect(missingAll.medications[0]).toEqual({
    dose: 'Medication dose is required.',
    route: 'Route of administration is required.',
  });
  expect(missingAll.firstErrorKey).toBe('patientName');
  expect(missingAll.errorCount).toBe(5);

  const missingMedOnly = validateHandoverNote(
    makeNote({
      patient: { name: 'Ramesh Rao', patient_id: 'MRN-101', sex: 'male' },
    }),
  );
  expect(missingMedOnly.valid).toBe(false);
  expect(missingMedOnly.firstErrorKey).toBe('med-0-dose');
  expect(missingMedOnly.errorCount).toBe(2);

  const complete = validateHandoverNote(
    makeNote({
      patient: { name: 'Ramesh Rao', patient_id: 'MRN-101', sex: 'male' },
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
        {
          resource: 'Procedure',
          name: 'Oxygen supply',
          status: 'PERFORMED',
          performedTime: '10:01 AM',
        },
      ],
    }),
  );
  expect(complete.valid).toBe(true);
  expect(complete.errorCount).toBe(0);
  expect(complete.firstErrorKey).toBeNull();
});

test('blocks PDF export and sign-off until required fields are completed, auto-scrolls, and preserves data', async () => {
  const { sealedNote } = await sealLocalRecord(makeNote());
  const { props, navigate } = makeProps(sealedNote);
  let tree: ReactTestRenderer.ReactTestRenderer | undefined;

  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<NoteScreen {...props} />);
  });

  const scrollView = tree!.root.findByType(ScrollView);
  const scrollToSpy = jest.fn();
  scrollView.instance.scrollTo = scrollToSpy;

  // Attempt Export PDF with missing mandatory fields -> blocked, enters edit mode with inline errors
  // Patient Identity is auto-generated and displayed read-only (no manual TextInput).
  await ReactTestRenderer.act(async () => {
    tree!.root.findByProps({ accessibilityLabel: 'Export PDF' }).props.onPress();
  });

  expect(navigate).not.toHaveBeenCalled();
  const textAfterFail = getRenderedText(tree!);
  expect(textAfterFail).toContain('Patient name is required.');
  expect(textAfterFail).toContain('Gender is required.');
  expect(textAfterFail).toContain('Medication dose is required.');
  expect(textAfterFail).toContain('Route of administration is required.');
  expect(textAfterFail).toContain('Auto-generated');
  expect(textAfterFail).toContain('*');

  const readOnlyId = tree!.root.findByProps({
    accessibilityLabel: 'Patient Identity (read-only)',
  });
  expect(readOnlyId.props.accessibilityState?.disabled).toBe(true);
  expect(
    tree!.root.findAllByProps({ accessibilityLabel: 'Patient Identity' }),
  ).toHaveLength(0);

  // Preserve previously entered patient info (chiefComplaint, disposition, age)
  expect(tree!.root.findByProps({ placeholder: 'e.g. chest pain' }).props.value).toBe('Chest pain');
  expect(tree!.root.findByProps({ placeholder: 'e.g. City General ED' }).props.value).toBe('City General ED');
  expect(tree!.root.findByProps({ placeholder: 'e.g. 45' }).props.value).toBe('42');

  // Trigger layout events and confirm auto-scroll fires for first incomplete field
  const nameInput = tree!.root.findByProps({ accessibilityLabel: 'Patient Name' });
  await ReactTestRenderer.act(async () => {
    nameInput.parent?.parent?.props.onLayout?.({ nativeEvent: { layout: { y: 120 } } });
    jest.advanceTimersByTime(150);
  });
  expect(scrollToSpy).toHaveBeenCalledWith(expect.objectContaining({ animated: true }));

  // Fill in mandatory fields: Name, Gender radio (Male / Female), Dose, Route
  const maleOption = tree!.root.findByProps({ accessibilityLabel: 'Male' });
  const femaleOption = tree!.root.findByProps({ accessibilityLabel: 'Female' });
  await ReactTestRenderer.act(async () => {
    tree!.root.findByProps({ accessibilityLabel: 'Patient Name' }).props.onChangeText('Ramesh Rao');
    femaleOption.props.onPress();
    maleOption.props.onPress();
    tree!.root.findByProps({ accessibilityLabel: 'Medication 1 dose' }).props.onChangeText('324');
    tree!.root.findByProps({ accessibilityLabel: 'Medication 1 route' }).props.onChangeText('PO');
  });

  // Only one gender option selected at a time
  expect(
    tree!.root.findByProps({ accessibilityLabel: 'Male' }).props.accessibilityState?.checked,
  ).toBe(true);
  expect(
    tree!.root.findByProps({ accessibilityLabel: 'Female' }).props.accessibilityState?.checked,
  ).toBe(false);

  await ReactTestRenderer.act(async () => {
    await tree!.root.findByProps({ accessibilityLabel: 'Save Changes' }).props.onPress();
  });

  const history = await loadHistory();
  const saved = await loadHistoryNote(history[0].id);
  expect(saved!.patient?.name).toBe('Ramesh Rao');
  expect(saved!.patient?.patient_id).toMatch(/^PT-[A-Z0-9]+-[A-Z0-9]+$/);
  expect(saved!.patient?.sex).toBe('male');
  expect(saved!.chiefComplaint).toBe('Chest pain');
  expect(saved!.disposition).toBe('City General ED');
  expect(saved!.entry[0]).toEqual(
    expect.objectContaining({
      resource: 'MedicationAdministration',
      dosage: expect.objectContaining({ value: 324, route: 'PO' }),
    }),
  );

  // Export PDF now succeeds
  await ReactTestRenderer.act(async () => {
    tree!.root.findByProps({ accessibilityLabel: 'Export PDF' }).props.onPress();
  });
  expect(navigate).toHaveBeenCalledWith(
    'Pdf',
    expect.objectContaining({
      note: expect.objectContaining({ encounterId: saved!.encounterId }),
    }),
  );

  await ReactTestRenderer.act(async () => {
    tree?.unmount();
  });
}, 15000);

test('recorded audio card supports play, pause, resume, seek bar, time display, and replay', async () => {
  const { sealedNote } = await sealLocalRecord(
    makeNote({
      patient: { name: 'Ramesh Rao', patient_id: 'MRN-778', sex: 'male' },
      entry: [],
    }),
  );
  const { props } = makeProps(sealedNote);
  let tree: ReactTestRenderer.ReactTestRenderer | undefined;

  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(<NoteScreen {...props} />);
  });

  // Start playback and confirm emoji controls render
  expect(getRenderedText(tree!)).toContain('▶️');
  expect(getRenderedText(tree!)).toContain('⏪');
  expect(getRenderedText(tree!)).toContain('⏩');
  expect(getRenderedText(tree!)).toContain('🔄');

  await ReactTestRenderer.act(async () => {
    await tree!.root.findByProps({ accessibilityLabel: 'Play' }).props.onPress();
  });
  expect(Alert.alert).not.toHaveBeenCalled();
  expect(Sound.startPlayer).toHaveBeenCalledWith('/cache/rec1.m4a');
  expect(getRenderedText(tree!)).toContain('⏸️');

  // Progress update shows elapsed / total duration
  await ReactTestRenderer.act(async () => {
    mockPlayBackCb?.({ currentPosition: 12_000, duration: 40_000 });
  });
  expect(getRenderedText(tree!)).toMatch(/00:12\s*\/\s*00:40/);

  // Pause and resume
  await ReactTestRenderer.act(async () => {
    await tree!.root.findByProps({ accessibilityLabel: 'Pause' }).props.onPress();
  });
  expect(Sound.pausePlayer).toHaveBeenCalled();

  await ReactTestRenderer.act(async () => {
    await tree!.root.findByProps({ accessibilityLabel: 'Resume' }).props.onPress();
  });
  expect(Sound.resumePlayer).toHaveBeenCalled();

  // Rewind (-5s), Fast forward (+5s), and interactive progress bar seek
  await ReactTestRenderer.act(async () => {
    await tree!.root.findByProps({ accessibilityLabel: 'Rewind 5 seconds' }).props.onPress();
  });
  expect(Sound.seekToPlayer).toHaveBeenCalledWith(7_000);

  await ReactTestRenderer.act(async () => {
    await tree!.root.findByProps({ accessibilityLabel: 'Fast forward 5 seconds' }).props.onPress();
  });
  expect(Sound.seekToPlayer).toHaveBeenCalledWith(12_000);

  const seekBar = tree!.root.findByProps({ accessibilityLabel: 'Audio playback progress' });
  await ReactTestRenderer.act(async () => {
    seekBar.props.onLayout({ nativeEvent: { layout: { width: 200 } } });
  });
  await ReactTestRenderer.act(async () => {
    seekBar.props.onResponderGrant({ nativeEvent: { locationX: 100 } });
    await seekBar.props.onResponderRelease({ nativeEvent: { locationX: 100 } });
  });
  expect(Sound.seekToPlayer).toHaveBeenCalledWith(20_000);

  // Playback completion switches primary control to Play Again; Replay restarts from 0
  await ReactTestRenderer.act(async () => {
    mockEndCb?.({ currentPosition: 40_000, duration: 40_000 });
  });
  expect(tree!.root.findByProps({ accessibilityLabel: 'Play Again' })).toBeTruthy();

  await ReactTestRenderer.act(async () => {
    await tree!.root.findByProps({ accessibilityLabel: 'Replay recording from beginning' }).props.onPress();
  });
  expect(Sound.startPlayer).toHaveBeenCalledTimes(2);

  await ReactTestRenderer.act(async () => {
    tree?.unmount();
  });
}, 15000);
