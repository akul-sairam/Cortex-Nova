import React, { useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  PermissionsAndroid,
  Platform,
  Alert,
  TextInput,
  ScrollView,
  KeyboardAvoidingView,
  Linking,
} from 'react-native';
import Sound from 'react-native-nitro-sound';
import {
  connectLiveTranscription,
  type LiveTranscriptEvent,
  type LiveTranscriptionSession,
} from '../liveTranscription';
import { PdfExport } from '../native/PdfExport';
import { saveHistoryItem } from '../storage';
import Button from '../components/Button';
import Card from '../components/Card';
import StatusBadge from '../components/StatusBadge';
import { colors, spacing, font, radius } from '../theme';

type Props = {
  onAudioRecorded: (audioPath: string, streamedTranscript?: string) => void;
  onSubmitText: (transcript: string) => void;
  onRecordingTimerChange: (seconds: number | null) => void;
  onPendingUpdated: () => void;
};

const SAMPLE_CLINICAL_NOTE =
  'At 10:48 AM, administered morphine 4 mg IV for severe chest pain. Started continuous cardiac monitoring and obtained 12-lead ECG. Patient denies shortness of breath.';

const formatTime = (total: number) => {
  const m = Math.floor(total / 60).toString().padStart(2, '0');
  const s = (total % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
};

const meteringToLevel = (metering?: number) =>
  metering === undefined ? 0 : Math.max(0, Math.min(1, (metering + 60) / 60));

const requestMic = async (): Promise<'granted' | 'denied' | 'blocked'> => {
  if (Platform.OS !== 'android') {
    return 'granted';
  }
  const already = await PermissionsAndroid.check(
    PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
  );
  if (already) {
    return 'granted';
  }
  const result = await PermissionsAndroid.request(
    PermissionsAndroid.PERMISSIONS.RECORD_AUDIO,
    {
      title: 'Microphone permission',
      message: 'Field to Record needs microphone access to capture dictation.',
      buttonPositive: 'Allow',
      buttonNegative: 'Deny',
    },
  );
  if (result === PermissionsAndroid.RESULTS.GRANTED) {
    return 'granted';
  }
  if (result === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN) {
    return 'blocked';
  }
  return 'denied';
};

export default function RecordScreen({
  onAudioRecorded,
  onSubmitText,
  onRecordingTimerChange,
  onPendingUpdated,
}: Props) {
  const [recording, setRecording] = useState(false);
  const [busy, setBusy] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [typedText, setTypedText] = useState('');
  const [liveTranscript, setLiveTranscript] = useState('');
  const [liveStatus, setLiveStatus] = useState('');
  const [audioLevel, setAudioLevel] = useState(0);
  const recordingRef = useRef(false);
  const nativeRecordingRef = useRef(false);
  const liveSessionRef = useRef<LiveTranscriptionSession | null>(null);
  const liveSubscriptionRef = useRef<{ remove: () => void } | null>(null);
  const transcriptSegmentsRef = useRef(new Map<number, string>());

  useEffect(() => {
    recordingRef.current = recording;
  }, [recording]);

  useEffect(() => {
    return () => {
      if (recordingRef.current) {
        if (nativeRecordingRef.current) {
          PdfExport.stopLiveAudioCapture()?.catch(() => {});
        } else {
          Sound.stopRecorder().catch(() => {});
          Sound.removeRecordBackListener();
        }
        recordingRef.current = false;
      }
      liveSubscriptionRef.current?.remove();
      liveSessionRef.current?.cancel();
    };
  }, []);

  useEffect(() => {
    if (!recording) {
      onRecordingTimerChange(null);
      return;
    }
    onRecordingTimerChange(seconds);
  }, [recording, seconds, onRecordingTimerChange]);

  useEffect(() => {
    if (!recording) {
      return;
    }
    const id = setInterval(() => setSeconds(s => s + 1), 1000);
    return () => clearInterval(id);
  }, [recording]);

  const startFallbackRecording = async () => {
    Sound.addRecordBackListener(event => {
      setAudioLevel(meteringToLevel(event.currentMetering));
    });
    await Sound.startRecorder(
      undefined,
      { AudioSamplingRate: 16000, AudioChannels: 1 },
      true,
    );
  };

  const start = async () => {
    setBusy(true);
    setAudioLevel(0);
    try {
      const micState = await requestMic();
      if (micState === 'blocked') {
        Alert.alert(
          'Microphone permission disabled',
          'Enable Microphone permission in Android Settings to record audio.',
          [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Open Settings', onPress: () => Linking.openSettings() },
          ],
        );
        return;
      }
      if (micState !== 'granted') {
        Alert.alert('Microphone needed', 'Allow microphone permission to record.');
        return;
      }

      transcriptSegmentsRef.current.clear();
      setLiveTranscript('');
      setLiveStatus('');
      if (Platform.OS === 'android') {
        let session: LiveTranscriptionSession | null = null;
        let subscription: { remove: () => void } | null = null;
        try {
          session = await connectLiveTranscription(
            (event: LiveTranscriptEvent) => {
              transcriptSegmentsRef.current.set(event.utterance_id, event.text);
              const text = [...transcriptSegmentsRef.current.entries()]
                .sort(([left], [right]) => left - right)
                .map(([, segment]) => segment)
                .filter(Boolean)
                .join(' ');
              setLiveTranscript(text);
            },
            message => {
              setLiveStatus(
                `Live transcription stopped (${message}). Recording continues; transcription will run after you stop.`,
              );
            },
          );
          subscription = PdfExport.addLiveAudioListener(event => {
            if (event.error) {
              setLiveStatus(
                `Live transcription stopped (${event.error}). Recording continues; transcription will run after you stop.`,
              );
            } else if (event.pcmBase64) {
              setAudioLevel(event.level ?? 0);
              session?.sendPcmBase64(event.pcmBase64);
            }
          });
          const nativeCapture = PdfExport.startLiveAudioCapture();
          if (!nativeCapture) {
            throw new Error('Native live audio capture is unavailable');
          }
          await nativeCapture;
          liveSessionRef.current = session;
          liveSubscriptionRef.current = subscription;
          nativeRecordingRef.current = true;
          setLiveStatus('Live transcription connected');
        } catch {
          subscription?.remove();
          session?.cancel();
          setLiveStatus(
            'Live transcription unavailable. The recording will be transcribed after you stop.',
          );
          await startFallbackRecording();
        }
      } else {
        await startFallbackRecording();
      }
      setSeconds(0);
      setRecording(true);
    } catch (e) {
      Sound.removeRecordBackListener();
      Alert.alert('Could not start recording', String(e));
    } finally {
      setBusy(false);
    }
  };

  const clearLiveSession = () => {
    liveSessionRef.current?.cancel();
    liveSessionRef.current = null;
    liveSubscriptionRef.current?.remove();
    liveSubscriptionRef.current = null;
  };

  const stop = async () => {
    setBusy(true);
    try {
      const path = nativeRecordingRef.current
        ? await (PdfExport.stopLiveAudioCapture() ??
            Promise.reject(new Error('Could not stop audio capture')))
        : await Sound.stopRecorder();
      nativeRecordingRef.current = false;
      Sound.removeRecordBackListener();
      setRecording(false);
      setSeconds(0);
      setAudioLevel(0);
      let streamedTranscript: string | undefined;
      const liveSession = liveSessionRef.current;
      liveSessionRef.current = null;
      if (liveSession) {
        try {
          streamedTranscript = await liveSession.finish();
        } catch {
          setLiveStatus('Using the completed recording for transcription.');
        } finally {
          liveSubscriptionRef.current?.remove();
          liveSubscriptionRef.current = null;
        }
      }
      onAudioRecorded(path, streamedTranscript);
    } catch (e) {
      nativeRecordingRef.current = false;
      clearLiveSession();
      Sound.removeRecordBackListener();
      setRecording(false);
      Alert.alert('Could not stop recording', String(e));
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    setBusy(true);
    try {
      const path = nativeRecordingRef.current
        ? await (PdfExport.stopLiveAudioCapture() ??
            Promise.reject(new Error('Could not stop audio capture')))
        : await Sound.stopRecorder();
      nativeRecordingRef.current = false;
      Sound.removeRecordBackListener();
      clearLiveSession();
      await PdfExport.deleteLocalFile(path);
      setRecording(false);
      setSeconds(0);
      setAudioLevel(0);
      setLiveTranscript('');
      setLiveStatus('Recording canceled. Ready for the next dictation.');
    } catch (e) {
      nativeRecordingRef.current = false;
      clearLiveSession();
      Sound.removeRecordBackListener();
      setRecording(false);
      Alert.alert('Could not cancel recording', String(e));
    } finally {
      setBusy(false);
    }
  };

  const toggleRecording = () => {
    if (busy) {
      return;
    }
    if (recording) {
      stop();
    } else {
      start();
    }
  };

  const handleExtractText = () => {
    const cleaned = typedText.trim();
    if (!cleaned) {
      Alert.alert('Empty text', 'Enter clinical dictation text first.');
      return;
    }
    onSubmitText(cleaned);
  };

  const handleSaveDraft = async () => {
    const cleaned = typedText.trim();
    if (!cleaned) {
      Alert.alert('Empty text', 'Enter text before saving an offline draft.');
      return;
    }
    try {
      await saveHistoryItem({
        id: `DRAFT-${Date.now()}`,
        title: cleaned.length > 64 ? `${cleaned.slice(0, 61)}...` : cleaned,
        time: new Date().toISOString(),
        status: 'pending',
        transcript: cleaned,
      });
      setTypedText('');
      onPendingUpdated();
      Alert.alert('Saved locally', 'Draft saved offline. Open History or Profile to sync later.');
    } catch (e) {
      Alert.alert('Save failed', String(e));
    }
  };

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled">
        <View style={styles.heading}>
          <Text style={styles.title}>FIELD DICTATION</Text>
          <Text style={styles.subtitle}>Speak naturally. Review the transcript before handover.</Text>
        </View>

        <Card style={recording ? styles.recordCardActive : styles.recordCard}>
          <TouchableOpacity
            style={[
              styles.recordButton,
              recording ? styles.recordButtonActive : undefined,
              busy ? styles.busy : undefined,
            ]}
            onPress={toggleRecording}
            disabled={busy}
            activeOpacity={0.82}
            accessibilityRole="button"
            accessibilityLabel={recording ? 'Stop and transcribe recording' : 'Start recording'}
            accessibilityState={{ disabled: busy }}
            testID="record-toggle">
            <View style={[styles.recordDot, recording && styles.recordDotActive]} />
            <Text style={[styles.recordTitle, recording && styles.recordTextActive]}>
              {busy ? 'PLEASE WAIT' : recording ? 'STOP & TRANSCRIBE' : 'TAP TO RECORD'}
            </Text>
            <Text style={[styles.recordHint, recording && styles.recordTextActive]}>
              {recording ? 'Tap to finish this recording' : 'Microphone dictation'}
            </Text>
          </TouchableOpacity>

          <View style={styles.timerRow}>
            <Text style={styles.timerLabel}>{recording ? 'RECORDING' : 'READY'}</Text>
            <Text style={[styles.timer, recording && styles.timerActive]}>{formatTime(seconds)}</Text>
          </View>
          {recording ? (
            <View
              style={styles.meterTrack}
              accessibilityLabel={`Audio level ${Math.round(audioLevel * 100)} percent`}
              accessibilityRole="progressbar"
              accessibilityValue={{ min: 0, max: 100, now: Math.round(audioLevel * 100) }}>
              <View style={[styles.meterFill, { width: `${Math.max(3, audioLevel * 100)}%` }]} />
            </View>
          ) : null}
          {recording ? (
            <Button
              title="CANCEL RECORDING"
              variant="outline"
              onPress={cancel}
              disabled={busy}
            />
          ) : null}
          {liveStatus ? (
            <Text style={styles.liveStatus} accessibilityLiveRegion="polite">
              {liveStatus}
            </Text>
          ) : null}
        </Card>

        {recording && liveTranscript ? (
          <Card style={styles.liveCard}>
            <StatusBadge label="LIVE TRANSCRIPT" tone="success" />
            <Text accessibilityLiveRegion="polite" style={styles.liveTranscript}>
              {liveTranscript}
            </Text>
          </Card>
        ) : null}

        <Card>
          <View style={styles.sectionHeading}>
            <View>
              <Text style={styles.sectionTitle}>TYPED NOTES</Text>
              <Text style={styles.sectionHint}>For text dictation or a quick correction</Text>
            </View>
            <TouchableOpacity
              style={styles.sampleButton}
              onPress={() => setTypedText(SAMPLE_CLINICAL_NOTE)}
              accessibilityRole="button"
              accessibilityLabel="Load sample note">
              <Text style={styles.sampleText}>SAMPLE</Text>
            </TouchableOpacity>
          </View>
          <TextInput
            style={styles.input}
            multiline
            value={typedText}
            onChangeText={setTypedText}
            placeholder="Type or paste medication, dose, route, time, procedures, or observations..."
            placeholderTextColor={colors.textMuted}
            textAlignVertical="top"
            accessibilityLabel="Typed clinical notes"
          />
          <View style={styles.textButtons}>
            <Button
              title="SAVE DRAFT"
              variant="secondary"
              onPress={handleSaveDraft}
              disabled={!typedText.trim()}
            />
            <Button
              title="EXTRACT JSON"
              onPress={handleExtractText}
              disabled={!typedText.trim()}
            />
          </View>
        </Card>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  scrollContent: { padding: spacing.md, paddingBottom: spacing.xl },
  heading: { marginBottom: spacing.md },
  title: {
    fontSize: font.heading,
    lineHeight: 34,
    fontWeight: '900',
    color: colors.text,
    letterSpacing: 0.3,
  },
  subtitle: { fontSize: font.body, color: colors.textMuted, marginTop: spacing.xs, lineHeight: 23 },
  recordCard: { borderWidth: 2, borderColor: colors.border },
  recordCardActive: { borderWidth: 2, borderColor: colors.danger },
  recordButton: {
    minHeight: 116,
    borderRadius: radius.md,
    borderWidth: 1.5,
    borderColor: colors.primary,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.md,
  },
  recordButtonActive: { backgroundColor: colors.danger, borderColor: colors.danger },
  busy: { opacity: 0.62 },
  recordDot: { width: 14, height: 14, borderRadius: 7, backgroundColor: '#FFFFFF', marginBottom: spacing.xs },
  recordDotActive: { backgroundColor: '#FFFFFF' },
  recordTitle: { fontSize: 20, fontWeight: '900', color: '#FFFFFF', letterSpacing: 0.45, textAlign: 'center' },
  recordHint: { fontSize: font.small, color: '#FFFFFF', marginTop: spacing.xs, textAlign: 'center' },
  recordTextActive: { color: '#FFFFFF' },
  timerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginVertical: spacing.md,
  },
  timerLabel: { fontSize: font.small, fontWeight: '800', color: colors.textMuted, letterSpacing: 0.6 },
  timer: { fontSize: font.heading, fontWeight: '900', color: colors.text, fontVariant: ['tabular-nums'] },
  timerActive: { color: colors.danger },
  meterTrack: { height: 8, backgroundColor: colors.background, borderRadius: radius.round, overflow: 'hidden', marginBottom: spacing.md },
  meterFill: { height: '100%', backgroundColor: colors.success, borderRadius: radius.round },
  liveStatus: { fontSize: font.small, color: colors.textMuted, marginTop: spacing.sm, lineHeight: 19 },
  liveCard: { borderColor: colors.success },
  liveTranscript: { color: colors.text, fontSize: font.body, lineHeight: 24, marginTop: spacing.sm },
  sectionHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: spacing.md },
  sectionTitle: { color: colors.text, fontSize: font.title, fontWeight: '900' },
  sectionHint: { color: colors.textMuted, fontSize: font.small, marginTop: spacing.xs },
  sampleButton: {
    minHeight: 44,
    minWidth: 88,
    borderRadius: radius.sm,
    borderWidth: 1.5,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
  },
  sampleText: { color: colors.primary, fontSize: font.small, fontWeight: '900', letterSpacing: 0.3 },
  input: {
    minHeight: 132,
    borderWidth: 1.5,
    borderColor: colors.border,
    borderRadius: radius.sm,
    padding: spacing.md,
    fontSize: font.body,
    lineHeight: 23,
    color: colors.text,
    backgroundColor: colors.background,
  },
  textButtons: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.md },
});
