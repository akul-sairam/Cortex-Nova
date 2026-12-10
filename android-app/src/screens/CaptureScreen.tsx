import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  PermissionsAndroid,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import Sound, {
  AudioEncoderAndroidType,
  AudioSourceAndroidType,
  OutputFormatAndroidType,
} from 'react-native-nitro-sound';
import { processClinicalAudio, processClinicalText } from '../api';
import ActionButton from '../components/ActionButton';
import AudioLevelBar from '../components/AudioLevelBar';
import ErrorBanner from '../components/ErrorBanner';
import SectionCard from '../components/SectionCard';
import { deleteLocalAudioFile } from '../native/emsPdf';
import { DISPATCH_PRESETS } from '../presets';
import { colors, font, radius, spacing, touchTargetMin } from '../theme';
import type { ProcessNoteResponse } from '../types';

interface Props {
  serverUrl: string;
  callSign: string;
  onChangeCallSign: (unit: string) => void;
  onEncounterProcessed: (resp: ProcessNoteResponse) => void;
}

const formatClockTimer = (totalSecs: number) => {
  const m = Math.floor(totalSecs / 60).toString().padStart(2, '0');
  const s = (totalSecs % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
};

const normalizeDbToPercent = (dbValue?: number): number => {
  if (dbValue === undefined || Number.isNaN(dbValue)) {
    return 0;
  }
  const clampedDb = Math.max(-60, Math.min(0, dbValue));
  return Math.round(((clampedDb + 60) / 60) * 100);
};

async function ensureMicPermission(): Promise<boolean> {
  if (Platform.OS !== 'android') {
    return true;
  }
  const alreadyGranted = await PermissionsAndroid.check(
    PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
  );
  if (alreadyGranted) {
    return true;
  }
  const result = await PermissionsAndroid.request(
    PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
    {
      title: 'Microphone Permission Required',
      message: 'MedicScribe EMS needs microphone access to record clinical dictation.',
      buttonPositive: 'Allow',
      buttonNegative: 'Deny',
    },
  );
  if (result === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) {
    Alert.alert(
      'Permission Blocked',
      'Microphone access was disabled. Enable Microphone in Android App Settings or type clinical notes below.',
    );
    return false;
  }
  return result === PermissionsAndroid.RESULTS.GRANTED;
}

export default function CaptureScreen({
  serverUrl,
  callSign,
  onChangeCallSign,
  onEncounterProcessed,
}: Props) {
  const [encounterId, setEncounterId] = useState('');
  const [noteText, setNoteText] = useState('');
  const [recording, setRecording] = useState(false);
  const [recordBusy, setRecordBusy] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [audioLevel, setAudioLevel] = useState(0);

  const [recordedAudioPath, setRecordedAudioPath] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);

  const [processing, setProcessing] = useState(false);
  const [processingMessage, setProcessingMessage] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) {
        clearInterval(timerRef.current);
      }
      try {
        Sound.removeRecordBackListener();
        Sound.removePlaybackEndListener();
        Sound.stopPlayer().catch(() => {});
      } catch {
        // Ignore cleanup race on unmount
      }
    };
  }, []);

  const cleanupTempAudio = async (pathToClean: string | null) => {
    if (!pathToClean) {
      return;
    }
    try {
      await deleteLocalAudioFile(pathToClean);
    } catch {
      // Non-fatal temp file cleanup
    }
  };

  const startRecording = async () => {
    if (recordBusy || processing) {
      return;
    }
    setErrorMsg(null);
    setRecordBusy(true);

    try {
      const granted = await ensureMicPermission();
      if (!granted) {
        setErrorMsg('Microphone permission denied. Type clinical notes below or allow Microphone permission.');
        return;
      }

      if (recordedAudioPath) {
        await cleanupTempAudio(recordedAudioPath);
        setRecordedAudioPath(null);
      }

      Sound.setSubscriptionDuration(0.08);
      Sound.addRecordBackListener(meta => {
        setAudioLevel(normalizeDbToPercent(meta.currentMetering));
      });

      await Sound.startRecorder(
        undefined,
        {
          AudioSamplingRate: 16000,
          AudioChannels: 1,
          AudioEncodingBitRate: 64000,
          AudioSourceAndroid: AudioSourceAndroidType.VOICE_RECOGNITION,
          OutputFormatAndroid: OutputFormatAndroidType.MPEG_4,
          AudioEncoderAndroid: AudioEncoderAndroidType.AAC,
        },
        true,
      );

      setSeconds(0);
      setAudioLevel(0);
      setRecording(true);
      timerRef.current = setInterval(() => setSeconds(prev => prev + 1), 1000);
    } catch (err: any) {
      Sound.removeRecordBackListener();
      setErrorMsg(`Could not start microphone recorder: ${err?.message ?? String(err)}`);
    } finally {
      setRecordBusy(false);
    }
  };

  const stopRecordingAndUpload = async () => {
    if (recordBusy) {
      return;
    }
    setRecordBusy(true);
    try {
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
      const path = await Sound.stopRecorder();
      Sound.removeRecordBackListener();
      setRecording(false);
      setAudioLevel(0);
      setRecordedAudioPath(path);

      if (path) {
        await handleProcessAudioFile(path);
      }
    } catch (err: any) {
      setRecording(false);
      setAudioLevel(0);
      setErrorMsg(`Could not stop audio recording cleanly: ${err?.message ?? String(err)}`);
    } finally {
      setRecordBusy(false);
    }
  };

  const handleTogglePlayback = async () => {
    if (!recordedAudioPath) {
      return;
    }
    try {
      if (playing) {
        await Sound.stopPlayer();
        Sound.removePlaybackEndListener();
        setPlaying(false);
        return;
      }
      Sound.addPlaybackEndListener(() => setPlaying(false));
      await Sound.startPlayer(recordedAudioPath);
      setPlaying(true);
    } catch (err: any) {
      setPlaying(false);
      setErrorMsg(`Audio playback failed: ${err?.message ?? String(err)}`);
    }
  };

  const handleProcessAudioFile = async (audioPath: string) => {
    setProcessing(true);
    setProcessingMessage('Transcribing dictation and extracting clinical handover...');
    setErrorMsg(null);
    let succeeded = false;
    try {
      const resp = await processClinicalAudio(
        audioPath,
        encounterId || null,
        callSign,
        serverUrl,
      );
      succeeded = true;
      setNoteText(resp.transcript);
      onEncounterProcessed(resp);
    } catch (err: any) {
      setErrorMsg(err?.message ?? 'Failed to reach backend — check Server Settings or retry.');
    } finally {
      await cleanupTempAudio(audioPath);
      setRecordedAudioPath(null);
      setPlaying(false);
      if (succeeded || errorMsg === null) {
        // Temp buffer always cleaned up after upload attempt
      }
      setProcessing(false);
      setProcessingMessage('');
    }
  };

  const handleProcessTypedText = async () => {
    if (!noteText.trim()) {
      setErrorMsg('Enter clinical notes or record audio before processing.');
      return;
    }
    setProcessing(true);
    setProcessingMessage('Extracting clinical handover from notes...');
    setErrorMsg(null);
    try {
      const resp = await processClinicalText(
        noteText,
        encounterId || null,
        callSign,
        serverUrl,
      );
      onEncounterProcessed(resp);
    } catch (err: any) {
      setErrorMsg(err?.message ?? 'Failed to reach backend — check Server Settings.');
    } finally {
      setProcessing(false);
      setProcessingMessage('');
    }
  };

  const applyPreset = (presetId: string) => {
    const preset = DISPATCH_PRESETS.find(p => p.id === presetId);
    if (!preset) {
      return;
    }
    setNoteText(preset.text);
    onChangeCallSign(preset.unit);
    setErrorMsg(null);
  };

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled">
      {errorMsg ? (
        <ErrorBanner message={errorMsg} onDismiss={() => setErrorMsg(null)} />
      ) : null}

      <SectionCard>
        <View style={styles.rowGap}>
          <View style={styles.halfField}>
            <Text style={styles.fieldLabel}>Encounter ID</Text>
            <TextInput
              value={encounterId}
              onChangeText={setEncounterId}
              autoCapitalize="characters"
              placeholder="Auto-generated"
              placeholderTextColor={colors.textMuted}
              style={[styles.input, styles.monoInput]}
            />
          </View>
          <View style={styles.halfField}>
            <Text style={styles.fieldLabel}>Unit / Call Sign</Text>
            <TextInput
              value={callSign}
              onChangeText={onChangeCallSign}
              placeholder="Medic 4"
              placeholderTextColor={colors.textMuted}
              style={styles.input}
            />
          </View>
        </View>
      </SectionCard>

      <SectionCard>
        <View style={styles.sectionHeaderRow}>
          <Text style={styles.sectionTitle}>Voice Dictation</Text>
          <Text style={[styles.timer, recording && styles.timerActive]}>
            {formatClockTimer(seconds)}
          </Text>
        </View>

        <AudioLevelBar levelPercent={audioLevel} recording={recording} />

        <ActionButton
          title={recording ? 'Stop Recording' : 'Record Audio'}
          variant={recording ? 'danger' : 'primary'}
          large
          disabled={recordBusy || processing}
          onPress={() => (recording ? stopRecordingAndUpload() : startRecording())}
          style={styles.recordBtn}
        />

        {recordedAudioPath && !recording ? (
          <View style={styles.recordedBar}>
            <ActionButton
              title={playing ? 'Stop Playback' : 'Play Clip'}
              variant="secondary"
              compact
              onPress={handleTogglePlayback}
              style={styles.flexOne}
            />
            <ActionButton
              title="Discard"
              variant="danger"
              compact
              onPress={async () => {
                await cleanupTempAudio(recordedAudioPath);
                setRecordedAudioPath(null);
              }}
              style={styles.flexOne}
            />
          </View>
        ) : null}
      </SectionCard>

      {processing ? (
        <SectionCard style={styles.processingCard}>
          <View style={styles.processingRow}>
            <ActivityIndicator color={colors.primary} size="small" />
            <Text style={styles.processingText}>{processingMessage}</Text>
          </View>
        </SectionCard>
      ) : null}

      <SectionCard>
        <View style={styles.sectionHeaderRow}>
          <Text style={styles.sectionTitle}>Clinical Notes</Text>
          {noteText.trim() ? (
            <TouchableOpacity
              onPress={() => setNoteText('')}
              style={styles.clearBtn}
              accessibilityRole="button">
              <Text style={styles.clearText}>Clear</Text>
            </TouchableOpacity>
          ) : null}
        </View>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.presetsScroll}>
          {DISPATCH_PRESETS.map(preset => (
            <TouchableOpacity
              key={preset.id}
              onPress={() => applyPreset(preset.id)}
              style={styles.presetChip}
              activeOpacity={0.75}>
              <Text style={styles.presetLabel}>{preset.label}</Text>
            </TouchableOpacity>
          ))}
        </ScrollView>

        <TextInput
          value={noteText}
          onChangeText={setNoteText}
          multiline
          textAlignVertical="top"
          placeholder="Dictated transcript appears here, or enter on-scene notes directly..."
          placeholderTextColor={colors.textMuted}
          style={styles.notesInput}
        />

        <View style={styles.notesFooter}>
          <Text style={styles.charCount}>{noteText.length} characters</Text>
          <ActionButton
            title="Generate Handover"
            variant="primary"
            loading={processing}
            disabled={!noteText.trim() || recording}
            onPress={handleProcessTypedText}
          />
        </View>
      </SectionCard>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.md, paddingBottom: spacing.xl * 2 },
  rowGap: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  halfField: {
    flex: 1,
  },
  flexOne: {
    flex: 1,
  },
  fieldLabel: {
    fontSize: font.small,
    fontWeight: '600',
    color: colors.textSecondary,
    marginBottom: spacing.xs,
  },
  input: {
    minHeight: touchTargetMin,
    backgroundColor: colors.surfaceInset,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: 12,
    color: colors.text,
    fontSize: font.body,
  },
  monoInput: {
    fontFamily: 'monospace',
    fontSize: font.body - 1,
  },
  sectionHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.sm,
  },
  sectionTitle: {
    fontSize: font.section,
    fontWeight: '600',
    color: colors.text,
  },
  timer: {
    fontSize: font.timer,
    fontWeight: '700',
    color: colors.text,
    fontVariant: ['tabular-nums'],
  },
  timerActive: {
    color: colors.danger,
  },
  recordBtn: {
    marginTop: spacing.md,
  },
  recordedBar: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
  processingCard: {
    borderColor: colors.primary,
    backgroundColor: colors.primarySurface,
  },
  processingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  processingText: {
    flex: 1,
    color: colors.text,
    fontSize: font.body,
    fontWeight: '500',
  },
  clearBtn: {
    minHeight: 36,
    paddingHorizontal: spacing.sm,
    justifyContent: 'center',
  },
  clearText: {
    color: colors.textSecondary,
    fontSize: font.small,
    fontWeight: '600',
  },
  presetsScroll: {
    gap: spacing.sm,
    paddingBottom: spacing.sm,
  },
  presetChip: {
    minHeight: 40,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    paddingHorizontal: 12,
    justifyContent: 'center',
  },
  presetLabel: {
    color: colors.textSecondary,
    fontSize: font.small,
    fontWeight: '500',
  },
  notesInput: {
    minHeight: 140,
    backgroundColor: colors.surfaceInset,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: 12,
    color: colors.text,
    fontSize: font.body,
    lineHeight: 22,
    marginTop: spacing.xs,
  },
  notesFooter: {
    marginTop: spacing.md,
    gap: spacing.sm,
  },
  charCount: {
    fontSize: font.small,
    color: colors.textSecondary,
    fontVariant: ['tabular-nums'],
  },
});
