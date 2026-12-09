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
import ErrorBanner from '../components/ErrorBanner';
import LedMeter from '../components/LedMeter';
import StatusBadge from '../components/StatusBadge';
import TacticalButton from '../components/TacticalButton';
import TacticalCard from '../components/TacticalCard';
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
  // Android MediaRecorder maxAmplitude -> dB returns approx -60 dB (silence) to 0 dB (peak)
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
      message: 'MedicScribe EMS requires microphone access to record on-scene clinical dictation.',
      buttonPositive: 'Allow',
      buttonNegative: 'Deny',
    },
  );
  if (result === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) {
    Alert.alert(
      'Permission Blocked',
      'Microphone permission was permanently denied. Enable Microphone in Android App Settings or enter typed notes below.',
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
  const [processingStage, setProcessingStage] = useState('');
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
        // Cleanup guard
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
      // Non-fatal temp cleanup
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
        setErrorMsg('Microphone permission denied. Use Typed Clinical Notes below or grant Mic permission.');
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
      setErrorMsg(`Failed to start microphone recorder: ${err?.message ?? String(err)}`);
    } finally {
      setRecordBusy(false);
    }
  };

  const stopRecordingAndUpload = async (autoProcess: boolean) => {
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

      if (autoProcess && path) {
        await handleProcessAudioFile(path);
      }
    } catch (err: any) {
      setRecording(false);
      setAudioLevel(0);
      setErrorMsg(`Could not finalize audio capture: ${err?.message ?? String(err)}`);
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
    setProcessingStage('Uploading audio -> Silero VAD + Whisper INT8 ASR -> Field-to-Record JSON...');
    setErrorMsg(null);
    try {
      const resp = await processClinicalAudio(
        audioPath,
        encounterId || null,
        callSign,
        serverUrl,
      );
      setNoteText(resp.transcript);
      onEncounterProcessed(resp);
    } catch (err: any) {
      setErrorMsg(err?.message ?? 'Audio pipeline error. Check Edge Server status or retry.');
    } finally {
      // Immediately purge temporary audio recording from flash storage after upload
      await cleanupTempAudio(audioPath);
      setRecordedAudioPath(null);
      setPlaying(false);
      setProcessing(false);
      setProcessingStage('');
    }
  };

  const handleProcessTypedText = async () => {
    if (!noteText.trim()) {
      setErrorMsg('Enter clinical notes or record voice dictation before processing.');
      return;
    }
    setProcessing(true);
    setProcessingStage('Running Field-to-Record Text-to-JSON -> HL7 FHIR -> SHA-256 Ledger...');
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
      setErrorMsg(err?.message ?? 'Failed to process clinical notes.');
    } finally {
      setProcessing(false);
      setProcessingStage('');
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

      {/* INCIDENT & UNIT IDENTIFIERS */}
      <TacticalCard accentColor={colors.cyan}>
        <View style={styles.cardHeaderRow}>
          <Text style={styles.sectionLabel}>DISPATCH IDENTIFIERS</Text>
          <StatusBadge label="FIELD READY" tone="info" />
        </View>
        <View style={styles.rowGap}>
          <View style={styles.halfField}>
            <Text style={styles.fieldLabel}>RESPONDING UNIT</Text>
            <TextInput
              value={callSign}
              onChangeText={onChangeCallSign}
              placeholder="Medic 4"
              placeholderTextColor={colors.textDim}
              style={styles.input}
            />
          </View>
          <View style={styles.halfField}>
            <Text style={styles.fieldLabel}>ENCOUNTER ID (OPTIONAL)</Text>
            <TextInput
              value={encounterId}
              onChangeText={setEncounterId}
              autoCapitalize="characters"
              placeholder="AUTO-GENERATE"
              placeholderTextColor={colors.textDim}
              style={styles.input}
            />
          </View>
        </View>
      </TacticalCard>

      {/* VOICE DICTATION MODULE */}
      <TacticalCard accentColor={recording ? colors.red : colors.yellow}>
        <View style={styles.cardHeaderRow}>
          <Text style={styles.sectionLabel}>VOICE DICTATION (16 KHZ EDGE ASR)</Text>
          <StatusBadge
            label={recording ? 'LIVE MIC' : 'STANDBY'}
            tone={recording ? 'danger' : 'success'}
          />
        </View>

        <View style={styles.micCenter}>
          <Text style={[styles.timer, recording && styles.timerActive]}>
            {formatClockTimer(seconds)}
          </Text>

          <TouchableOpacity
            accessibilityRole="button"
            activeOpacity={0.85}
            disabled={recordBusy || processing}
            onPress={() => (recording ? stopRecordingAndUpload(true) : startRecording())}
            style={[
              styles.micOuterRing,
              recording ? styles.micOuterActive : styles.micOuterIdle,
            ]}>
            <View
              style={[
                styles.micInnerButton,
                recording ? styles.micInnerActive : styles.micInnerIdle,
              ]}>
              <Text style={[styles.micBtnTitle, recording && styles.micBtnTitleActive]}>
                {recording ? 'STOP & PROCESS' : 'TAP TO RECORD'}
              </Text>
              <Text style={[styles.micBtnSub, recording && styles.micBtnSubActive]}>
                {recording ? 'TAP TO SEND TO ASR' : 'GLOVE-FRIENDLY PTT'}
              </Text>
            </View>
          </TouchableOpacity>
        </View>

        <LedMeter levelPercent={audioLevel} recording={recording} />

        {recordedAudioPath && !recording ? (
          <View style={styles.recordedBar}>
            <TacticalButton
              title={playing ? 'Stop Playback' : 'Play Clip'}
              variant="surface"
              compact
              onPress={handleTogglePlayback}
              style={{ flex: 1 }}
            />
            <TacticalButton
              title="Discard"
              variant="red"
              compact
              onPress={async () => {
                await cleanupTempAudio(recordedAudioPath);
                setRecordedAudioPath(null);
              }}
              style={{ flex: 1 }}
            />
          </View>
        ) : null}
      </TacticalCard>

      {/* PROCESSING PROGRESS BANNER */}
      {processing ? (
        <TacticalCard accentColor={colors.cyan} style={styles.processingBox}>
          <View style={styles.processingRow}>
            <ActivityIndicator color={colors.cyan} size="small" />
            <Text style={styles.processingText}>{processingStage}</Text>
          </View>
        </TacticalCard>
      ) : null}

      {/* TYPED CLINICAL NOTES & QUICK DISPATCH PRESETS */}
      <TacticalCard accentColor={colors.green}>
        <View style={styles.cardHeaderRow}>
          <Text style={styles.sectionLabel}>TYPED NOTES & QUICK DISPATCH PRESETS</Text>
          {noteText.trim() ? (
            <TouchableOpacity
              onPress={() => setNoteText('')}
              style={styles.clearBtn}
              accessibilityRole="button">
              <Text style={styles.clearText}>CLEAR</Text>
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
              activeOpacity={0.8}>
              <Text style={styles.presetTag}>{preset.tag}</Text>
              <Text style={styles.presetLabel}>{preset.label}</Text>
            </TouchableOpacity>
          ))}
        </ScrollView>

        <TextInput
          value={noteText}
          onChangeText={setNoteText}
          multiline
          textAlignVertical="top"
          placeholder="Dictated speech appears here, or type / select a preset above to run Field-to-Record Text-to-JSON..."
          placeholderTextColor={colors.textDim}
          style={styles.notesInput}
        />

        <View style={styles.notesFooter}>
          <Text style={styles.charCount}>{noteText.length} CHARS • OFFLINE EDGE</Text>
          <TacticalButton
            title="Process Clinical Notes"
            variant="yellow"
            loading={processing}
            disabled={!noteText.trim() || recording}
            onPress={handleProcessTypedText}
          />
        </View>
      </TacticalCard>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.md, paddingBottom: spacing.xl * 2 },
  cardHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.sm,
  },
  sectionLabel: {
    fontSize: font.micro,
    fontWeight: '900',
    color: colors.textSecondary,
    letterSpacing: 0.8,
  },
  rowGap: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  halfField: {
    flex: 1,
  },
  fieldLabel: {
    fontSize: font.micro,
    fontWeight: '800',
    color: colors.textMuted,
    marginBottom: 4,
    letterSpacing: 0.6,
  },
  input: {
    minHeight: touchTargetMin,
    backgroundColor: colors.surfaceInset,
    borderWidth: 2,
    borderColor: colors.borderStrong,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    color: colors.text,
    fontSize: font.small,
    fontWeight: '700',
    fontFamily: 'monospace',
  },
  micCenter: {
    alignItems: 'center',
    marginVertical: spacing.md,
  },
  timer: {
    fontSize: font.hero,
    fontWeight: '900',
    fontFamily: 'monospace',
    color: colors.text,
    marginBottom: spacing.md,
    letterSpacing: 2,
  },
  timerActive: {
    color: colors.red,
  },
  micOuterRing: {
    width: 164,
    height: 164,
    borderRadius: 82,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 3,
  },
  micOuterIdle: {
    backgroundColor: colors.yellowDim,
    borderColor: colors.yellow,
  },
  micOuterActive: {
    backgroundColor: colors.redDim,
    borderColor: colors.red,
  },
  micInnerButton: {
    width: 132,
    height: 132,
    borderRadius: 66,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
    borderWidth: 2.5,
    borderColor: colors.shadow,
  },
  micInnerIdle: {
    backgroundColor: colors.yellow,
  },
  micInnerActive: {
    backgroundColor: colors.red,
  },
  micBtnTitle: {
    color: colors.inkOnAccent,
    fontSize: font.body,
    fontWeight: '900',
    textAlign: 'center',
    letterSpacing: 0.4,
  },
  micBtnTitleActive: {
    color: '#FFFFFF',
  },
  micBtnSub: {
    color: colors.inkOnAccent,
    fontSize: 9,
    fontWeight: '800',
    marginTop: 4,
    textAlign: 'center',
  },
  micBtnSubActive: {
    color: '#FFE4E6',
  },
  recordedBar: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginTop: spacing.md,
  },
  processingBox: {
    backgroundColor: colors.cyanDim,
    borderColor: colors.cyan,
  },
  processingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  processingText: {
    flex: 1,
    color: colors.text,
    fontSize: font.small,
    fontWeight: '800',
    fontFamily: 'monospace',
  },
  clearBtn: {
    minHeight: 32,
    paddingHorizontal: spacing.sm,
    justifyContent: 'center',
  },
  clearText: {
    color: colors.orange,
    fontSize: font.micro,
    fontWeight: '900',
  },
  presetsScroll: {
    gap: spacing.sm,
    paddingBottom: spacing.sm,
  },
  presetChip: {
    minHeight: touchTargetMin,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1.5,
    borderColor: colors.borderStrong,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    justifyContent: 'center',
  },
  presetTag: {
    color: colors.yellow,
    fontSize: 9,
    fontWeight: '900',
    letterSpacing: 0.7,
  },
  presetLabel: {
    color: colors.text,
    fontSize: font.small,
    fontWeight: '700',
  },
  notesInput: {
    minHeight: 140,
    backgroundColor: colors.surfaceInset,
    borderWidth: 2,
    borderColor: colors.borderStrong,
    borderRadius: radius.sm,
    padding: spacing.md,
    color: colors.text,
    fontSize: font.small,
    lineHeight: 21,
    fontFamily: 'monospace',
    marginTop: spacing.xs,
  },
  notesFooter: {
    marginTop: spacing.md,
    gap: spacing.sm,
  },
  charCount: {
    fontSize: font.micro,
    fontWeight: '800',
    color: colors.textMuted,
    fontFamily: 'monospace',
  },
});
