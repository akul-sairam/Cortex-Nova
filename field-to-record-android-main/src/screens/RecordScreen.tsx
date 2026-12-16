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
  const [textOpen, setTextOpen] = useState(false);
  const [typedText, setTypedText] = useState('');
  const [liveTranscript, setLiveTranscript] = useState('');
  const [liveStatus, setLiveStatus] = useState('');
  const recordingRef = useRef(false);
  const nativeRecordingRef = useRef(false);
  const liveSessionRef = useRef<LiveTranscriptionSession | null>(null);
  const liveSubscriptionRef = useRef<{ remove: () => void } | null>(null);
  const transcriptSegmentsRef = useRef(new Map<number, string>());
  const scrollRef = useRef<React.ComponentRef<typeof ScrollView> | null>(null);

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

  const start = async () => {
    setBusy(true);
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
          await Sound.startRecorder(undefined, {
            AudioSamplingRate: 16000,
            AudioChannels: 1,
          });
        }
      } else {
        await Sound.startRecorder(undefined, {
          AudioSamplingRate: 16000,
          AudioChannels: 1,
        });
      }
      setSeconds(0);
      setRecording(true);
    } catch (e) {
      Alert.alert('Could not start recording', String(e));
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    setBusy(true);
    try {
      const path = nativeRecordingRef.current
        ? await (PdfExport.stopLiveAudioCapture() ??
            Promise.reject(new Error('Could not stop audio capture')))
        : await Sound.stopRecorder();
      nativeRecordingRef.current = false;
      setRecording(false);
      setSeconds(0);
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
      liveSessionRef.current?.cancel();
      liveSessionRef.current = null;
      liveSubscriptionRef.current?.remove();
      liveSubscriptionRef.current = null;
      setRecording(false);
      Alert.alert('Could not stop recording', String(e));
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
    setTextOpen(false);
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
      setTextOpen(false);
      onPendingUpdated();
      Alert.alert('Saved locally', 'Draft saved offline. Open VIEW REC or PROFILE to sync later.');
    } catch (e) {
      Alert.alert('Save failed', String(e));
    }
  };

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      <ScrollView
        ref={scrollRef}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled">
        <View style={styles.micStage}>
          <TouchableOpacity
            style={[
              styles.micBox,
              recording && styles.micBoxActive,
              busy && styles.micBoxBusy,
            ]}
            onPress={toggleRecording}
            disabled={busy}
            activeOpacity={0.8}>
            <Text style={[styles.micTimer, recording && styles.micTextActive]}>
              {formatTime(seconds)}
            </Text>
            <Text style={[styles.micTitle, recording && styles.micTextActive]}>
              {recording ? 'STOP MIC' : 'MIC'}
            </Text>
            <Text style={[styles.micSub, recording && styles.micSubActive]}>
              {recording ? 'Recording in progress' : 'Tap to dictate'}
            </Text>
          </TouchableOpacity>
          {liveStatus ? (
            <Text style={styles.liveStatus}>{liveStatus}</Text>
          ) : null}
          {liveTranscript ? (
            <Text
              accessibilityLiveRegion="polite"
              style={styles.liveTranscript}
            >
              {liveTranscript}
            </Text>
          ) : null}
        </View>

        <View style={styles.textDock}>
          {textOpen ? (
            <View style={styles.textEditorBox}>
              <View style={styles.textHeaderRow}>
                <Text style={styles.textSectionTitle}>TEXT DICTATION</Text>
                <View style={styles.headerActions}>
                  <TouchableOpacity
                    onPress={() => setTypedText(SAMPLE_CLINICAL_NOTE)}
                    style={styles.miniLinkBtn}>
                    <Text style={styles.miniLinkText}>Sample</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    onPress={() => setTextOpen(false)}
                    style={styles.miniLinkBtn}>
                    <Text style={styles.miniLinkText}>Close</Text>
                  </TouchableOpacity>
                </View>
              </View>

              <TextInput
                style={styles.input}
                multiline
                numberOfLines={4}
                value={typedText}
                onChangeText={setTypedText}
                placeholder="Type drug, dose, route, time, procedures, or observations..."
                placeholderTextColor={colors.textMuted}
                textAlignVertical="top"
              />

              <View style={styles.textButtons}>
                <TouchableOpacity
                  style={[styles.actionBtn, styles.secondaryBtn]}
                  onPress={handleSaveDraft}>
                  <Text style={styles.secondaryBtnText}>Save Draft</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.actionBtn, styles.primaryBtn]}
                  onPress={handleExtractText}>
                  <Text style={styles.primaryBtnText}>Extract JSON</Text>
                </TouchableOpacity>
              </View>
            </View>
          ) : (
            <TouchableOpacity
              style={styles.textTrigger}
              onPress={() => {
                setTextOpen(true);
                setTimeout(() => scrollRef.current?.scrollToEnd({ animated: true }), 120);
              }}
              activeOpacity={0.8}>
              <Text style={styles.textTriggerLabel}>TEXT</Text>
              <Text style={styles.textTriggerHint}>
                Type or paste clinical text directly
              </Text>
            </TouchableOpacity>
          )}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  scrollContent: {
    flexGrow: 1,
    justifyContent: 'space-between',
    padding: spacing.lg,
  },
  micStage: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 280,
  },
  micBox: {
    width: 220,
    height: 220,
    backgroundColor: colors.surface,
    borderWidth: 2.5,
    borderColor: colors.text,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.md,
  },
  micBoxActive: {
    backgroundColor: colors.danger,
    borderColor: colors.danger,
  },
  micBoxBusy: {
    opacity: 0.65,
  },
  micTimer: {
    fontSize: 18,
    fontWeight: '700',
    color: colors.textMuted,
    fontVariant: ['tabular-nums'],
    marginBottom: spacing.sm,
  },
  micTitle: {
    fontSize: 32,
    fontWeight: '800',
    color: colors.text,
    letterSpacing: 1,
  },
  micSub: {
    fontSize: font.small,
    color: colors.textMuted,
    marginTop: spacing.xs,
  },
  micTextActive: {
    color: '#FFFFFF',
  },
  micSubActive: {
    color: '#FEE4E2',
  },
  liveStatus: {
    fontSize: font.small,
    color: colors.textMuted,
    textAlign: 'center',
    marginTop: spacing.md,
  },
  liveTranscript: {
    width: '100%',
    fontSize: font.body,
    lineHeight: 24,
    color: colors.text,
    textAlign: 'center',
    marginTop: spacing.md,
    paddingHorizontal: spacing.sm,
  },
  textDock: {
    marginTop: spacing.md,
  },
  textTrigger: {
    backgroundColor: colors.surface,
    borderWidth: 2,
    borderColor: colors.text,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  textTriggerLabel: {
    fontSize: font.body,
    fontWeight: '800',
    color: colors.text,
    letterSpacing: 0.5,
  },
  textTriggerHint: {
    fontSize: font.small,
    color: colors.textMuted,
  },
  textEditorBox: {
    backgroundColor: colors.surface,
    borderWidth: 2,
    borderColor: colors.text,
    borderRadius: radius.md,
    padding: spacing.md,
  },
  textHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.sm,
  },
  textSectionTitle: {
    fontSize: font.small,
    fontWeight: '800',
    color: colors.text,
  },
  headerActions: {
    flexDirection: 'row',
    gap: spacing.md,
  },
  miniLinkBtn: {
    paddingVertical: 2,
    paddingHorizontal: 4,
  },
  miniLinkText: {
    fontSize: font.small,
    fontWeight: '700',
    color: colors.primary,
  },
  input: {
    minHeight: 96,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    padding: spacing.sm,
    fontSize: font.body,
    color: colors.text,
    backgroundColor: colors.background,
  },
  textButtons: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
  actionBtn: {
    flex: 1,
    minHeight: 48,
    paddingVertical: 12,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtn: {
    backgroundColor: colors.primary,
  },
  secondaryBtn: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.text,
  },
  primaryBtnText: {
    color: '#FFFFFF',
    fontWeight: '700',
    fontSize: font.small,
  },
  secondaryBtnText: {
    color: colors.text,
    fontWeight: '700',
    fontSize: font.small,
  },
});
