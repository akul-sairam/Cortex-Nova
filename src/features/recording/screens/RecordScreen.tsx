import React, { useCallback, useEffect, useRef, useState } from 'react';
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
  Keyboard,
  Linking,
  BackHandler,
} from 'react-native';
import Sound from 'react-native-nitro-sound';
import { PdfExport } from '../../../core/native/PdfExport';
import { loadAudioSourceMode, saveHistoryItem } from '../../../core/storage/storage';
import Button from '../../../shared/components/Button';
import Card from '../../../shared/components/Card';
import { colors, spacing, font, radius } from '../../../core/theme/theme';

type Props = {
  onAudioRecorded: (audioPath: string) => void;
  onSubmitText: (transcript: string, draftId: string) => void;
  onRecordingTimerChange: (seconds: number | null) => void;
  onPendingUpdated: () => void;
};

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
      message: 'Cortex Nova needs microphone access to capture dictation.',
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
  const [paused, setPaused] = useState(false);
  const [busy, setBusy] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [typedText, setTypedText] = useState('');
  const [liveStatus, setLiveStatus] = useState('');
  const [audioLevel, setAudioLevel] = useState(0);
  const [clipping, setClipping] = useState(false);
  const recordingRef = useRef(false);
  const nativeRecordingRef = useRef(false);
  const liveSubscriptionRef = useRef<{ remove: () => void } | null>(null);
  const scrollViewRef = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const notesCardYRef = useRef(0);
  const isNotesFocusedRef = useRef(false);
  const scrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastTypedExtractRef = useRef<{ text: string; id: string } | null>(null);

  const scrollToTypedNotes = useCallback((delayMs = 80) => {
    if (scrollTimerRef.current) {
      clearTimeout(scrollTimerRef.current);
    }
    scrollTimerRef.current = setTimeout(() => {
      scrollViewRef.current?.scrollTo({
        y: Math.max(0, notesCardYRef.current - spacing.xs),
        animated: true,
      });
    }, delayMs);
  }, []);

  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const sub = Keyboard.addListener(showEvent, () => {
      if (isNotesFocusedRef.current) {
        scrollToTypedNotes(90);
      }
    });
    return () => {
      sub.remove();
      if (scrollTimerRef.current) {
        clearTimeout(scrollTimerRef.current);
      }
    };
  }, [scrollToTypedNotes]);

  useEffect(() => {
    recordingRef.current = recording;
  }, [recording]);

  useEffect(() => {
    return () => {
      if (recordingRef.current) {
        if (nativeRecordingRef.current) {
          PdfExport.stopLiveAudioCapture()
            ?.then(res => PdfExport.deleteLocalFile(res.audioPath).catch(() => {}))
            .catch(() => {});
        } else {
          Sound.stopRecorder()
            .then(path => (path ? PdfExport.deleteLocalFile(path).catch(() => {}) : undefined))
            .catch(() => {});
          Sound.removeRecordBackListener();
        }
        recordingRef.current = false;
      }
      liveSubscriptionRef.current?.remove();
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
    if (!recording || paused) {
      return;
    }
    const id = setInterval(() => setSeconds(s => s + 1), 1000);
    return () => clearInterval(id);
  }, [paused, recording]);

  useEffect(() => {
    if (!recording || Platform.OS !== 'android') {
      return;
    }
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      Alert.alert(
        'Recording in progress',
        'Stop or cancel your recording before leaving.',
        [{ text: 'OK', style: 'cancel' }],
      );
      return true;
    });
    return () => sub.remove();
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

      setLiveStatus('');
      if (Platform.OS === 'android') {
        const audioSubscription = PdfExport.addLiveAudioListener(event => {
          if (event.error) {
            setLiveStatus(`Microphone capture stopped (${event.error}).`);
            PdfExport.stopLiveAudioCapture()?.catch(() => {});
            nativeRecordingRef.current = false;
            setRecording(false);
            setPaused(false);
            setSeconds(0);
            setAudioLevel(0);
            setClipping(false);
            liveSubscriptionRef.current?.remove();
            liveSubscriptionRef.current = null;
          } else if (event.level !== undefined) {
            setAudioLevel(event.level);
            if (event.clipping !== undefined) {
              setClipping(event.clipping);
            }
          }
        });
        if (!audioSubscription) {
          throw new Error('On-device microphone capture is unavailable');
        }
        try {
          const audioSourceMode = await loadAudioSourceMode();
          const nativeCapture = PdfExport.startLiveAudioCapture(audioSourceMode);
          if (!nativeCapture) {
            throw new Error('On-device microphone capture is unavailable');
          }
          await nativeCapture;
          nativeRecordingRef.current = true;
          setLiveStatus('Recording saved on this device.');
          liveSubscriptionRef.current = {
            remove: () => {
              audioSubscription.remove();
            },
          };
        } catch (error) {
          audioSubscription.remove();
          throw error;
        }
      } else {
        await startFallbackRecording();
      }
      setSeconds(0);
      setPaused(false);
      setClipping(false);
      setRecording(true);
    } catch (e) {
      Sound.removeRecordBackListener();
      Alert.alert('Could not start recording', String(e));
    } finally {
      setBusy(false);
    }
  };

  const clearLiveSession = () => {
    liveSubscriptionRef.current?.remove();
    liveSubscriptionRef.current = null;
  };

  const stop = async () => {
    setBusy(true);
    try {
      const nativeRecording = nativeRecordingRef.current
        ? await (PdfExport.stopLiveAudioCapture() ??
            Promise.reject(new Error('Could not stop audio capture')))
        : null;
      const path = nativeRecording?.audioPath ?? await Sound.stopRecorder();
      nativeRecordingRef.current = false;
      Sound.removeRecordBackListener();
      setRecording(false);
      setPaused(false);
      setSeconds(0);
      setAudioLevel(0);
      setClipping(false);
      clearLiveSession();
      onAudioRecorded(path);
    } catch (e) {
      nativeRecordingRef.current = false;
      clearLiveSession();
      Sound.removeRecordBackListener();
      setRecording(false);
      setPaused(false);
      Alert.alert('Could not stop recording', String(e));
    } finally {
      setBusy(false);
    }
  };

  const confirmCancel = () => {
    Alert.alert(
      'Cancel recording?',
      'This will discard the current audio recording.',
      [
        { text: 'Keep recording', style: 'cancel' },
        { text: 'Discard', style: 'destructive', onPress: cancel },
      ],
    );
  };

  const cancel = async () => {
    setBusy(true);
    try {
      const nativeRecording = nativeRecordingRef.current
        ? await (PdfExport.stopLiveAudioCapture() ??
            Promise.reject(new Error('Could not stop audio capture')))
        : null;
      const path = nativeRecording?.audioPath ?? await Sound.stopRecorder();
      nativeRecordingRef.current = false;
      Sound.removeRecordBackListener();
      clearLiveSession();
      await PdfExport.deleteLocalFile(path);
      setRecording(false);
      setPaused(false);
      setSeconds(0);
      setAudioLevel(0);
      setClipping(false);
      setLiveStatus('Recording canceled.');
    } catch (e) {
      nativeRecordingRef.current = false;
      clearLiveSession();
      Sound.removeRecordBackListener();
      setRecording(false);
      setPaused(false);
      Alert.alert('Could not cancel recording', String(e));
    } finally {
      setBusy(false);
    }
  };

  const togglePause = async () => {
    if (!recording || busy) {
      return;
    }
    try {
      if (paused) {
        if (nativeRecordingRef.current) {
          await PdfExport.resumeLiveAudioCapture();
        } else {
          await Sound.resumeRecorder();
        }
        setPaused(false);
        setLiveStatus('Recording resumed.');
      } else {
        if (nativeRecordingRef.current) {
          await PdfExport.pauseLiveAudioCapture();
        } else {
          await Sound.pauseRecorder();
        }
        setPaused(true);
        setAudioLevel(0);
        setLiveStatus('Recording paused.');
      }
    } catch (e) {
      Alert.alert('Pause/Resume failed', String(e));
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
    Keyboard.dismiss();
    const recordId =
      lastTypedExtractRef.current && lastTypedExtractRef.current.text === cleaned
        ? lastTypedExtractRef.current.id
        : `LOC-${Date.now()}-${Math.random().toString(16).slice(2, 6).toUpperCase()}`;
    lastTypedExtractRef.current = { text: cleaned, id: recordId };
    onSubmitText(cleaned, recordId);
  };

  const handleSaveDraft = async () => {
    const cleaned = typedText.trim();
    if (!cleaned) {
      Alert.alert('Empty text', 'Enter text before saving an offline draft.');
      return;
    }
    Keyboard.dismiss();
    try {
      await saveHistoryItem({
        id: `DRAFT-${Date.now()}`,
        title: cleaned.length > 64 ? `${cleaned.slice(0, 61)}...` : cleaned,
        time: new Date().toISOString(),
        status: 'pending',
        transcript: cleaned,
      });
      setTypedText('');
      lastTypedExtractRef.current = null;
      onPendingUpdated();
      Alert.alert('Draft saved', 'Saved on this phone. Open Patients to finish it later.');
    } catch (e) {
      Alert.alert('Save failed', String(e));
    }
  };

  return (
    <View style={styles.container}>
      <ScrollView
        ref={scrollViewRef}
        contentContainerStyle={styles.scrollContent}
        keyboardShouldPersistTaps="handled"
        nestedScrollEnabled>
        <View style={styles.heading}>
          <Text style={styles.title}>Record</Text>
          <Text style={styles.subtitle}>Speak clearly, then review before handover.</Text>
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
            accessibilityLabel={recording ? 'Stop recording' : 'Start recording'}
            accessibilityState={{ disabled: busy }}
            testID="record-toggle">
            <View style={[styles.recordDot, recording && styles.recordDotActive]} />
            <Text style={[styles.recordTitle, recording && styles.recordTextActive]}>
              {busy ? 'Please wait' : recording ? 'Stop' : 'Record'}
            </Text>
            <Text style={[styles.recordHint, recording && styles.recordTextActive]}>
              {recording ? 'Tap when finished' : 'Tap to start'}
            </Text>
          </TouchableOpacity>

          <View style={styles.timerRow}>
            <Text style={styles.timerLabel}>
              {recording ? (paused ? 'Paused' : clipping ? 'Too loud' : 'Recording') : 'Ready'}
            </Text>
            <Text style={[styles.timer, recording && !paused && styles.timerActive]}>
              {formatTime(seconds)}
            </Text>
          </View>
          {recording ? (
            <View
              style={styles.meterTrack}
              accessibilityLabel={`Audio level ${Math.round(audioLevel * 100)} percent`}
              accessibilityRole="progressbar"
              accessibilityValue={{ min: 0, max: 100, now: Math.round(audioLevel * 100) }}>
              <View
                style={[
                  styles.meterFill,
                  clipping ? styles.meterFillClip : undefined,
                  { width: `${Math.max(3, Math.min(100, audioLevel * 100))}%` },
                ]}
              />
            </View>
          ) : null}
          {recording ? (
            <View style={styles.recordingActions}>
              <View style={styles.recordingActionBtn}>
                <Button
                  title={paused ? 'Resume' : 'Pause'}
                  variant="secondary"
                  onPress={togglePause}
                  disabled={busy}
                />
              </View>
              <View style={styles.recordingActionBtn}>
                <Button
                  title="Cancel"
                  variant="outline"
                  onPress={confirmCancel}
                  disabled={busy}
                />
              </View>
            </View>
          ) : null}
          {liveStatus ? (
            <Text style={styles.liveStatus} accessibilityLiveRegion="polite">
              {liveStatus}
            </Text>
          ) : null}
        </Card>

        <View
          onLayout={e => {
            notesCardYRef.current = e.nativeEvent.layout.y;
          }}>
          <Card>
            <View style={styles.sectionHeading}>
              <View>
                <Text style={styles.sectionTitle}>Type Note</Text>
                <Text style={styles.sectionHint}>Quick manual entry</Text>
              </View>
            </View>
            <TextInput
              style={styles.input}
              multiline
              scrollEnabled
              value={typedText}
              onChangeText={setTypedText}
              onFocus={() => {
                isNotesFocusedRef.current = true;
                scrollToTypedNotes(120);
              }}
              onBlur={() => {
                isNotesFocusedRef.current = false;
              }}
              placeholder="Type medication, dose, route, vitals, or notes..."
              placeholderTextColor={colors.textMuted}
              textAlignVertical="top"
              accessibilityLabel="Type note"
            />
            <View style={styles.textButtons}>
              <Button
                title="Save Draft"
                variant="secondary"
                onPress={handleSaveDraft}
                disabled={!typedText.trim()}
              />
              <Button
                title="Create Handover"
                onPress={handleExtractText}
                disabled={!typedText.trim()}
              />
            </View>
          </Card>
        </View>
      </ScrollView>
    </View>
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
  meterFillClip: { backgroundColor: colors.danger },
  recordingActions: { flexDirection: 'row', gap: spacing.sm },
  recordingActionBtn: { flex: 1 },
  liveStatus: { fontSize: font.small, color: colors.textMuted, marginTop: spacing.sm, lineHeight: 19 },
  sectionHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: spacing.md },
  sectionTitle: { color: colors.text, fontSize: font.title, fontWeight: '900' },
  sectionHint: { color: colors.textMuted, fontSize: font.small, marginTop: spacing.xs },
  input: {
    height: 160,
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
