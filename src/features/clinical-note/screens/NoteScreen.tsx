import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ComponentRef } from 'react';
import type {
  GestureResponderEvent,
  LayoutChangeEvent,
} from 'react-native';
import {
  ActivityIndicator,
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type {
  ClinicalNote,
  NoteEntry,
  PatientInfo,
  RootStackParamList,
} from '../../../core/types/types';
import Sound from 'react-native-nitro-sound';
import { amendNote, extractNote, generatePatientId } from '../services/api';
import { syncNoteWarnings } from '../nlp/offlineExtraction';
import {
  applyMedicalTermSuggestion,
  findMedicalTermSuggestions,
} from '../nlp/medicalTermCorrector';
import { saveHistoryItem } from '../../../core/storage/storage';
import { dispatchGeneratedJson } from '../../../core/pipeline/jsonPipeline';
import { WARNING_LABELS } from '../../export/utils/pdfPayload';
import Button from '../../../shared/components/Button';
import Card from '../../../shared/components/Card';
import ErrorState from '../../../shared/components/ErrorState';
import StatusBadge from '../../../shared/components/StatusBadge';
import { colors, font, radius, spacing } from '../../../core/theme/theme';

type Props = NativeStackScreenProps<RootStackParamList, 'Note'>;

const PRIOR_CONDITION_CHIPS = [
  'Diabetes',
  'Hypertension',
  'Asthma',
  'Cardiac Hx',
  'Metformin 500 mg daily',
  'Ecosprin 75 mg daily',
];

const syncPastHistoryInNote = (
  target: ClinicalNote,
  nextHistory: string[],
): ClinicalNote => ({
  ...target,
  historicalContext: nextHistory,
  handoverSummary: target.handoverSummary
    ? {
        ...target.handoverSummary,
        SAMPLE: {
          ...target.handoverSummary.SAMPLE,
          past_history: nextHistory,
        },
      }
    : target.handoverSummary,
});

export type HandoverValidationResult = {
  valid: boolean;
  patientName?: string;
  patientId?: string;
  gender?: string;
  medications: Record<number, { dose?: string; route?: string }>;
  firstErrorKey: string | null;
  errorCount: number;
};

const isMedicationDoseMissing = (
  entry: Extract<NoteEntry, { resource: 'MedicationAdministration' }>,
): boolean => {
  if (entry.dosage.value !== null && entry.dosage.value !== undefined) {
    return !Number.isFinite(entry.dosage.value) || entry.dosage.value <= 0;
  }
  return !(entry.dose || '').trim();
};

const isMedicationRouteMissing = (
  entry: Extract<NoteEntry, { resource: 'MedicationAdministration' }>,
): boolean => {
  if (entry.status === 'HOME_MED') {
    return false;
  }
  const route = (entry.dosage.route || entry.route || '').trim();
  return !route || route.toUpperCase() === 'UNSPECIFIED';
};

export const validateHandoverNote = (
  note: ClinicalNote,
): HandoverValidationResult => {
  const medications: Record<number, { dose?: string; route?: string }> = {};
  let firstErrorKey: string | null = null;
  let errorCount = 0;

  const markFirst = (key: string) => {
    if (!firstErrorKey) {
      firstErrorKey = key;
    }
    errorCount += 1;
  };

  let patientName: string | undefined;
  if (!(note.patient?.name || '').trim()) {
    patientName = 'Patient name is required.';
    markFirst('patientName');
  }

  let patientId: string | undefined;
  if (!(note.patient?.patient_id || '').trim()) {
    patientId = 'Patient identity is required.';
    markFirst('patientId');
  }

  let gender: string | undefined;
  const normalizedSex = (note.patient?.sex || '').trim().toLowerCase();
  if (normalizedSex !== 'male' && normalizedSex !== 'female') {
    gender = 'Gender is required.';
    markFirst('gender');
  }

  note.entry.forEach((item, index) => {
    if (item.resource !== 'MedicationAdministration') {
      return;
    }
    const medErr: { dose?: string; route?: string } = {};
    if (isMedicationDoseMissing(item)) {
      medErr.dose = 'Medication dose is required.';
      markFirst(`med-${index}-dose`);
    }
    if (isMedicationRouteMissing(item)) {
      medErr.route = 'Route of administration is required.';
      markFirst(`med-${index}-route`);
    }
    if (medErr.dose || medErr.route) {
      medications[index] = medErr;
    }
  });

  return {
    valid: errorCount === 0,
    patientName,
    patientId,
    gender,
    medications,
    firstErrorKey,
    errorCount,
  };
};

const formatMs = (ms: number): string => {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(totalSec / 60)
    .toString()
    .padStart(2, '0');
  const s = (totalSec % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
};

const formatRouteLabel = (route?: string): string => {
  const cleaned = (route || '').trim();
  if (!cleaned || cleaned.toUpperCase() === 'UNSPECIFIED') {
    return '';
  }
  return cleaned;
};

const formatDoseLabel = (entry: Extract<NoteEntry, { resource: 'MedicationAdministration' }>): string => {
  if (entry.dose && entry.dose.trim()) {
    return entry.dose.trim();
  }
  if (entry.dosage.value !== null && entry.dosage.value !== undefined) {
    return `${entry.dosage.value} ${entry.dosage.unit || ''}`.trim();
  }
  return '';
};

const summarize = (n: ClinicalNote) => {
  if (n.title) {
    return n.title;
  }
  const items = n.entry.map(e => {
    if (e.resource === 'MedicationAdministration') {
      return [e.drug, formatDoseLabel(e), formatRouteLabel(e.dosage.route || e.route)]
        .filter(Boolean)
        .join(' ');
    }
    return e.name;
  });
  return items.length > 0 ? items.join(' + ') : 'Clinical note';
};

const eventTone = (status?: string): 'success' | 'warning' => {
  const value = status?.toLowerCase() || '';
  return /administered|completed|performed|given/.test(value) ? 'success' : 'warning';
};

const formatReadableTime = (iso?: string): string => {
  if (!iso) {
    return '';
  }
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return iso;
  }
  return parsed.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

const ensureNoteHasPatientId = (target: ClinicalNote): ClinicalNote => {
  if ((target.patient?.patient_id || '').trim()) {
    return target;
  }
  return {
    ...target,
    patient: {
      ...(target.patient ?? {}),
      patient_id: generatePatientId(),
    },
  };
};

const formatPatientSummary = (patient?: PatientInfo | null): string | null => {
  if (!patient) {
    return null;
  }
  const parts: string[] = [];
  if (patient.age !== null && patient.age !== undefined) {
    parts.push(`${patient.age} ${patient.age_unit || 'years'}`);
  }
  if (patient.sex) {
    parts.push(patient.sex.charAt(0).toUpperCase() + patient.sex.slice(1));
  }
  if (patient.weight) {
    parts.push(`${patient.weight.value} ${patient.weight.unit}`);
  }
  return parts.length > 0 ? parts.join(' · ') : null;
};

export default function NoteScreen({ navigation, route }: Props) {
  const { transcript, savedNote, draftId, audioPath, audioSha256, verificationValid } = route.params;
  const insets = useSafeAreaInsets();
  const [note, setNote] = useState<ClinicalNote | null>(() =>
    savedNote ? ensureNoteHasPatientId(savedNote) : null,
  );
  const [playingAudio, setPlayingAudio] = useState(false);
  const [playPaused, setPlayPaused] = useState(false);
  const [playEnded, setPlayEnded] = useState(false);
  const [playPosMs, setPlayPosMs] = useState(0);
  const [playDurMs, setPlayDurMs] = useState(0);
  const [seekTrackWidth, setSeekTrackWidth] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [showTranscript, setShowTranscript] = useState(false);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [sealing, setSealing] = useState(false);
  const [draftNote, setDraftNote] = useState<ClinicalNote | null>(null);
  const [doseInputs, setDoseInputs] = useState<Record<number, string>>({});
  const [amendmentText, setAmendmentText] = useState('');
  const [safetyModalVisible, setSafetyModalVisible] = useState(false);
  const [safetyAckChecked, setSafetyAckChecked] = useState(false);
  const [quickHistoryText, setQuickHistoryText] = useState('');
  const [validationAttempted, setValidationAttempted] = useState(false);
  const [scrollRequestId, setScrollRequestId] = useState(0);
  const [currentVerificationValid, setCurrentVerificationValid] = useState<boolean | null | undefined>(
    verificationValid,
  );
  const startedExtractionRef = useRef(false);
  const scrollViewRef = useRef<ComponentRef<typeof ScrollView> | null>(null);
  const editCardYRef = useRef(0);
  const editFieldRelYRef = useRef<Record<string, number>>({});
  const medCardYRef = useRef<Record<number, number>>({});
  const medFieldRelYRef = useRef<Record<string, number>>({});
  const pendingScrollKeyRef = useRef<string | null>(null);
  const seekingRef = useRef(false);
  const playDurRef = useRef(0);
  useEffect(() => {
    playDurRef.current = playDurMs;
  }, [playDurMs]);
  const editedTranscriptSuggestions = useMemo(() => {
    if (!editing || !draftNote?.transcript?.trim()) {
      return [];
    }
    return findMedicalTermSuggestions(draftNote.transcript).slice(0, 5);
  }, [draftNote?.transcript, editing]);

  const criticalHazards = useMemo(() => {
    const source = editing && draftNote ? draftNote : note;
    if (!source) {
      return [];
    }
    const hazards: string[] = [];
    for (const conflict of source.allergyMedicationConflicts ?? []) {
      hazards.push(
        `ALLERGY CONFLICT (${conflict.severity}): ${conflict.medication} conflicts with ${conflict.allergen} allergy`,
      );
    }
    const highRiskCodes = new Set([
      'DOSE_OUT_OF_RANGE',
      'STRENGTH_MISMATCH',
      'UNUSUAL_ROUTE',
      'VERIFY_COMBINATION_DOSE',
    ]);
    for (const entry of source.entry) {
      if (entry.resource === 'MedicationAdministration') {
        for (const w of entry.warnings ?? []) {
          if (highRiskCodes.has(w)) {
            hazards.push(`${entry.drug}: ${WARNING_LABELS[w] || w}`);
          }
        }
      }
    }
    return Array.from(new Set(hazards));
  }, [draftNote, editing, note]);

  const load = useCallback((force = false) => {
    if (savedNote) {
      setNote(ensureNoteHasPatientId(savedNote));
      setError(null);
      setCurrentVerificationValid(verificationValid);
      return;
    }
    if (!force && startedExtractionRef.current) {
      return;
    }
    startedExtractionRef.current = true;
    setNote(null);
    setError(null);
    extractNote(transcript, draftId)
      .then(async n => {
        const enriched: ClinicalNote = ensureNoteHasPatientId({
          ...n,
          audioPath: n.audioPath ?? audioPath,
          audioSha256: n.audioSha256 ?? audioSha256,
        });
        setNote(enriched);
        const isOffline = !enriched.auditHash || enriched.auditHash === 'UNSEALED-OFFLINE';
        setCurrentVerificationValid(isOffline ? null : true);
        try {
          await dispatchGeneratedJson({
            note: enriched,
            title: summarize(enriched),
            transcript: enriched.transcript || transcript,
            status: isOffline ? 'pending' : 'local',
            previousId: draftId,
            audioPath: enriched.audioPath,
            audioSha256: enriched.audioSha256,
          });
        } catch (storageErr) {
          Alert.alert('Local cache warning', String(storageErr));
        }
      })
      .catch(e => {
        startedExtractionRef.current = false;
        setError(e?.message ?? 'Could not extract the handover note on-device.');
      });
  }, [audioPath, audioSha256, draftId, savedNote, transcript, verificationValid]);

  useEffect(() => {
    return () => {
      Sound.stopPlayer().catch(() => {});
      Sound.removePlayBackListener?.();
      Sound.removePlaybackEndListener();
    };
  }, []);

  useEffect(() => {
    if (!scrollRequestId || !pendingScrollKeyRef.current) {
      return;
    }
    const targetKey = pendingScrollKeyRef.current;
    const timer = setTimeout(() => {
      let targetY: number | undefined;
      if (targetKey in editFieldRelYRef.current) {
        targetY = editCardYRef.current + editFieldRelYRef.current[targetKey];
      } else if (targetKey in medFieldRelYRef.current) {
        const match = /^med-(\d+)-/.exec(targetKey);
        const cardY = match ? medCardYRef.current[Number(match[1])] || 0 : 0;
        targetY = cardY + medFieldRelYRef.current[targetKey];
      }
      if (typeof targetY === 'number' && scrollViewRef.current) {
        scrollViewRef.current.scrollTo({
          y: Math.max(0, targetY - spacing.md),
          animated: true,
        });
      }
      pendingScrollKeyRef.current = null;
    }, 100);
    return () => clearTimeout(timer);
  }, [scrollRequestId, editing]);

  useEffect(() => {
    load(false);
  }, [load]);

  const handleSaveDraft = async () => {
    try {
      await saveHistoryItem({
        id: draftId || `DRAFT-${Date.now()}`,
        title: transcript.length > 64 ? `${transcript.slice(0, 61)}...` : transcript,
        time: new Date().toISOString(),
        status: 'pending',
        transcript,
      });
      Alert.alert('Draft saved', 'Saved on this phone. Open Patients to finish it later.');
      navigation.popToTop();
    } catch (e) {
      Alert.alert('Could not save draft', String(e));
    }
  };

  const handleSealOfflineNote = async () => {
    if (!note) {
      return;
    }
    setSealing(true);
    try {
      const targetTranscript = note.transcript || transcript;
      const oldId = note.encounterId || draftId || '';
      const sealed = await extractNote(targetTranscript, oldId || undefined);
      setNote(sealed);
      setCurrentVerificationValid(true);
      await dispatchGeneratedJson({
        note: sealed,
        title: summarize(sealed),
        transcript: targetTranscript,
        status: 'local',
        previousId: oldId || undefined,
        audioPath: note?.audioPath ?? audioPath,
        audioSha256: note?.audioSha256 ?? audioSha256,
      });
      Alert.alert('Saved', 'Patient handover saved on this phone.');
    } catch (e) {
      Alert.alert('Save failed', e instanceof Error ? e.message : String(e));
    } finally {
      setSealing(false);
    }
  };

  const beginEdit = () => {
    if (!note) {
      return;
    }
    const copy = ensureNoteHasPatientId(
      JSON.parse(JSON.stringify(note)) as ClinicalNote,
    );
    const initialDoses: Record<number, string> = {};
    copy.entry = copy.entry.map((item, idx) => {
      if (item.resource !== 'MedicationAdministration') {
        return item;
      }
      const fallbackNum =
        item.dosage.value !== null &&
        item.dosage.value !== undefined &&
        Number.isFinite(item.dosage.value)
          ? item.dosage.value
          : item.dose?.match(/^\s*(\d+(?:\.\d+)?)/)?.[1]
          ? Number(item.dose.match(/^\s*(\d+(?:\.\d+)?)/)![1])
          : null;
      if (fallbackNum !== null && Number.isFinite(fallbackNum)) {
        initialDoses[idx] = String(fallbackNum);
      } else {
        initialDoses[idx] = '';
      }
      const resolvedUnit = (item.dosage.unit || item.unit || '').trim();
      const resolvedRoute = (item.dosage.route || item.route || 'UNSPECIFIED').trim() || 'UNSPECIFIED';
      return {
        ...item,
        dosage: {
          ...item.dosage,
          value: fallbackNum !== null && Number.isFinite(fallbackNum) ? fallbackNum : null,
          unit: resolvedUnit,
          route: resolvedRoute,
        },
        unit: resolvedUnit,
        route: resolvedRoute,
        dose:
          item.dose?.trim() ||
          (fallbackNum !== null && Number.isFinite(fallbackNum)
            ? `${fallbackNum} ${resolvedUnit}`.trim()
            : null),
      };
    });
    setDraftNote(copy);
    setDoseInputs(initialDoses);
    setAmendmentText('');
    setEditing(true);
  };

  const updateDraftEntry = (
    idx: number,
    patch: Partial<NoteEntry> | ((prev: NoteEntry) => NoteEntry),
  ) => {
    setDraftNote(curr => {
      if (!curr) {
        return curr;
      }
      const nextEntries = curr.entry.map((item, i) => {
        if (i !== idx) {
          return item;
        }
        return typeof patch === 'function'
          ? patch(item)
          : ({ ...item, ...patch } as NoteEntry);
      });
      return { ...curr, entry: nextEntries };
    });
  };

  const removeDraftEntry = (idx: number) => {
    setDraftNote(curr => {
      if (!curr) {
        return curr;
      }
      return { ...curr, entry: curr.entry.filter((_, i) => i !== idx) };
    });
    setDoseInputs(prev => {
      const next: Record<number, string> = {};
      Object.entries(prev).forEach(([k, v]) => {
        const num = Number(k);
        if (num < idx) {
          next[num] = v;
        } else if (num > idx) {
          next[num - 1] = v;
        }
      });
      return next;
    });
  };

  const persistUpdate = async (
    target: ClinicalNote,
    reviewStatus: 'EDITED' | 'APPROVED',
    overrideAmendmentNote?: string,
    options?: { silent?: boolean },
  ) => {
    setSaving(true);
    try {
      const normalizedPatient: PatientInfo | null | undefined = target.patient
        ? {
            ...target.patient,
            ...(target.patient.name !== undefined
              ? { name: target.patient.name?.trim() || null }
              : {}),
            ...(target.patient.patient_id !== undefined
              ? { patient_id: target.patient.patient_id?.trim() || null }
              : {}),
            ...(target.patient.sex !== undefined
              ? { sex: target.patient.sex?.trim() || null }
              : {}),
          }
        : target.patient;
      const normalizedTarget: ClinicalNote = editing
        ? (() => {
            const normalizedEntries: NoteEntry[] = target.entry.map((item, idx) => {
              if (item.resource !== 'MedicationAdministration') {
                return item;
              }
              const draftDoseText = doseInputs[idx];
              const rawValue =
                draftDoseText !== undefined
                  ? draftDoseText.trim()
                    ? Number(draftDoseText.trim())
                    : null
                  : item.dosage.value;
              const cleanValue =
                rawValue !== null && rawValue !== undefined && Number.isFinite(rawValue)
                  ? rawValue
                  : null;
              const cleanUnit = (item.dosage.unit || item.unit || '').trim();
              const rawRoute = (item.dosage.route || item.route || '').trim();
              const cleanRoute = rawRoute ? rawRoute : 'UNSPECIFIED';
              const cleanDose =
                cleanValue !== null
                  ? `${cleanValue} ${cleanUnit}`.trim()
                  : item.dose?.trim() || null;
              const cleanTime = (item.effectiveTime || '').trim() || 'Unspecified';
              return {
                ...item,
                dosage: {
                  value: cleanValue,
                  unit: cleanUnit,
                  route: cleanRoute,
                },
                dose: cleanDose,
                unit: cleanUnit,
                route: cleanRoute,
                effectiveTime: cleanTime,
                timing: cleanTime !== 'Unspecified' ? cleanTime : item.timing ?? null,
              };
            });
            const synced = syncNoteWarnings({
              entry: normalizedEntries,
              recordMetadata: target.recordMetadata,
              warnings: target.warnings,
            });
            return {
              ...target,
              patient: normalizedPatient,
              entry: synced.entry,
              warnings: synced.warnings,
            };
          })()
        : {
            ...target,
            patient: normalizedPatient,
          };
      const sealed =
        Boolean(normalizedTarget.auditHash?.trim()) &&
        normalizedTarget.auditHash !== 'UNSEALED-OFFLINE';
      const finalAmendmentNote = (overrideAmendmentNote ?? amendmentText).trim() || undefined;
      let updated: ClinicalNote;
      if (sealed && normalizedTarget.encounterId) {
        updated = await amendNote(
          normalizedTarget.encounterId,
          {
            reviewStatus,
            amendmentNote: finalAmendmentNote,
            transcript: normalizedTarget.transcript,
            title: summarize(normalizedTarget),
            entry: normalizedTarget.entry,
            observations: normalizedTarget.observations,
            vitals: normalizedTarget.vitals,
            alerts: normalizedTarget.alerts,
            historicalContext: normalizedTarget.historicalContext,
            handoverSummary: normalizedTarget.handoverSummary,
            patient: normalizedTarget.patient,
            chiefComplaint: normalizedTarget.chiefComplaint,
            disposition: normalizedTarget.disposition,
            warnings: normalizedTarget.warnings,
          },
          normalizedTarget,
        );
        setCurrentVerificationValid(true);
      } else {
        updated = {
          ...normalizedTarget,
          reviewStatus,
          amendmentNote: finalAmendmentNote || null,
          title: summarize(normalizedTarget),
        };
      }
      setNote(updated);
      setEditing(false);
      setDraftNote(null);
      setDoseInputs({});
      if (validateHandoverNote(updated).valid) {
        setValidationAttempted(false);
      }
      await dispatchGeneratedJson({
        note: updated,
        title: summarize(updated),
        transcript: updated.transcript || transcript,
        status: updated.auditHash === 'UNSEALED-OFFLINE' ? 'pending' : 'local',
        previousId: normalizedTarget.encounterId || draftId,
        audioPath: note?.audioPath ?? audioPath,
        audioSha256: note?.audioSha256 ?? audioSha256,
      });
      if (!options?.silent) {
        Alert.alert(
          reviewStatus === 'APPROVED' ? 'Signed off' : 'Changes saved',
          'Patient handover updated.',
        );
      }
    } catch (e) {
      Alert.alert('Save failed', e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  if (error) {
    return (
      <View style={styles.container}>
        <ScrollView contentContainerStyle={styles.content}>
          <ErrorState
            title="Could not create handover"
            message={error}
            hint="Try again, or save this note as a draft."
            onRetry={() => load(true)}
          />
          <Button title="Save Draft" variant="outline" onPress={handleSaveDraft} />
        </ScrollView>
      </View>
    );
  }

  if (!note) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={colors.primary} size="large" />
        <Text style={styles.loadingText}>Creating handover…</Text>
      </View>
    );
  }

  const activeNote = editing && draftNote ? draftNote : note;
  const validation = validateHandoverNote(activeNote);
  const replayPath = activeNote.audioPath ?? audioPath;

  const startAudioPlayback = async (initialSeekMs = 0) => {
    if (!replayPath) {
      return;
    }
    try {
      if (playingAudio) {
        await Sound.stopPlayer().catch(() => {});
      }
      Sound.removePlayBackListener?.();
      Sound.removePlaybackEndListener();
      Sound.setSubscriptionDuration?.(0.15);
      Sound.addPlayBackListener?.(e => {
        if (!seekingRef.current) {
          setPlayPosMs(Math.max(0, e.currentPosition));
        }
        if (e.duration > 0) {
          setPlayDurMs(e.duration);
        }
      });
      Sound.addPlaybackEndListener(e => {
        setPlayingAudio(false);
        setPlayPaused(false);
        setPlayEnded(true);
        const endDur = e?.duration > 0 ? e.duration : playDurRef.current;
        if (endDur > 0) {
          setPlayDurMs(endDur);
          setPlayPosMs(endDur);
        }
        Sound.removePlayBackListener?.();
      });
      await Sound.startPlayer(replayPath);
      setPlayingAudio(true);
      setPlayPaused(false);
      setPlayEnded(false);
      if (initialSeekMs > 0) {
        await Sound.seekToPlayer?.(initialSeekMs).catch(() => {});
        setPlayPosMs(initialSeekMs);
      } else {
        setPlayPosMs(0);
      }
    } catch (e) {
      setPlayingAudio(false);
      setPlayPaused(false);
      Alert.alert('Playback unavailable', String(e));
    }
  };

  const handlePlayPauseResume = async () => {
    if (!replayPath) {
      return;
    }
    try {
      if (playingAudio && !playPaused) {
        await Sound.pausePlayer();
        setPlayPaused(true);
        return;
      }
      if (playingAudio && playPaused) {
        await Sound.resumePlayer();
        setPlayPaused(false);
        return;
      }
      await startAudioPlayback(0);
    } catch (e) {
      setPlayingAudio(false);
      setPlayPaused(false);
      Alert.alert('Playback unavailable', String(e));
    }
  };

  const handleReplayFromStart = async () => {
    if (!replayPath) {
      return;
    }
    if (playingAudio) {
      try {
        await Sound.seekToPlayer(0);
        setPlayPosMs(0);
        setPlayEnded(false);
        if (playPaused) {
          await Sound.resumePlayer();
          setPlayPaused(false);
        }
        return;
      } catch {
        // Fall through to fresh restart.
      }
    }
    await startAudioPlayback(0);
  };

  const seekAudioToMs = async (targetMs: number) => {
    if (playDurMs <= 0) {
      return;
    }
    const clamped = Math.max(0, Math.min(playDurMs, Math.round(targetMs)));
    setPlayPosMs(clamped);
    setPlayEnded(false);
    if (playingAudio) {
      await Sound.seekToPlayer(clamped).catch(() => {});
    } else {
      await startAudioPlayback(clamped);
    }
  };

  const seekAudioRelative = async (deltaMs: number) => {
    if (playDurMs <= 0) {
      return;
    }
    await seekAudioToMs(playPosMs + deltaMs);
  };

  const positionFromTouch = (e: GestureResponderEvent): number => {
    if (seekTrackWidth <= 0 || playDurMs <= 0) {
      return 0;
    }
    const x = Math.max(0, Math.min(seekTrackWidth, e.nativeEvent.locationX));
    return Math.round((x / seekTrackWidth) * playDurMs);
  };

  const handleSeekBarGrant = (e: GestureResponderEvent) => {
    if (playDurMs <= 0 || seekTrackWidth <= 0) {
      return;
    }
    seekingRef.current = true;
    setPlayPosMs(positionFromTouch(e));
  };

  const handleSeekBarMove = (e: GestureResponderEvent) => {
    if (!seekingRef.current || playDurMs <= 0 || seekTrackWidth <= 0) {
      return;
    }
    setPlayPosMs(positionFromTouch(e));
  };

  const handleSeekBarRelease = async (e: GestureResponderEvent) => {
    if (!seekingRef.current) {
      return;
    }
    seekingRef.current = false;
    await seekAudioToMs(positionFromTouch(e));
  };

  const recordEditFieldLayout = (key: string, relY: number) => {
    editFieldRelYRef.current[key] = relY;
  };

  const recordMedFieldLayout = (key: string, relY: number) => {
    medFieldRelYRef.current[key] = relY;
  };

  const ensureValidOrFocusFirst = (target: ClinicalNote): boolean => {
    const result = validateHandoverNote(target);
    if (result.valid) {
      setValidationAttempted(false);
      return true;
    }
    setValidationAttempted(true);
    pendingScrollKeyRef.current = result.firstErrorKey;
    if (!editing) {
      beginEdit();
    }
    setScrollRequestId(id => id + 1);
    return false;
  };
  const hasSeal = Boolean(note.auditHash?.trim()) && note.auditHash !== 'UNSEALED-OFFLINE';
  const isTampered = currentVerificationValid === false;
  const sourceTranscript = activeNote.transcript || transcript;
  const patientSummary = formatPatientSummary(activeNote.patient);

  const selectedConditionKeys = new Set(
    (activeNote.historicalContext ?? []).map(item => item.trim().toLowerCase()),
  );

  const applyPriorHistoryUpdate = async (
    nextHist: string[],
    amendmentMessage: string,
  ) => {
    if (editing && draftNote) {
      setDraftNote(curr => (curr ? syncPastHistoryInNote(curr, nextHist) : curr));
      return;
    }
    if (!note) {
      return;
    }
    const updatedTarget = syncPastHistoryInNote(note, nextHist);
    await persistUpdate(updatedTarget, 'EDITED', amendmentMessage, { silent: true });
  };

  const handleAddPriorHistory = async (rawValue: string) => {
    const cleaned = rawValue.trim();
    if (!cleaned) {
      return;
    }
    const existing = activeNote.historicalContext ?? [];
    if (existing.some(x => x.trim().toLowerCase() === cleaned.toLowerCase())) {
      setQuickHistoryText('');
      return;
    }
    setQuickHistoryText('');
    await applyPriorHistoryUpdate(
      [...existing, cleaned],
      `Added prior history / home med: ${cleaned}`,
    );
  };

  const handleTogglePriorHistory = async (rawValue: string) => {
    const cleaned = rawValue.trim();
    if (!cleaned) {
      return;
    }
    const key = cleaned.toLowerCase();
    const existing = activeNote.historicalContext ?? [];
    if (existing.some(x => x.trim().toLowerCase() === key)) {
      const nextHist = existing.filter(x => x.trim().toLowerCase() !== key);
      await applyPriorHistoryUpdate(
        nextHist,
        `Removed prior history / home med: ${cleaned}`,
      );
      return;
    }
    await applyPriorHistoryUpdate(
      [...existing, cleaned],
      `Added prior history / home med: ${cleaned}`,
    );
  };

  const handleRemovePriorHistory = async (item: string, idx: number) => {
    const existing = activeNote.historicalContext ?? [];
    const nextHist = existing.filter((_, i) => i !== idx);
    await applyPriorHistoryUpdate(
      nextHist,
      `Removed prior history / home med: ${item}`,
    );
  };

  const handleApprovePress = () => {
    if (!ensureValidOrFocusFirst(note)) {
      return;
    }
    if (criticalHazards.length > 0) {
      setSafetyAckChecked(false);
      setSafetyModalVisible(true);
      return;
    }
    persistUpdate(note, 'APPROVED');
  };

  const handleExportPdf = () => {
    if (!ensureValidOrFocusFirst(note)) {
      return;
    }
    navigation.navigate('Pdf', {
      note,
      transcript: sourceTranscript,
      verificationValid: currentVerificationValid,
    });
  };

  const playbackProgressPct =
    playDurMs > 0 ? Math.max(0, Math.min(100, (playPosMs / playDurMs) * 100)) : 0;

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView
        ref={scrollViewRef}
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled">
        <Text style={styles.title}>{summarize(activeNote)}</Text>

        <View style={styles.topActionRow}>
          <StatusBadge
            label={activeNote.reviewStatus === 'APPROVED' ? 'Signed Off' : 'Review Needed'}
            tone={activeNote.reviewStatus === 'APPROVED' ? 'success' : 'warning'}
          />
          {!editing ? (
            <TouchableOpacity
              style={styles.editToggle}
              onPress={beginEdit}
              accessibilityRole="button"
              accessibilityLabel="Edit note">
              <Text style={styles.editToggleText}>Edit</Text>
            </TouchableOpacity>
          ) : null}
        </View>

        {isTampered ? (
          <Card style={styles.auditCardTampered}>
            <StatusBadge label="Warning" tone="danger" />
            <Text style={styles.alertLine}>Record integrity issue — contact admin</Text>
          </Card>
        ) : null}

        {activeNote.allergyMedicationConflicts && activeNote.allergyMedicationConflicts.length > 0 ? (
          <Card style={styles.conflictCard}>
            <StatusBadge label="Allergy–Drug Conflict" tone="danger" />
            {activeNote.allergyMedicationConflicts.map((c, idx) => (
              <Text key={`${c.medication}-${c.allergen}-${idx}`} style={styles.conflictLine}>
                {c.medication.toUpperCase()} conflicts with {c.allergen.toUpperCase()} allergy ({c.severity})
              </Text>
            ))}
            <Text style={styles.conflictHint}>
              Review and confirm before signing off.
            </Text>
          </Card>
        ) : null}

        {activeNote.allergiesStructured && activeNote.allergiesStructured.length > 0 ? (
          <Card style={styles.alertCard}>
            <StatusBadge label="Allergies" tone="danger" />
            {activeNote.allergiesStructured.map((alg, idx) => (
              <Text key={`${alg.allergen}-${idx}`} style={styles.alertLine}>
                • {alg.allergen}
                {alg.reaction ? ` — ${alg.reaction}` : ''} ({alg.severity})
              </Text>
            ))}
          </Card>
        ) : null}

        {activeNote.alerts && activeNote.alerts.length > 0 ? (
          <Card style={styles.alertCard}>
            <StatusBadge label="Critical Alerts" tone="danger" />
            {activeNote.alerts.map(alertText => (
              <Text key={alertText} style={styles.alertLine}>! {alertText}</Text>
            ))}
          </Card>
        ) : null}

        <Card style={styles.identityCard}>
          <Text style={styles.cardHeading}>Patient Summary</Text>
          {patientSummary ? (
            <View style={styles.identityRow}>
              <Text style={styles.identityLabel}>Patient</Text>
              <Text style={styles.identityValue}>{patientSummary}</Text>
            </View>
          ) : null}
          <View style={styles.identityRow}>
            <Text style={styles.identityLabel}>
              Name <Text style={styles.requiredAsterisk}>*</Text>
            </Text>
            <Text
              style={[
                styles.identityValue,
                !activeNote.patient?.name?.trim() && styles.missingValueText,
              ]}>
              {activeNote.patient?.name?.trim() || 'Required'}
            </Text>
          </View>
          {!editing && validationAttempted && validation.patientName ? (
            <Text style={styles.fieldError}>{validation.patientName}</Text>
          ) : null}
          <View style={styles.identityRow}>
            <Text style={styles.identityLabel}>
              Patient Identity <Text style={styles.requiredAsterisk}>*</Text>
            </Text>
            <Text
              selectable={false}
              style={[
                styles.identityValue,
                styles.identityIdValue,
                !activeNote.patient?.patient_id?.trim() && styles.missingValueText,
              ]}>
              {activeNote.patient?.patient_id?.trim() || 'Auto-generating…'}
            </Text>
          </View>
          {!editing && validationAttempted && validation.patientId ? (
            <Text style={styles.fieldError}>{validation.patientId}</Text>
          ) : null}
          <View style={styles.identityRow}>
            <Text style={styles.identityLabel}>
              Gender <Text style={styles.requiredAsterisk}>*</Text>
            </Text>
            <Text
              style={[
                styles.identityValue,
                !activeNote.patient?.sex?.trim() && styles.missingValueText,
              ]}>
              {activeNote.patient?.sex?.trim() || 'Required'}
            </Text>
          </View>
          {!editing && validationAttempted && validation.gender ? (
            <Text style={styles.fieldError}>{validation.gender}</Text>
          ) : null}
          {activeNote.chiefComplaint ? (
            <View style={styles.identityRow}>
              <Text style={styles.identityLabel}>Chief Complaint</Text>
              <Text style={styles.identityValue}>{activeNote.chiefComplaint}</Text>
            </View>
          ) : null}
          {activeNote.patient?.allergy_status ? (
            <View style={styles.identityRow}>
              <Text style={styles.identityLabel}>Allergies</Text>
              <Text style={styles.identityValue}>{activeNote.patient.allergy_status}</Text>
            </View>
          ) : null}
          {activeNote.patient?.pregnancy_status ? (
            <View style={styles.identityRow}>
              <Text style={styles.identityLabel}>Pregnancy</Text>
              <Text style={styles.identityValue}>
                {activeNote.patient.pregnancy_status === 'pregnant' ? 'Pregnant' : 'Not pregnant'}
              </Text>
            </View>
          ) : null}
          {activeNote.patient?.language ? (
            <View style={styles.identityRow}>
              <Text style={styles.identityLabel}>Language</Text>
              <Text style={styles.identityValue}>{activeNote.patient.language}</Text>
            </View>
          ) : null}
          {activeNote.unit ? (
            <View style={styles.identityRow}>
              <Text style={styles.identityLabel}>Unit</Text>
              <Text style={styles.identityValue}>{activeNote.unit}</Text>
            </View>
          ) : null}
          {activeNote.clinician ? (
            <View style={styles.identityRow}>
              <Text style={styles.identityLabel}>Paramedic</Text>
              <Text style={styles.identityValue}>{activeNote.clinician}</Text>
            </View>
          ) : null}
          {activeNote.timestamp ? (
            <View style={styles.identityRow}>
              <Text style={styles.identityLabel}>Time</Text>
              <Text style={styles.identityValue}>{formatReadableTime(activeNote.timestamp)}</Text>
            </View>
          ) : null}
          {activeNote.incident?.location ? (
            <View style={styles.identityRow}>
              <Text style={styles.identityLabel}>Location</Text>
              <Text style={styles.identityValue}>{activeNote.incident.location}</Text>
            </View>
          ) : null}
          {activeNote.incident?.eta ? (
            <View style={styles.identityRow}>
              <Text style={styles.identityLabel}>ETA</Text>
              <Text style={styles.identityValue}>{activeNote.incident.eta}</Text>
            </View>
          ) : null}
          {activeNote.incident?.transport_priority ? (
            <View style={styles.identityRow}>
              <Text style={styles.identityLabel}>Priority</Text>
              <Text style={styles.identityValue}>{activeNote.incident.transport_priority}</Text>
            </View>
          ) : null}
          {activeNote.disposition ? (
            <View style={styles.identityRow}>
              <Text style={styles.identityLabel}>Destination</Text>
              <Text style={styles.identityValue}>{activeNote.disposition}</Text>
            </View>
          ) : null}
        </Card>

        {editing && draftNote ? (
          <View
            onLayout={(e: LayoutChangeEvent) => {
              editCardYRef.current = e.nativeEvent.layout.y;
            }}>
            <Card style={styles.editCard}>
              <Text style={styles.sectionTitle}>Patient Details</Text>
              {validationAttempted && !validation.valid ? (
                <Text style={styles.validationBanner}>
                  Complete {validation.errorCount} required field(s) marked with * before exporting PDF or signing off.
                </Text>
              ) : null}
              <View
                onLayout={(e: LayoutChangeEvent) =>
                  recordEditFieldLayout('patientName', e.nativeEvent.layout.y)
                }>
                <Text style={styles.fieldLabel}>
                  Patient Name <Text style={styles.requiredAsterisk}>*</Text>
                </Text>
                <TextInput
                  style={[
                    styles.input,
                    validationAttempted && validation.patientName && styles.inputError,
                  ]}
                  value={draftNote.patient?.name || ''}
                  onChangeText={val =>
                    setDraftNote(curr =>
                      curr
                        ? {
                            ...curr,
                            patient: { ...(curr.patient ?? {}), name: val || null },
                          }
                        : curr,
                    )
                  }
                  placeholder="e.g. Ramesh Rao"
                  placeholderTextColor={colors.textMuted}
                  accessibilityLabel="Patient Name"
                />
                {validationAttempted && validation.patientName ? (
                  <Text style={styles.fieldError}>{validation.patientName}</Text>
                ) : null}
              </View>
              <View
                onLayout={(e: LayoutChangeEvent) =>
                  recordEditFieldLayout('patientId', e.nativeEvent.layout.y)
                }>
                <Text style={styles.fieldLabel}>
                  Patient Identity <Text style={styles.requiredAsterisk}>*</Text>
                </Text>
                <View
                  style={[styles.input, styles.readOnlyInput]}
                  accessibilityRole="text"
                  accessibilityLabel="Patient Identity (read-only)"
                  accessibilityState={{ disabled: true }}>
                  <Text selectable={false} style={styles.readOnlyText}>
                    {draftNote.patient?.patient_id || ''}
                  </Text>
                  <Text style={styles.readOnlyBadge}>Auto-generated</Text>
                </View>
                {validationAttempted && validation.patientId ? (
                  <Text style={styles.fieldError}>{validation.patientId}</Text>
                ) : null}
              </View>
              <Text style={styles.fieldLabel}>Age</Text>
              <TextInput
                style={styles.input}
                keyboardType="numeric"
                value={draftNote.patient?.age !== null && draftNote.patient?.age !== undefined ? String(draftNote.patient.age) : ''}
                onChangeText={val =>
                  setDraftNote(curr =>
                    curr
                      ? {
                          ...curr,
                          patient: {
                            ...(curr.patient ?? {}),
                            age: val.trim() ? Number(val.replace(/[^\d]/g, '')) : null,
                            age_unit: curr.patient?.age_unit || 'years',
                          },
                        }
                      : curr,
                  )
                }
                placeholder="e.g. 45"
                placeholderTextColor={colors.textMuted}
              />
              <View
                onLayout={(e: LayoutChangeEvent) =>
                  recordEditFieldLayout('gender', e.nativeEvent.layout.y)
                }>
                <Text style={styles.fieldLabel}>
                  Gender <Text style={styles.requiredAsterisk}>*</Text>
                </Text>
                <View
                  style={styles.genderOptionRow}
                  accessibilityRole="radiogroup"
                  accessibilityLabel="Gender">
                  {(['male', 'female'] as const).map(option => {
                    const selected =
                      (draftNote.patient?.sex || '').trim().toLowerCase() ===
                      option;
                    const label = option === 'male' ? 'Male' : 'Female';
                    return (
                      <TouchableOpacity
                        key={option}
                        style={[
                          styles.genderOption,
                          selected && styles.genderOptionSelected,
                          validationAttempted &&
                            validation.gender &&
                            !selected &&
                            styles.inputError,
                        ]}
                        onPress={() =>
                          setDraftNote(curr =>
                            curr
                              ? {
                                  ...curr,
                                  patient: {
                                    ...(curr.patient ?? {}),
                                    sex: option,
                                  },
                                }
                              : curr,
                          )
                        }
                        accessibilityRole="radio"
                        accessibilityState={{ checked: selected }}
                        accessibilityLabel={label}>
                        <View
                          style={[
                            styles.radioDot,
                            selected && styles.radioDotSelected,
                          ]}
                        />
                        <Text
                          style={[
                            styles.genderOptionText,
                            selected && styles.genderOptionTextSelected,
                          ]}>
                          {label}
                        </Text>
                      </TouchableOpacity>
                    );
                  })}
                </View>
                {validationAttempted && validation.gender ? (
                  <Text style={styles.fieldError}>{validation.gender}</Text>
                ) : null}
              </View>
              <Text style={styles.fieldLabel}>Chief Complaint</Text>
              <TextInput
                style={styles.input}
                value={draftNote.chiefComplaint || ''}
                onChangeText={val =>
                  setDraftNote(curr => (curr ? { ...curr, chiefComplaint: val } : curr))
                }
                placeholder="e.g. chest pain"
                placeholderTextColor={colors.textMuted}
              />
              <Text style={styles.fieldLabel}>Destination</Text>
              <TextInput
                style={styles.input}
                value={draftNote.disposition || ''}
                onChangeText={val =>
                  setDraftNote(curr => (curr ? { ...curr, disposition: val } : curr))
                }
                placeholder="e.g. City General ED"
                placeholderTextColor={colors.textMuted}
              />
              <Text style={styles.fieldLabel}>Reason for Edit (Optional)</Text>
              <TextInput
                style={styles.input}
                value={amendmentText}
                onChangeText={setAmendmentText}
                placeholder="Note any correction"
                placeholderTextColor={colors.textMuted}
              />
            </Card>
          </View>
        ) : null}

        {activeNote.vitals && activeNote.vitals.length > 0 ? (
          <Card>
            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>Vitals</Text>
              <StatusBadge
                label={activeNote.vitals.some(v => v.abnormal) ? 'Check' : 'Recorded'}
                tone={activeNote.vitals.some(v => v.abnormal) ? 'warning' : 'success'}
              />
            </View>
            <View style={styles.vitalsGrid}>
              {activeNote.vitals.map((v, idx) => (
                <View
                  key={`${v.label}-${v.value}-${idx}`}
                  style={[
                    styles.vitalTile,
                    v.severity === 'CRIT'
                      ? styles.vitalTileAbnormal
                      : v.abnormal
                      ? styles.vitalTileWarn
                      : undefined,
                  ]}>
                  <Text style={styles.vitalLabel}>{v.label}</Text>
                  <Text
                    style={[
                      styles.vitalValue,
                      v.severity === 'CRIT'
                        ? styles.vitalValueAbnormal
                        : v.abnormal
                        ? styles.vitalValueWarn
                        : undefined,
                    ]}>
                    {v.value} {v.unit}
                  </Text>
                  {v.time ? <Text style={styles.vitalTime}>{v.time}</Text> : null}
                  {v.abnormal ? (
                    <Text
                      style={
                        v.severity === 'CRIT' ? styles.abnormalFlag : styles.warnFlag
                      }>
                      {v.severity || 'HIGH'}
                    </Text>
                  ) : null}
                </View>
              ))}
            </View>
          </Card>
        ) : null}

        <Card>
          <Text style={styles.sectionTitle}>Prior Conditions &amp; Home Meds</Text>
          {(activeNote.homeMedications?.length ?? 0) > 0 ? (
            activeNote.homeMedications!.map((hm, idx) => (
              <Text key={`${hm.drug}-${idx}`} style={styles.bodyLine}>
                • <Text style={styles.detailValue}>{hm.drug}</Text>
                {hm.dose ? <Text style={styles.detailValue}>{` — ${hm.dose}`}</Text> : null}
                {formatRouteLabel(hm.route) ? ` (${formatRouteLabel(hm.route)})` : ''}
                {hm.frequency ? ` · ${hm.frequency}` : ''}
              </Text>
            ))
          ) : null}
          {(activeNote.historicalContext?.length ?? 0) > 0 ? (
            <View style={styles.selectedConditionList}>
              {activeNote.historicalContext!.map((item, idx) => (
                <View key={`${item}-${idx}`} style={styles.selectedConditionRow}>
                  <Text style={styles.selectedConditionText}>• {item}</Text>
                  <TouchableOpacity
                    style={[styles.removeConditionBtn, saving && styles.quickAddBtnDisabled]}
                    disabled={saving}
                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                    onPress={() => handleRemovePriorHistory(item, idx)}
                    accessibilityRole="button"
                    accessibilityLabel={`Remove ${item}`}>
                    <Text style={styles.removeConditionIcon}>×</Text>
                  </TouchableOpacity>
                </View>
              ))}
            </View>
          ) : (activeNote.homeMedications?.length ?? 0) === 0 ? (
            <Text style={styles.quickHint}>
              None recorded yet. Tap to add:
            </Text>
          ) : null}
          <View style={styles.quickChipRow}>
            {PRIOR_CONDITION_CHIPS.map(chip => {
              const isSelected = selectedConditionKeys.has(chip.trim().toLowerCase());
              return (
                <TouchableOpacity
                  key={chip}
                  style={[styles.quickChip, isSelected && styles.quickChipSelected]}
                  disabled={saving}
                  onPress={() => handleTogglePriorHistory(chip)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: isSelected }}
                  accessibilityLabel={isSelected ? `Remove ${chip}` : `Add ${chip}`}>
                  <Text
                    style={[
                      styles.quickChipText,
                      isSelected && styles.quickChipTextSelected,
                    ]}>
                    {isSelected ? `${chip}  ×` : `+ ${chip}`}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
          <View style={styles.quickAddRow}>
            <TextInput
              style={[styles.input, styles.quickInput]}
              value={quickHistoryText}
              onChangeText={setQuickHistoryText}
              placeholder="Add condition or daily med..."
              placeholderTextColor={colors.textMuted}
              accessibilityLabel="Add prior condition or home medication"
            />
            <TouchableOpacity
              style={[styles.quickAddBtn, (!quickHistoryText.trim() || saving) && styles.quickAddBtnDisabled]}
              disabled={!quickHistoryText.trim() || saving}
              onPress={() => handleAddPriorHistory(quickHistoryText)}
              accessibilityRole="button"
              accessibilityLabel="Save prior condition or home medication">
              <Text style={styles.quickAddBtnText}>Add</Text>
            </TouchableOpacity>
          </View>
        </Card>

        {activeNote.warnings && activeNote.warnings.length > 0 ? (
          <Card style={styles.warningCard}>
            <StatusBadge label="Check These Details" tone="warning" />
            {activeNote.warnings.map(warning => (
              <Text key={warning} style={styles.bodyLine}>
                • {WARNING_LABELS[warning] || warning}
              </Text>
            ))}
          </Card>
        ) : null}

        <Text style={styles.sectionTitle}>Medications & Procedures</Text>
        {activeNote.entry.length === 0 ? (
          <Card>
            <StatusBadge label="NO EVENTS EXTRACTED" tone="warning" />
            <Text style={styles.bodyLine}>
              No medication or procedure events were matched. Source dictation is preserved for review and PDF export.
            </Text>
          </Card>
        ) : (
          activeNote.entry.map((entry, index) => {
            const medError = validation.medications[index];
            return (
              <View
                key={`${entry.resource}-${index}-${entry.resource === 'MedicationAdministration' ? entry.drug : entry.name}`}
                onLayout={(e: LayoutChangeEvent) => {
                  medCardYRef.current[index] = e.nativeEvent.layout.y;
                }}>
                <Card
                  style={
                    validationAttempted && medError ? styles.cardError : undefined
                  }>
                  {entry.resource === 'MedicationAdministration' ? (
                    <>
                      <View style={styles.sectionHeader}>
                        <StatusBadge label={entry.status || 'MEDICATION'} tone={eventTone(entry.status)} />
                        {editing ? (
                          <TouchableOpacity onPress={() => removeDraftEntry(index)} accessibilityRole="button">
                            <Text style={styles.deleteText}>REMOVE</Text>
                          </TouchableOpacity>
                        ) : null}
                      </View>
                      {editing ? (
                        <>
                          <Text style={styles.fieldLabel}>MEDICATION</Text>
                          <TextInput
                            style={styles.input}
                            value={entry.drug}
                            onChangeText={val => updateDraftEntry(index, { drug: val })}
                          />
                          <View
                            style={styles.inlineRow}
                            onLayout={(e: LayoutChangeEvent) =>
                              recordMedFieldLayout(
                                `med-${index}-dose`,
                                e.nativeEvent.layout.y,
                              )
                            }>
                            <View style={styles.inlineHalf}>
                              <Text style={styles.fieldLabel}>
                                DOSE <Text style={styles.requiredAsterisk}>*</Text>
                              </Text>
                              <TextInput
                                style={[
                                  styles.input,
                                  validationAttempted && medError?.dose && styles.inputError,
                                ]}
                                keyboardType="decimal-pad"
                                value={
                                  doseInputs[index] !== undefined
                                    ? doseInputs[index]
                                    : entry.dosage.value !== null &&
                                      entry.dosage.value !== undefined &&
                                      Number.isFinite(entry.dosage.value)
                                    ? String(entry.dosage.value)
                                    : ''
                                }
                                accessibilityLabel={`Medication ${index + 1} dose`}
                                onChangeText={val => {
                                  setDoseInputs(prev => ({ ...prev, [index]: val }));
                                  const trimmed = val.trim();
                                  const parsed = trimmed ? Number(trimmed) : null;
                                  const nextVal =
                                    parsed !== null && Number.isFinite(parsed) ? parsed : null;
                                  updateDraftEntry(index, prev => {
                                    if (prev.resource !== 'MedicationAdministration') {
                                      return prev;
                                    }
                                    const nextDose =
                                      nextVal !== null
                                        ? `${nextVal} ${prev.dosage.unit || ''}`.trim()
                                        : null;
                                    return {
                                      ...prev,
                                      dosage: {
                                        ...prev.dosage,
                                        value: nextVal,
                                      },
                                      dose: nextDose,
                                    };
                                  });
                                }}
                              />
                              {validationAttempted && medError?.dose ? (
                                <Text style={styles.fieldError}>{medError.dose}</Text>
                              ) : null}
                            </View>
                            <View style={styles.inlineHalf}>
                              <Text style={styles.fieldLabel}>UNIT</Text>
                              <TextInput
                                style={styles.input}
                                value={entry.dosage.unit || entry.unit || ''}
                                accessibilityLabel={`Medication ${index + 1} unit`}
                                onChangeText={val => {
                                  updateDraftEntry(index, prev => {
                                    if (prev.resource !== 'MedicationAdministration') {
                                      return prev;
                                    }
                                    const nextDose =
                                      prev.dosage.value !== null &&
                                      prev.dosage.value !== undefined &&
                                      Number.isFinite(prev.dosage.value)
                                        ? `${prev.dosage.value} ${val}`.trim()
                                        : null;
                                    return {
                                      ...prev,
                                      dosage: { ...prev.dosage, unit: val },
                                      unit: val,
                                      dose: nextDose,
                                    };
                                  });
                                }}
                              />
                            </View>
                          </View>
                          <View
                            onLayout={(e: LayoutChangeEvent) =>
                              recordMedFieldLayout(
                                `med-${index}-route`,
                                e.nativeEvent.layout.y,
                              )
                            }>
                            <Text style={styles.fieldLabel}>
                              ROUTE{' '}
                              {entry.status === 'HOME_MED' ? null : (
                                <Text style={styles.requiredAsterisk}>*</Text>
                              )}
                            </Text>
                            <TextInput
                              style={[
                                styles.input,
                                validationAttempted && medError?.route && styles.inputError,
                              ]}
                              value={formatRouteLabel(entry.dosage.route || entry.route)}
                              placeholder={
                                entry.status === 'HOME_MED'
                                  ? 'Optional for home med (e.g. PO)'
                                  : 'e.g. PO, IV, SL, Nebulized'
                              }
                              placeholderTextColor={colors.textMuted}
                              accessibilityLabel={`Medication ${index + 1} route`}
                              onChangeText={val =>
                                updateDraftEntry(index, prev => {
                                  if (prev.resource !== 'MedicationAdministration') {
                                    return prev;
                                  }
                                  return {
                                    ...prev,
                                    dosage: {
                                      ...prev.dosage,
                                      route: val || 'UNSPECIFIED',
                                    },
                                    route: val || 'UNSPECIFIED',
                                  };
                                })
                              }
                            />
                            {validationAttempted && medError?.route ? (
                              <Text style={styles.fieldError}>{medError.route}</Text>
                            ) : null}
                          </View>
                          <View>
                            <Text style={styles.fieldLabel}>TIME</Text>
                            <TextInput
                              style={styles.input}
                              value={entry.effectiveTime}
                              accessibilityLabel={`Medication ${index + 1} time`}
                              onChangeText={val =>
                                updateDraftEntry(index, {
                                  effectiveTime: val,
                                  timing: val,
                                })
                              }
                            />
                          </View>
                        </>
                      ) : (
                        <>
                          <Text style={styles.eventTitle}>{entry.drug}</Text>
                          {entry.spokenPhrase || entry.brandName ? (
                            <Text style={styles.brandTrace}>
                              Spoken: "{entry.spokenPhrase || entry.brandName}"
                            </Text>
                          ) : null}
                          <View style={styles.eventDetails}>
                            <Text style={styles.detailLabel}>
                              DOSE <Text style={styles.requiredAsterisk}>*</Text>
                            </Text>
                            <Text
                              style={[
                                styles.detailValue,
                                validationAttempted && medError?.dose && styles.missingValueText,
                              ]}>
                              {formatDoseLabel(entry) || 'Required'}
                            </Text>
                          </View>
                          {validationAttempted && medError?.dose ? (
                            <Text style={styles.fieldError}>{medError.dose}</Text>
                          ) : null}
                          <View style={styles.eventDetails}>
                            <Text style={styles.detailLabel}>
                              ROUTE{' '}
                              {entry.status === 'HOME_MED' ? null : (
                                <Text style={styles.requiredAsterisk}>*</Text>
                              )}
                            </Text>
                            <Text
                              style={[
                                styles.detailValue,
                                validationAttempted && medError?.route && styles.missingValueText,
                              ]}>
                              {formatRouteLabel(entry.dosage.route || entry.route) ||
                                (entry.status === 'HOME_MED'
                                  ? 'Not specified (home med)'
                                  : 'Required')}
                            </Text>
                          </View>
                          {validationAttempted && medError?.route ? (
                            <Text style={styles.fieldError}>{medError.route}</Text>
                          ) : null}
                          {entry.frequency ? (
                            <View style={styles.eventDetails}>
                              <Text style={styles.detailLabel}>FREQ</Text>
                              <Text style={styles.detailValue}>{entry.frequency}</Text>
                            </View>
                          ) : null}
                          {entry.reason ? <Text style={styles.bodyLine}>Reason: {entry.reason}</Text> : null}
                          <Text style={styles.bodyLine}>Time: {entry.effectiveTime}</Text>
                        </>
                      )}
                    </>
                  ) : (
                    <>
                      <View style={styles.sectionHeader}>
                        <StatusBadge label={entry.status || 'PROCEDURE'} tone={eventTone(entry.status)} />
                        {editing ? (
                          <TouchableOpacity onPress={() => removeDraftEntry(index)} accessibilityRole="button">
                            <Text style={styles.deleteText}>REMOVE</Text>
                          </TouchableOpacity>
                        ) : null}
                      </View>
                      {editing ? (
                        <>
                          <Text style={styles.fieldLabel}>PROCEDURE</Text>
                          <TextInput
                            style={styles.input}
                            value={entry.name}
                            onChangeText={val => updateDraftEntry(index, { name: val })}
                          />
                          <Text style={styles.fieldLabel}>DETAILS</Text>
                          <TextInput
                            style={styles.input}
                            value={entry.details || ''}
                            onChangeText={val => updateDraftEntry(index, { details: val || null })}
                          />
                          <Text style={styles.fieldLabel}>TIME</Text>
                          <TextInput
                            style={styles.input}
                            value={entry.performedTime}
                            onChangeText={val => updateDraftEntry(index, { performedTime: val })}
                          />
                        </>
                      ) : (
                        <>
                          <Text style={styles.eventTitle}>{entry.name}</Text>
                          {entry.details ? <Text style={styles.bodyLine}>{entry.details}</Text> : null}
                          <Text style={styles.bodyLine}>Time: {entry.performedTime}</Text>
                          {entry.confirmationTime ? (
                            <Text style={styles.bodyLine}>Confirmed: {entry.confirmationTime}</Text>
                          ) : null}
                        </>
                      )}
                    </>
                  )}
                  {entry.warnings && entry.warnings.length > 0 ? (
                    <Text style={styles.itemWarning}>
                      Flags: {entry.warnings.map(w => WARNING_LABELS[w] || w).join('; ')}
                    </Text>
                  ) : null}
                </Card>
              </View>
            );
          })
        )}

        {activeNote.observations && activeNote.observations.length > 0 ? (
          <Card>
            <Text style={styles.sectionTitle}>Clinical Observations</Text>
            {activeNote.observations.map((observation, idx) => (
              <View key={`${observation.observation}-${idx}`} style={styles.observation}>
                <Text style={styles.eventTitle}>
                  {observation.observation} — {observation.status}
                </Text>
                {observation.time && observation.time !== 'Unspecified' ? (
                  <Text style={styles.vitalTime}>Time: {observation.time}</Text>
                ) : null}
                <Text style={styles.bodyLine}>{observation.sourceText}</Text>
              </View>
            ))}
          </Card>
        ) : null}

        {activeNote.handoverSummary ? (
          <Card>
            <Text style={styles.sectionTitle}>Summary Notes</Text>
            <Text style={styles.bodyLine}>
              S: {activeNote.handoverSummary.SAMPLE.symptoms.join(', ') || 'None noted'}
            </Text>
            <Text style={styles.bodyLine}>
              A: {activeNote.handoverSummary.SAMPLE.allergies.join(', ') || activeNote.patient?.allergy_status || 'Unknown'}
            </Text>
            <Text style={styles.bodyLine}>
              M: {activeNote.handoverSummary.SAMPLE.medications.join(', ') || 'None'}
            </Text>
            <Text style={styles.bodyLine}>
              P: {activeNote.handoverSummary.SAMPLE.past_history.join(', ') || 'None'}
            </Text>
            {activeNote.handoverSummary.SAMPLE.last_oral_intake ? (
              <Text style={styles.bodyLine}>
                L: {activeNote.handoverSummary.SAMPLE.last_oral_intake}
              </Text>
            ) : null}
            {activeNote.handoverSummary.SAMPLE.events_leading_up ? (
              <Text style={styles.bodyLine}>
                E: {activeNote.handoverSummary.SAMPLE.events_leading_up}
              </Text>
            ) : null}
            {activeNote.handoverSummary.MIST.mechanism ? (
              <Text style={styles.bodyLine}>
                Mechanism: {activeNote.handoverSummary.MIST.mechanism}
              </Text>
            ) : null}
            {activeNote.handoverSummary.MIST.injuries_or_illness.length > 0 ? (
              <Text style={styles.bodyLine}>
                Injuries/Illness: {activeNote.handoverSummary.MIST.injuries_or_illness.join(', ')}
              </Text>
            ) : null}
            {activeNote.handoverSummary.MIST.signs_vitals.length > 0 ? (
              <Text style={styles.bodyLine}>
                Signs/Vitals: {activeNote.handoverSummary.MIST.signs_vitals.join(', ')}
              </Text>
            ) : null}
            {activeNote.handoverSummary.MIST.treatments.length > 0 ? (
              <Text style={styles.bodyLine}>
                Treatments: {activeNote.handoverSummary.MIST.treatments.join(', ')}
              </Text>
            ) : null}
          </Card>
        ) : null}

        {replayPath ? (
          <Card>
            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>Recorded Audio</Text>
              <Text style={styles.audioTimeText} accessibilityLabel="Audio playback time">
                {formatMs(playPosMs)} / {formatMs(playDurMs)}
              </Text>
            </View>
            <View
              style={styles.seekTouchArea}
              onLayout={(e: LayoutChangeEvent) =>
                setSeekTrackWidth(e.nativeEvent.layout.width)
              }
              onStartShouldSetResponder={() => true}
              onMoveShouldSetResponder={() => true}
              onResponderGrant={handleSeekBarGrant}
              onResponderMove={handleSeekBarMove}
              onResponderRelease={handleSeekBarRelease}
              accessibilityRole="adjustable"
              accessibilityLabel="Audio playback progress"
              accessibilityValue={{
                min: 0,
                max: Math.max(1, Math.round(playDurMs / 1000)),
                now: Math.round(playPosMs / 1000),
              }}>
              <View style={styles.seekTrack}>
                <View
                  style={[styles.seekFill, { width: `${playbackProgressPct}%` }]}
                />
                <View
                  style={[styles.seekThumb, { left: `${playbackProgressPct}%` }]}
                />
              </View>
            </View>
            <View style={styles.audioControlsRow}>
              <TouchableOpacity
                style={[styles.audioIconBtn, playDurMs <= 0 && styles.quickAddBtnDisabled]}
                disabled={playDurMs <= 0}
                onPress={() => seekAudioRelative(-5000)}
                accessibilityRole="button"
                accessibilityLabel="Rewind 5 seconds">
                <Text style={styles.audioEmoji}>⏪</Text>
                <Text style={styles.audioBtnLabel}>Rewind</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.audioIconBtn, styles.audioPlayBtn]}
                onPress={handlePlayPauseResume}
                accessibilityRole="button"
                accessibilityLabel={
                  playingAudio
                    ? playPaused
                      ? 'Resume'
                      : 'Pause'
                    : playEnded
                    ? 'Play Again'
                    : 'Play'
                }>
                <Text style={styles.audioEmoji}>
                  {playingAudio && !playPaused ? '⏸️' : '▶️'}
                </Text>
                <Text style={styles.audioBtnLabel}>
                  {playingAudio
                    ? playPaused
                      ? 'Resume'
                      : 'Pause'
                    : playEnded
                    ? 'Play'
                    : 'Play'}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.audioIconBtn, playDurMs <= 0 && styles.quickAddBtnDisabled]}
                disabled={playDurMs <= 0}
                onPress={() => seekAudioRelative(5000)}
                accessibilityRole="button"
                accessibilityLabel="Fast forward 5 seconds">
                <Text style={styles.audioEmoji}>⏩</Text>
                <Text style={styles.audioBtnLabel}>Forward</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.audioIconBtn}
                onPress={handleReplayFromStart}
                accessibilityRole="button"
                accessibilityLabel="Replay recording from beginning">
                <Text style={styles.audioEmoji}>🔄</Text>
                <Text style={styles.audioBtnLabel}>Replay</Text>
              </TouchableOpacity>
            </View>
          </Card>
        ) : null}

        <Card>
          <TouchableOpacity
            style={styles.expandRow}
            onPress={() => setShowTranscript(value => !value)}
            accessibilityRole="button"
            accessibilityState={{ expanded: showTranscript }}
            accessibilityLabel={showTranscript ? 'Hide original speech' : 'Show original speech'}>
            <Text style={styles.sectionTitle}>Original Speech</Text>
            <Text style={styles.expandLabel}>{showTranscript ? 'Hide' : 'Show'}</Text>
          </TouchableOpacity>
          {showTranscript ? (
            editing && draftNote ? (
              <>
                <TextInput
                  style={[styles.input, styles.transcriptInput]}
                  multiline
                  textAlignVertical="top"
                  value={draftNote.transcript || ''}
                  onChangeText={val =>
                    setDraftNote(curr => (curr ? { ...curr, transcript: val } : curr))
                  }
                />
                {editedTranscriptSuggestions.length > 0 ? (
                  <View style={styles.hintList}>
                    {editedTranscriptSuggestions.map(item => (
                      <TouchableOpacity
                        key={item.id}
                        style={styles.hintChip}
                        accessibilityRole="button"
                        accessibilityLabel={`Replace ${item.original} with ${item.replacement}`}
                        onPress={() =>
                          setDraftNote(curr =>
                            curr && curr.transcript
                              ? {
                                  ...curr,
                                  transcript: applyMedicalTermSuggestion(
                                    curr.transcript,
                                    item,
                                  ),
                                }
                              : curr,
                          )
                        }>
                        <Text style={styles.hintChipText}>
                          "{item.original}" → "{item.replacement}"
                          {item.ambiguous ? ' (check)' : ''}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                ) : null}
              </>
            ) : (
              <Text style={styles.bodyLine}>{sourceTranscript}</Text>
            )
          ) : null}
        </Card>
      </ScrollView>

      <View style={[styles.footer, { paddingBottom: spacing.md + insets.bottom }]}>
        {editing && draftNote ? (
          <View style={styles.footerRow}>
            <View style={styles.halfButton}>
              <Button
                title="Cancel"
                variant="outline"
                disabled={saving}
                onPress={() => {
                  setEditing(false);
                  setDraftNote(null);
                  setDoseInputs({});
                }}
              />
            </View>
            <View style={styles.halfButton}>
              <Button
                title={saving ? 'Saving…' : 'Save Changes'}
                loading={saving}
                disabled={saving}
                onPress={() => persistUpdate(draftNote, 'EDITED')}
              />
            </View>
          </View>
        ) : (
          <>
            {!hasSeal ? (
              <Button
                title={sealing ? 'Saving…' : 'Save'}
                variant="secondary"
                loading={sealing}
                disabled={sealing}
                onPress={handleSealOfflineNote}
              />
            ) : note.reviewStatus !== 'APPROVED' ? (
              <Button
                title={
                  saving
                    ? 'Saving…'
                    : criticalHazards.length > 0
                    ? `Check ${criticalHazards.length} Alert(s) & Sign Off`
                    : 'Sign Off'
                }
                variant="secondary"
                loading={saving}
                disabled={saving}
                onPress={handleApprovePress}
              />
            ) : null}
            <Button title="Export PDF" onPress={handleExportPdf} />
            <Button title="Done" variant="outline" onPress={() => navigation.popToTop()} />
          </>
        )}
      </View>

      <Modal
        visible={safetyModalVisible}
        transparent
        animationType="fade"
        onRequestClose={() => setSafetyModalVisible(false)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalBox}>
            <StatusBadge label="Safety Check" tone="danger" />
            <Text style={styles.modalTitle}>Review alerts before sign-off</Text>
            <ScrollView style={styles.modalList}>
              {criticalHazards.map((h, i) => (
                <Text key={`${i}-${h}`} style={styles.conflictLine}>
                  • {h}
                </Text>
              ))}
            </ScrollView>
            <TouchableOpacity
              style={styles.ackRow}
              onPress={() => setSafetyAckChecked(v => !v)}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: safetyAckChecked }}>
              <View style={[styles.checkbox, safetyAckChecked && styles.checkboxChecked]}>
                {safetyAckChecked ? <Text style={styles.checkmark}>✓</Text> : null}
              </View>
              <Text style={styles.ackText}>
                I have checked the flagged medications, doses, routes, and allergies.
              </Text>
            </TouchableOpacity>
            <View style={styles.footerRow}>
              <View style={styles.halfButton}>
                <Button
                  title="Cancel"
                  variant="outline"
                  onPress={() => setSafetyModalVisible(false)}
                />
              </View>
              <View style={styles.halfButton}>
                <Button
                  title="Confirm & Sign Off"
                  disabled={!safetyAckChecked || saving}
                  loading={saving}
                  onPress={() => {
                    if (!ensureValidOrFocusFirst(note)) {
                      setSafetyModalVisible(false);
                      return;
                    }
                    setSafetyModalVisible(false);
                    const noteText = `Safety alerts reviewed (${criticalHazards.length}): ${criticalHazards.join(' | ')}`;
                    persistUpdate(note, 'APPROVED', noteText);
                  }}
                />
              </View>
            </View>
          </View>
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.background, gap: spacing.md },
  content: { padding: spacing.md, paddingBottom: spacing.xl },
  title: { fontSize: font.heading, lineHeight: 34, fontWeight: '900', color: colors.text, marginVertical: spacing.sm },
  topActionRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: spacing.sm },
  editToggle: { paddingHorizontal: spacing.sm, paddingVertical: 8, borderRadius: radius.sm, borderWidth: 1.5, borderColor: colors.primary },
  editToggleText: { color: colors.primary, fontSize: font.small, fontWeight: '900' },
  editCard: { borderColor: colors.primary },
  cardError: { borderWidth: 1.5, borderColor: colors.danger },
  validationBanner: {
    color: colors.danger,
    fontSize: font.small,
    fontWeight: '700',
    marginTop: spacing.xs,
    lineHeight: 18,
  },
  requiredAsterisk: { color: colors.danger, fontWeight: '900' },
  fieldError: { color: colors.danger, fontSize: 12, fontWeight: '700', marginTop: 4 },
  missingValueText: { color: colors.danger, fontWeight: '800' },
  fieldLabel: { fontSize: 11, fontWeight: '800', color: colors.textMuted, marginTop: spacing.sm, marginBottom: 4, letterSpacing: 0.4 },
  input: {
    minHeight: 46,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    backgroundColor: colors.background,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    color: colors.text,
    fontSize: font.body,
  },
  inputError: { borderColor: colors.danger, borderWidth: 1.5 },
  readOnlyInput: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.surfaceRaised,
  },
  readOnlyText: {
    color: colors.text,
    fontSize: font.body,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  readOnlyBadge: {
    color: colors.textMuted,
    fontSize: 11,
    fontWeight: '700',
  },
  genderOptionRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  genderOption: {
    flex: 1,
    minHeight: 46,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceRaised,
    paddingHorizontal: spacing.sm,
  },
  genderOptionSelected: {
    borderColor: colors.primary,
    borderWidth: 1.5,
    backgroundColor: 'rgba(37, 99, 235, 0.16)',
  },
  radioDot: {
    width: 14,
    height: 14,
    borderRadius: radius.round,
    borderWidth: 2,
    borderColor: colors.textMuted,
  },
  radioDotSelected: {
    borderColor: colors.primary,
    backgroundColor: colors.primary,
  },
  genderOptionText: {
    color: colors.textMuted,
    fontSize: font.body,
    fontWeight: '700',
  },
  genderOptionTextSelected: {
    color: colors.text,
    fontWeight: '800',
  },
  inlineRow: { flexDirection: 'row', gap: spacing.sm },
  inlineHalf: { flex: 1 },
  deleteText: { color: colors.danger, fontSize: font.small, fontWeight: '900' },
  itemWarning: { color: colors.warning, fontSize: font.small, marginTop: spacing.xs, lineHeight: 18 },
  loadingText: { color: colors.textMuted, fontSize: font.body },
  cardHeading: { fontSize: font.title, lineHeight: 28, fontWeight: '900', color: colors.text, marginBottom: spacing.xs },
  identityCard: { borderLeftWidth: 4, borderLeftColor: colors.primary },
  identityRow: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.sm, paddingVertical: spacing.xs },
  identityLabel: { color: colors.textMuted, fontSize: font.small, fontWeight: '800', letterSpacing: 0.5 },
  identityValue: { color: colors.text, fontSize: font.small, fontWeight: '700', textAlign: 'right', flexShrink: 1 },
  identityIdValue: { fontVariant: ['tabular-nums'] },
  alertCard: { borderColor: colors.danger, backgroundColor: colors.dangerBg },
  alertLine: { fontSize: font.body, fontWeight: '800', color: colors.danger, marginTop: spacing.sm, lineHeight: 23 },
  conflictCard: { borderWidth: 2, borderColor: colors.danger, backgroundColor: colors.dangerBg },
  conflictLine: { fontSize: font.body, fontWeight: '900', color: colors.danger, marginTop: spacing.xs, lineHeight: 22 },
  conflictHint: { fontSize: font.small, color: colors.text, marginTop: spacing.sm, lineHeight: 18 },
  modalBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.72)', justifyContent: 'center', padding: spacing.md },
  modalBox: { backgroundColor: colors.surface, borderRadius: radius.md, borderWidth: 2, borderColor: colors.danger, padding: spacing.md, gap: spacing.sm, maxHeight: '85%' },
  modalTitle: { fontSize: font.title, fontWeight: '900', color: colors.text },
  modalList: { maxHeight: 200 },
  ackRow: { flexDirection: 'row', alignItems: 'flex-start', gap: spacing.sm, paddingVertical: spacing.xs },
  checkbox: { width: 24, height: 24, borderRadius: 4, borderWidth: 2, borderColor: colors.border, alignItems: 'center', justifyContent: 'center', marginTop: 2 },
  checkboxChecked: { backgroundColor: colors.danger, borderColor: colors.danger },
  checkmark: { color: '#FFFFFF', fontWeight: '900', fontSize: 15 },
  ackText: { flex: 1, color: colors.text, fontSize: font.small, lineHeight: 19 },
  sectionHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing.sm },
  sectionTitle: { fontSize: font.title, lineHeight: 28, fontWeight: '900', color: colors.text },
  vitalsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.md },
  vitalTile: {
    width: '48%',
    minHeight: 84,
    flexGrow: 1,
    padding: spacing.md,
    borderRadius: radius.sm,
    borderWidth: 1.5,
    borderColor: colors.border,
    backgroundColor: colors.surfaceRaised,
  },
  vitalTileAbnormal: { borderColor: colors.danger, backgroundColor: colors.dangerBg },
  vitalTileWarn: { borderColor: colors.warning, backgroundColor: colors.warningBg },
  vitalLabel: { fontSize: font.small, fontWeight: '800', color: colors.textMuted },
  vitalValue: { fontSize: font.title, lineHeight: 28, fontWeight: '900', color: colors.text, fontVariant: ['tabular-nums'], marginTop: spacing.xs },
  vitalValueAbnormal: { color: colors.danger },
  vitalValueWarn: { color: colors.warning },
  vitalTime: { fontSize: 11, color: colors.textMuted, marginTop: 2 },
  abnormalFlag: { color: colors.danger, fontSize: 11, fontWeight: '900', marginTop: spacing.xs },
  warnFlag: { color: colors.warning, fontSize: 11, fontWeight: '900', marginTop: spacing.xs },
  selectedConditionList: { marginTop: spacing.xs, gap: spacing.xs },
  selectedConditionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    paddingVertical: 6,
    paddingHorizontal: spacing.sm,
    borderRadius: radius.sm,
    backgroundColor: colors.surfaceRaised,
    borderWidth: 1,
    borderColor: colors.border,
  },
  selectedConditionText: { flex: 1, fontSize: font.body, color: colors.text, lineHeight: 22 },
  removeConditionBtn: {
    width: 24,
    height: 24,
    borderRadius: radius.round,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
  },
  removeConditionIcon: { color: colors.textMuted, fontSize: 16, lineHeight: 18, fontWeight: '700' },
  quickHint: { fontSize: font.small, color: colors.textMuted, marginTop: spacing.xs, lineHeight: 19 },
  quickChipRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, marginTop: spacing.sm },
  quickChip: { paddingHorizontal: spacing.sm, paddingVertical: 8, borderRadius: radius.sm, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surfaceRaised },
  quickChipSelected: { borderColor: colors.primary, backgroundColor: 'rgba(37, 99, 235, 0.16)' },
  quickChipText: { color: colors.text, fontSize: 12, fontWeight: '700' },
  quickChipTextSelected: { color: colors.text },
  quickAddRow: { flexDirection: 'row', gap: spacing.xs, marginTop: spacing.sm, alignItems: 'center' },
  quickInput: { flex: 1, minHeight: 52 },
  quickAddBtn: { minHeight: 52, paddingHorizontal: spacing.md, borderRadius: radius.sm, backgroundColor: colors.primary, alignItems: 'center', justifyContent: 'center' },
  quickAddBtnDisabled: { opacity: 0.45 },
  quickAddBtnText: { color: '#FFFFFF', fontSize: font.small, fontWeight: '900' },
  warningCard: { borderColor: colors.warning },
  bodyLine: { fontSize: font.body, color: colors.text, marginTop: spacing.sm, lineHeight: 24 },
  eventTitle: { fontSize: font.title, lineHeight: 28, fontWeight: '900', color: colors.text, marginTop: spacing.sm },
  brandTrace: { fontSize: font.small, color: colors.primary, fontWeight: '700', marginTop: 2 },
  eventDetails: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, marginTop: spacing.sm },
  detailLabel: { minWidth: 64, color: colors.textMuted, fontSize: font.small, fontWeight: '800' },
  detailValue: { color: colors.text, fontSize: font.body, fontWeight: '800' },
  audioTimeText: {
    color: colors.textMuted,
    fontSize: font.small,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  seekTouchArea: {
    height: 36,
    justifyContent: 'center',
    marginTop: spacing.sm,
  },
  seekTrack: {
    height: 6,
    borderRadius: radius.round,
    backgroundColor: colors.surfaceRaised,
    position: 'relative',
    justifyContent: 'center',
  },
  seekFill: {
    height: 6,
    borderRadius: radius.round,
    backgroundColor: colors.primary,
  },
  seekThumb: {
    position: 'absolute',
    width: 16,
    height: 16,
    marginLeft: -8,
    borderRadius: radius.round,
    backgroundColor: colors.primary,
    borderWidth: 2,
    borderColor: colors.text,
  },
  audioControlsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    marginTop: spacing.xs,
  },
  audioIconBtn: {
    flex: 1,
    minHeight: 54,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceRaised,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: spacing.xs,
    gap: 2,
  },
  audioPlayBtn: {
    borderColor: colors.primary,
    backgroundColor: 'rgba(37, 99, 235, 0.18)',
  },
  audioEmoji: { fontSize: 18, lineHeight: 22 },
  audioBtnLabel: { color: colors.textMuted, fontSize: 11, fontWeight: '700' },
  observation: { paddingTop: spacing.sm, marginTop: spacing.sm, borderTopWidth: 1, borderTopColor: colors.border },
  expandRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing.sm, minHeight: 42 },
  expandLabel: { fontSize: font.small, color: colors.primary, fontWeight: '900' },
  auditCardTampered: { borderColor: colors.danger, backgroundColor: colors.dangerBg },
  transcriptInput: { minHeight: 110, marginTop: spacing.sm },
  hintList: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, marginTop: spacing.sm },
  hintChip: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 6,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.warning,
    backgroundColor: colors.surfaceRaised,
  },
  hintChipText: { fontSize: font.small, color: colors.text, fontWeight: '700' },
  footer: { padding: spacing.md, backgroundColor: colors.surface, borderTopWidth: 1.5, borderTopColor: colors.border, gap: spacing.sm },
  footerRow: { flexDirection: 'row', gap: spacing.sm },
  halfButton: { flex: 1 },
});
