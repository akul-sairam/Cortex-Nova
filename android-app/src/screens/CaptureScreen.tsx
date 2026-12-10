import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  type EmitterSubscription,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  PermissionsAndroid,
  Platform,
  ScrollView,
  StyleSheet,
  Switch,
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
import {
  openRealtimeTranscribeSocket,
  processClinicalAudio,
  processClinicalText,
  type RealtimeTranscribeSession,
} from '../api';
import ActionButton from '../components/ActionButton';
import AudioLevelBar from '../components/AudioLevelBar';
import ErrorBanner from '../components/ErrorBanner';
import SectionCard from '../components/SectionCard';
import {
  type ActivePartialSegment,
  computeLiveTranscriptParts,
  LIVE_STATUS_LABELS,
  type LiveStreamStatus,
} from '../liveTranscript';
import {
  clearFallbackAudioBuffer,
  exportFallbackAudioWav,
  isRealtimeAudioSupported,
  startNativeAudioStream,
  stopNativeAudioStream,
  subscribeAudioChunks,
} from '../native/emsAudioStream';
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
  const [liveStatus, setLiveStatus] = useState<LiveStreamStatus>('idle');
  const [autoExtractOnStop, setAutoExtractOnStop] = useState(true);
  const [recordBusy, setRecordBusy] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [audioLevel, setAudioLevel] = useState(0);
  const [confirmedStreamText, setConfirmedStreamText] = useState('');
  const [partialStreamTail, setPartialStreamTail] = useState('');

  const [recordedAudioPath, setRecordedAudioPath] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);

  const [processing, setProcessing] = useState(false);
  const [processingMessage, setProcessingMessage] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const recordingModeRef = useRef<'stream' | 'fallback_stream' | 'clip' | null>(null);
  const streamSessionRef = useRef<RealtimeTranscribeSession | null>(null);
  const chunkSubRef = useRef<EmitterSubscription | null>(null);
  const prefixNotesRef = useRef('');
  const committedSegmentsRef = useRef<Map<number, string>>(new Map());
  const activePartialRef = useRef<ActivePartialSegment | null>(null);
  const liveScrollRef = useRef<React.ComponentRef<typeof ScrollView> | null>(null);
  const userScrolledUpRef = useRef(false);

  useEffect(() => {
    return () => {
      if (timerRef.current) {
        clearInterval(timerRef.current);
      }
      if (chunkSubRef.current) {
        chunkSubRef.current.remove();
        chunkSubRef.current = null;
      }
      if (streamSessionRef.current) {
        streamSessionRef.current.cancel();
        streamSessionRef.current = null;
      }
      stopNativeAudioStream().catch(() => {});
      clearFallbackAudioBuffer().catch(() => {});
      try {
        Sound.removeRecordBackListener();
        Sound.removePlaybackEndListener();
        Sound.stopPlayer().catch(() => {});
      } catch {
        // Ignore cleanup race on unmount
      }
    };
  }, []);

  const syncLiveTranscriptState = (overrideFinalSpeech?: string) => {
    const parts = computeLiveTranscriptParts(
      prefixNotesRef.current,
      committedSegmentsRef.current,
      activePartialRef.current,
      overrideFinalSpeech,
    );
    setConfirmedStreamText(parts.confirmedText);
    setPartialStreamTail(parts.partialTail);
    setNoteText(parts.combinedText);
    return parts;
  };

  const handleLiveScroll = (event: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { layoutMeasurement, contentOffset, contentSize } = event.nativeEvent;
    const distanceFromBottom = contentSize.height - (contentOffset.y + layoutMeasurement.height);
    userScrolledUpRef.current = distanceFromBottom > 28;
  };

  const handleLiveContentSizeChange = () => {
    if (!userScrolledUpRef.current) {
      liveScrollRef.current?.scrollToEnd({ animated: false });
    }
  };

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

  const cleanupStreamResources = async () => {
    if (chunkSubRef.current) {
      chunkSubRef.current.remove();
      chunkSubRef.current = null;
    }
    try {
      await stopNativeAudioStream();
    } catch {
      // Ignore stop error
    }
    if (streamSessionRef.current) {
      streamSessionRef.current.abort();
      streamSessionRef.current = null;
    }
    await clearFallbackAudioBuffer().catch(() => {});
  };

  const startClipFallbackRecorder = async () => {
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

    recordingModeRef.current = 'clip';
    setLiveStatus('fallback');
    setSeconds(0);
    setAudioLevel(0);
    setRecording(true);
    timerRef.current = setInterval(() => setSeconds(prev => prev + 1), 1000);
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

      if (isRealtimeAudioSupported()) {
        prefixNotesRef.current = noteText.trim();
        committedSegmentsRef.current.clear();
        activePartialRef.current = null;
        userScrolledUpRef.current = false;
        setConfirmedStreamText(prefixNotesRef.current);
        setPartialStreamTail('');
        setLiveStatus('connecting');

        let client: RealtimeTranscribeSession | null = null;
        let wsConnected = false;

        try {
          client = await openRealtimeTranscribeSocket(
            serverUrl,
            {
              onPartial: msg => {
                const segId = msg.segment_id ?? msg.utterance_id ?? 1;
                activePartialRef.current = { segmentId: segId, text: msg.text };
                syncLiveTranscriptState();
              },
              onFinal: msg => {
                const segId =
                  msg.segment_id ?? msg.utterance_id ?? committedSegmentsRef.current.size + 1;
                if (msg.text) {
                  committedSegmentsRef.current.set(segId, msg.text);
                }
                if (activePartialRef.current?.segmentId === segId) {
                  activePartialRef.current = null;
                }
                syncLiveTranscriptState();
              },
              onError: message => {
                setErrorMsg(`Live transcription warning: ${message}`);
              },
              onConnectionLost: () => {
                if (recordingModeRef.current === 'stream') {
                  recordingModeRef.current = 'fallback_stream';
                  streamSessionRef.current = null;
                  setLiveStatus('fallback');
                  setErrorMsg(
                    'WebSocket interrupted — switched to Fallback Mode; local audio is preserved for upload on Stop.',
                  );
                }
              },
            },
            {
              encounterId,
              callSign,
              autoExtract: autoExtractOnStop,
              sampleRate: 16000,
              channels: 1,
            },
          );
          wsConnected = true;
        } catch {
          wsConnected = false;
        }

        if (wsConnected && client) {
          streamSessionRef.current = client;
          chunkSubRef.current = subscribeAudioChunks(chunk => {
            setAudioLevel(chunk.levelPercent);
            if (recordingModeRef.current === 'stream' && streamSessionRef.current?.isConnected()) {
              streamSessionRef.current.sendPcmChunk(chunk.pcmBase64);
            }
          });

          try {
            await startNativeAudioStream(16000, 3584);
          } catch (streamErr) {
            await cleanupStreamResources();
            setLiveStatus('idle');
            throw streamErr;
          }

          recordingModeRef.current = 'stream';
          setLiveStatus('listening');
          setSeconds(0);
          setAudioLevel(0);
          setRecording(true);
          timerRef.current = setInterval(() => setSeconds(prev => prev + 1), 1000);
          return;
        }

        // Graceful fallback if WebSocket handshake failed: buffer locally in PCM -> WAV or nitro-sound
        try {
          chunkSubRef.current = subscribeAudioChunks(chunk => {
            setAudioLevel(chunk.levelPercent);
          });
          await startNativeAudioStream(16000, 3584);
          recordingModeRef.current = 'fallback_stream';
          setLiveStatus('fallback');
          setErrorMsg(
            'Live WebSocket unreachable — recording in Fallback Mode for upload when stopped.',
          );
          setSeconds(0);
          setAudioLevel(0);
          setRecording(true);
          timerRef.current = setInterval(() => setSeconds(prev => prev + 1), 1000);
          return;
        } catch {
          await cleanupStreamResources();
        }
      }

      await startClipFallbackRecorder();
    } catch (err: any) {
      await cleanupStreamResources();
      Sound.removeRecordBackListener();
      setLiveStatus('idle');
      recordingModeRef.current = null;
      setErrorMsg(`Could not start microphone capture: ${err?.message ?? String(err)}`);
    } finally {
      setRecordBusy(false);
    }
  };

  const handleCancelRecording = async () => {
    if (recordBusy || !recording) {
      return;
    }
    setRecordBusy(true);
    try {
      if (timerRef.current) {
        clearInterval(timerRef.current);
        timerRef.current = null;
      }
      const mode = recordingModeRef.current;
      recordingModeRef.current = null;
      setRecording(false);
      setLiveStatus('idle');
      setAudioLevel(0);
      setConfirmedStreamText('');
      setPartialStreamTail('');

      if (mode === 'stream' || mode === 'fallback_stream') {
        if (chunkSubRef.current) {
          chunkSubRef.current.remove();
          chunkSubRef.current = null;
        }
        const activeClient = streamSessionRef.current;
        streamSessionRef.current = null;
        activeClient?.cancel();
        await stopNativeAudioStream().catch(() => {});
        await clearFallbackAudioBuffer().catch(() => {});
        setNoteText(prefixNotesRef.current);
      } else {
        const path = await Sound.stopRecorder().catch(() => null);
        Sound.removeRecordBackListener();
        if (path) {
          await cleanupTempAudio(path);
        }
      }
      committedSegmentsRef.current.clear();
      activePartialRef.current = null;
      setErrorMsg(null);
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

      const mode = recordingModeRef.current;
      recordingModeRef.current = null;

      if (mode === 'stream') {
        if (chunkSubRef.current) {
          chunkSubRef.current.remove();
          chunkSubRef.current = null;
        }
        await stopNativeAudioStream().catch(() => {});
        setRecording(false);
        setLiveStatus('finalizing');
        setAudioLevel(0);

        const activeClient = streamSessionRef.current;
        streamSessionRef.current = null;

        setProcessing(true);
        setProcessingMessage(
          autoExtractOnStop
            ? 'Finalizing transcript and generating clinical handover...'
            : 'Finalizing live transcript...',
        );
        setErrorMsg(null);
        let fallbackWavPath: string | null = null;
        try {
          const completed = activeClient
            ? await activeClient.stopAndAwaitCompleted()
            : { transcript: '', clinical_response: null };
          const parts = syncLiveTranscriptState(completed.transcript || undefined);

          if (completed.clinical_response) {
            await clearFallbackAudioBuffer().catch(() => {});
            onEncounterProcessed(completed.clinical_response);
            return;
          }

          if (!parts.combinedText.trim()) {
            // Last-chance check if buffered PCM captured speech while WS had empty segments
            fallbackWavPath = await exportFallbackAudioWav().catch(() => null);
            if (!fallbackWavPath) {
              setErrorMsg(
                'No intelligible speech detected in dictation. Speak clearly or enter typed notes below.',
              );
              return;
            }
            const restResp = await processClinicalAudio(
              fallbackWavPath,
              encounterId || null,
              callSign,
              serverUrl,
            );
            setNoteText(restResp.transcript);
            onEncounterProcessed(restResp);
            return;
          }

          await clearFallbackAudioBuffer().catch(() => {});
          if (autoExtractOnStop) {
            const resp = await processClinicalText(
              parts.combinedText,
              encounterId || null,
              callSign,
              serverUrl,
            );
            onEncounterProcessed(resp);
          }
        } catch (err: any) {
          // If WebSocket finalization failed, recover from local PCM fallback buffer
          fallbackWavPath = await exportFallbackAudioWav().catch(() => null);
          if (fallbackWavPath) {
            try {
              setLiveStatus('fallback');
              setProcessingMessage('Uploading buffered fallback audio for transcription...');
              const recovered = await processClinicalAudio(
                fallbackWavPath,
                encounterId || null,
                callSign,
                serverUrl,
              );
              const fullRecovered = [prefixNotesRef.current, recovered.transcript]
                .filter(Boolean)
                .join(' ')
                .trim();
              setNoteText(fullRecovered);
              if (autoExtractOnStop) {
                onEncounterProcessed(recovered);
              }
              return;
            } catch (fallbackErr: any) {
              setErrorMsg(fallbackErr?.message ?? err?.message ?? 'Fallback upload failed.');
            }
          } else {
            setErrorMsg(err?.message ?? 'Failed to finalize live transcription.');
          }
        } finally {
          if (fallbackWavPath) {
            await cleanupTempAudio(fallbackWavPath);
          }
          await clearFallbackAudioBuffer().catch(() => {});
          setLiveStatus('idle');
          setPartialStreamTail('');
          setProcessing(false);
          setProcessingMessage('');
        }
        return;
      }

      if (mode === 'fallback_stream') {
        if (chunkSubRef.current) {
          chunkSubRef.current.remove();
          chunkSubRef.current = null;
        }
        await stopNativeAudioStream().catch(() => {});
        setRecording(false);
        setLiveStatus('finalizing');
        setAudioLevel(0);

        const wavPath = await exportFallbackAudioWav().catch(() => null);
        if (!wavPath) {
          setLiveStatus('idle');
          setErrorMsg('No fallback audio was captured.');
          return;
        }
        await handleProcessAudioFile(wavPath);
        setLiveStatus('idle');
        return;
      }

      const path = await Sound.stopRecorder();
      Sound.removeRecordBackListener();
      setRecording(false);
      setLiveStatus('idle');
      setAudioLevel(0);
      setRecordedAudioPath(path);

      if (path) {
        await handleProcessAudioFile(path);
      }
    } catch (err: any) {
      setRecording(false);
      setLiveStatus('idle');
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
          <View>
            <Text style={styles.sectionTitle}>Voice Dictation</Text>
            {liveStatus !== 'idle' ? (
              <Text
                style={[
                  styles.streamStatusText,
                  liveStatus === 'fallback' && styles.streamStatusFallback,
                  liveStatus === 'listening' && styles.streamStatusActive,
                ]}>
                {LIVE_STATUS_LABELS[liveStatus]}
              </Text>
            ) : null}
          </View>
          <Text style={[styles.timer, recording && styles.timerActive]}>
            {formatClockTimer(seconds)}
          </Text>
        </View>

        <AudioLevelBar levelPercent={audioLevel} recording={recording} />

        {liveStatus !== 'idle' ? (
          <View style={styles.liveStreamBox}>
            <ScrollView
              ref={liveScrollRef}
              nestedScrollEnabled
              onScroll={handleLiveScroll}
              scrollEventThrottle={100}
              onContentSizeChange={handleLiveContentSizeChange}
              style={styles.liveStreamScroll}>
              <Text style={styles.liveStreamParagraph}>
                {confirmedStreamText ? (
                  <Text style={styles.liveConfirmedText}>
                    {confirmedStreamText}
                    {partialStreamTail ? ' ' : ''}
                  </Text>
                ) : null}
                {partialStreamTail ? (
                  <Text style={styles.livePartialText}>{partialStreamTail}</Text>
                ) : null}
                {!confirmedStreamText && !partialStreamTail ? (
                  <Text style={styles.liveStreamPlaceholder}>
                    {liveStatus === 'connecting'
                      ? 'Opening audio stream...'
                      : liveStatus === 'fallback'
                      ? 'Recording locally for fallback upload on stop...'
                      : 'Listening for speech...'}
                  </Text>
                ) : null}
              </Text>
            </ScrollView>
          </View>
        ) : null}

        <View style={styles.autoExtractRow}>
          <Text style={styles.autoExtractLabel}>Auto-extract handover on stop</Text>
          <Switch
            value={autoExtractOnStop}
            onValueChange={setAutoExtractOnStop}
            disabled={recording || processing}
            trackColor={{ false: colors.borderStrong, true: colors.primary }}
            thumbColor={colors.white}
          />
        </View>

        <ActionButton
          title={
            recording
              ? autoExtractOnStop
                ? 'Stop & Extract Handover'
                : 'Stop & Finalize'
              : 'Start Live Recording'
          }
          variant={recording ? 'danger' : 'primary'}
          large
          disabled={recordBusy || processing}
          onPress={() => (recording ? stopRecordingAndUpload() : startRecording())}
          style={styles.recordBtn}
        />

        {recording ? (
          <ActionButton
            title="Cancel Recording"
            variant="secondary"
            disabled={recordBusy}
            onPress={handleCancelRecording}
            style={styles.cancelBtn}
          />
        ) : null}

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
          editable={!recording}
          multiline
          textAlignVertical="top"
          placeholder="Dictated transcript streams here live, or enter on-scene notes directly..."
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
  streamStatusText: {
    fontSize: font.small,
    color: colors.textSecondary,
    marginTop: 2,
    fontWeight: '500',
  },
  streamStatusActive: {
    color: colors.text,
  },
  streamStatusFallback: {
    color: colors.warningText,
  },
  liveStreamBox: {
    marginTop: spacing.sm,
    backgroundColor: colors.surfaceInset,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    padding: 10,
    maxHeight: 132,
  },
  liveStreamScroll: {
    maxHeight: 112,
  },
  liveStreamParagraph: {
    fontSize: font.body,
    lineHeight: 22,
  },
  liveConfirmedText: {
    color: colors.text,
  },
  livePartialText: {
    color: colors.textSecondary,
  },
  liveStreamPlaceholder: {
    color: colors.textMuted,
  },
  autoExtractRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    minHeight: touchTargetMin,
    marginTop: spacing.sm,
  },
  autoExtractLabel: {
    fontSize: font.small,
    color: colors.textSecondary,
    fontWeight: '500',
  },
  recordBtn: {
    marginTop: spacing.xs,
  },
  cancelBtn: {
    marginTop: spacing.sm,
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
