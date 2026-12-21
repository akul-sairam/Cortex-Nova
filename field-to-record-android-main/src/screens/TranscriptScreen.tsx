import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  BackHandler,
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
import Sound from 'react-native-nitro-sound';
import type { RootStackParamList } from '../types';
import {
  PdfExport,
  type MedAsrDspMetrics,
  type MedAsrUncertainSpan,
  type MedAsrVadMetrics,
} from '../native/PdfExport';
import {
  applyAllSafeSuggestions,
  applyAutoSafeNormalizations,
  applyMedicalTermSuggestion,
  findMedicalTermSuggestions,
  type MedicalTermSuggestion,
} from '../medicalTermCorrector';
import {
  loadAsrEngineMode,
  loadCustomTerms,
  loadMedAsrTermsAccepted,
  saveHistoryItem,
  saveMedAsrTermsAccepted,
} from '../storage';
import Button from '../components/Button';
import Card from '../components/Card';
import ErrorState from '../components/ErrorState';
import StatusBadge from '../components/StatusBadge';
import { colors, spacing, font, radius } from '../theme';

type Props = NativeStackScreenProps<RootStackParamList, 'Transcript'>;

function HeaderBackButton({ onPress }: { onPress: () => void }) {
  return (
    <TouchableOpacity
      onPress={onPress}
      style={styles.headerBackButton}
      accessibilityRole="button"
      accessibilityLabel="Go back"
      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}>
      <View style={styles.headerBackArrowWrap}>
        <View style={styles.headerBackChevron} />
        <View style={styles.headerBackStem} />
      </View>
    </TouchableOpacity>
  );
}

const renderHeaderBackButton = (onPress: () => void) => () => (
  <HeaderBackButton onPress={onPress} />
);

export default function TranscriptScreen({ navigation, route }: Props) {
  const { audioPath } = route.params;
  const insets = useSafeAreaInsets();
  const [text, setText] = useState('');
  const [silentAudio, setSilentAudio] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [playPaused, setPlayPaused] = useState(false);
  const [playPosMs, setPlayPosMs] = useState(0);
  const [playDurMs, setPlayDurMs] = useState(0);
  const [playSpeed, setPlaySpeed] = useState<1 | 1.25 | 1.5>(1);
  const [progress, setProgress] = useState<{ chunkIndex: number; totalChunks: number; fraction: number } | null>(null);
  const [acousticUncertainties, setAcousticUncertainties] = useState<MedAsrUncertainSpan[]>([]);
  const [customTerms, setCustomTerms] = useState<string[]>([]);
  const [autoFixedTerms, setAutoFixedTerms] = useState<MedicalTermSuggestion[]>([]);
  const [dspMetrics, setDspMetrics] = useState<MedAsrDspMetrics | null>(null);
  const [vadMetrics, setVadMetrics] = useState<MedAsrVadMetrics | null>(null);
  const [engineUsed, setEngineUsed] = useState<string>('');
  const [showNoiseLog, setShowNoiseLog] = useState(false);
  const [dismissedIds, setDismissedIds] = useState<string[]>([]);
  const [discardModalVisible, setDiscardModalVisible] = useState(false);
  const [discardModalHasSaved, setDiscardModalHasSaved] = useState(false);
  const mountedRef = useRef(true);
  const transcribingRef = useRef(false);
  const persistingRef = useRef(false);
  const persistedAudioRef = useRef(false);
  const persistedPathsRef = useRef<Set<string>>(new Set());
  const lastExtractRef = useRef<{ text: string; id: string } | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const suggestions = useMemo(() => {
    if (loading || !text.trim()) {
      return [];
    }
    const dismissed = new Set(dismissedIds);
    return findMedicalTermSuggestions(text, { acousticUncertainties, customTerms }).filter(
      s => !dismissed.has(s.id),
    );
  }, [acousticUncertainties, customTerms, dismissedIds, loading, text]);

  const safeSuggestionCount = useMemo(
    () => suggestions.filter(s => !s.ambiguous).length,
    [suggestions],
  );

  const handleApplySuggestion = (
    suggestion: MedicalTermSuggestion,
    replacement = suggestion.replacement,
  ) => {
    setText(current => applyMedicalTermSuggestion(current, suggestion, replacement));
  };

  const handleApplyAllSafe = () => {
    setText(current => applyAllSafeSuggestions(current, suggestions));
  };

  const handleDismissSuggestion = (id: string) => {
    setDismissedIds(prev => (prev.includes(id) ? prev : [...prev, id]));
  };

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    setSilentAudio(false);
    setAcousticUncertainties([]);
    setAutoFixedTerms([]);
    setDspMetrics(null);
    setVadMetrics(null);
    setEngineUsed('');
    setShowNoiseLog(false);
    setDismissedIds([]);
    const [loadedCustomTerms, loadedEngineMode] = await Promise.all([
      loadCustomTerms(),
      loadAsrEngineMode(),
    ]);
    if (!mountedRef.current) {
      return;
    }
    setCustomTerms(loadedCustomTerms);
    const runMedAsr = () => {
      setProgress(null);
      const progressSub = PdfExport.addMedAsrProgressListener(evt => {
        if (mountedRef.current) {
          setProgress(evt);
        }
      });
      const transcription = PdfExport.transcribeMedicalAudioDetailed(
        audioPath,
        loadedCustomTerms,
        loadedEngineMode,
      );
      if (!transcription) {
        progressSub?.remove();
        if (mountedRef.current) {
          setError('The on-device MedASR engine is unavailable in this build.');
          setLoading(false);
        }
        return;
      }
      transcribingRef.current = true;
      transcription
        .then(result => {
          if (!mountedRef.current) {
            return;
          }
          // Auto-normalize ONLY unambiguous non-LASA known typos & phonetic brand phrases.
          // LASA pairs always remain manual-tap review items below.
          const autoNorm = applyAutoSafeNormalizations(result.text, {
            customTerms: loadedCustomTerms,
          });
          setText(autoNorm.text);
          setAutoFixedTerms(autoNorm.applied);
          setAcousticUncertainties(result.uncertainWords ?? []);
          setDspMetrics(result.dspMetrics ?? null);
          setVadMetrics(result.vadMetrics ?? null);
          setEngineUsed(result.engineUsed ?? '');
          setSilentAudio(!autoNorm.text.trim());
        })
        .catch(e => {
          if (!mountedRef.current) {
            return;
          }
          setError(e?.message ?? 'On-device MedASR transcription failed.');
        })
        .finally(() => {
          progressSub?.remove();
          transcribingRef.current = false;
          if (mountedRef.current) {
            setProgress(null);
            setLoading(false);
          }
        });
    };

    const alreadyAccepted = await loadMedAsrTermsAccepted();
    if (!mountedRef.current) {
      return;
    }
    if (alreadyAccepted) {
      runMedAsr();
      return;
    }
    Alert.alert(
      'MedASR model terms',
      'By continuing, you agree to comply with Google’s HAI-DEF Terms and Prohibited Use Policy. Do not use this app for clinical decisions or unlicensed medical practice, in a way that could make Google a medical-device manufacturer, or in violation of applicable law. Obtain any required health regulatory authorization. Verify every transcript; the model can make serious errors. The full terms and policy are included with the app.',
      [
        {
          text: 'Cancel',
          style: 'cancel',
          onPress: () => {
            if (mountedRef.current) {
              setLoading(false);
              setError('MedASR transcription was skipped because model terms were not accepted. Tap Retry to review terms or type manually.');
            }
          },
        },
        {
          text: 'Agree & transcribe',
          onPress: () => {
            saveMedAsrTermsAccepted(true).catch(() => {});
            runMedAsr();
          },
        },
      ],
    );
  }, [audioPath]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    const persistedPaths = persistedPathsRef.current;
    return () => {
      Sound.stopPlayer().catch(() => {});
      Sound.removePlayBackListener();
      Sound.removePlaybackEndListener();
      // Delete temp cache WAV only when leaving TranscriptScreen (never while mounted underneath Note/Pdf).
      if (
        !transcribingRef.current &&
        !persistingRef.current &&
        !persistedPaths.has(audioPath)
      ) {
        PdfExport.deleteLocalFile(audioPath).catch(() => {});
      }
    };
  }, [audioPath]);

  const stopPlaybackIfNeeded = async () => {
    if (!playing && !playPaused) {
      return;
    }
    await Sound.stopPlayer().catch(() => {});
    Sound.removePlayBackListener();
    Sound.removePlaybackEndListener();
    setPlaying(false);
    setPlayPaused(false);
    setPlayPosMs(0);
  };

  const confirmDiscard = useCallback(() => {
    if (!text.trim() && !loading) {
      navigation.goBack();
      return;
    }
    setDiscardModalHasSaved(persistedAudioRef.current);
    setDiscardModalVisible(true);
  }, [loading, navigation, text]);

  useEffect(() => {
    if (Platform.OS !== 'android') {
      return;
    }
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (!navigation.isFocused()) {
        return false;
      }
      confirmDiscard();
      return true;
    });
    return () => sub.remove();
  }, [confirmDiscard, navigation]);

  useLayoutEffect(() => {
    navigation.setOptions({
      headerBackVisible: false,
      headerLeft: renderHeaderBackButton(confirmDiscard),
    });
  }, [confirmDiscard, navigation]);

  const formatMs = (ms: number): string => {
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    const m = Math.floor(totalSec / 60).toString().padStart(2, '0');
    const s = (totalSec % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
  };

  const togglePlay = async () => {
    try {
      if (playing && !playPaused) {
        await Sound.pausePlayer();
        setPlayPaused(true);
        return;
      }
      if (playing && playPaused) {
        await Sound.resumePlayer();
        setPlayPaused(false);
        return;
      }
      Sound.setSubscriptionDuration(0.2);
      Sound.addPlayBackListener(e => {
        setPlayPosMs(e.currentPosition);
        setPlayDurMs(e.duration);
      });
      Sound.addPlaybackEndListener(() => {
        setPlaying(false);
        setPlayPaused(false);
        setPlayPosMs(0);
        Sound.removePlayBackListener();
      });
      await Sound.startPlayer(audioPath);
      if (playSpeed !== 1) {
        await Sound.setPlaybackSpeed(playSpeed).catch(() => {});
      }
      setPlaying(true);
      setPlayPaused(false);
    } catch (e) {
      Alert.alert('Playback failed', String(e));
    }
  };

  const cyclePlaybackSpeed = async () => {
    const next: 1 | 1.25 | 1.5 = playSpeed === 1 ? 1.25 : playSpeed === 1.25 ? 1.5 : 1;
    setPlaySpeed(next);
    if (playing) {
      await Sound.setPlaybackSpeed(next).catch(() => {});
    }
  };

  const seekRelative = async (deltaMs: number) => {
    if (!playing || playDurMs <= 0) {
      return;
    }
    const target = Math.max(0, Math.min(playDurMs, playPosMs + deltaMs));
    await Sound.seekToPlayer(target).catch(() => {});
    setPlayPosMs(target);
  };

  const persistAudioIfAvailable = async (recordId: string) => {
    if (Platform.OS !== 'android') {
      return undefined;
    }
    persistingRef.current = true;
    try {
      const res = await PdfExport.persistAudioFile(audioPath, recordId);
      if (res) {
        persistedAudioRef.current = true;
        persistedPathsRef.current.add(res.audioPath);
        return res;
      }
    } catch {
      // Non-fatal: transcript can still be saved even if audio archiving fails.
    } finally {
      persistingRef.current = false;
      if (!mountedRef.current && !persistedPathsRef.current.has(audioPath)) {
        PdfExport.deleteLocalFile(audioPath).catch(() => {});
      }
    }
    return undefined;
  };

  const handleCancelTranscription = () => {
    PdfExport.cancelMedicalTranscription().catch(() => {});
  };

  const saveDraftOffline = async () => {
    const cleaned = text.trim();
    if (!cleaned) {
      Alert.alert('Nothing to save', 'Enter or transcribe text first.');
      return;
    }
    try {
      const draftId = `DRAFT-${Date.now()}`;
      const persisted = await persistAudioIfAvailable(draftId);
      await saveHistoryItem({
        id: draftId,
        title: cleaned.length > 64 ? `${cleaned.slice(0, 61)}...` : cleaned,
        time: new Date().toISOString(),
        status: 'pending',
        transcript: cleaned,
        audioPath: persisted?.audioPath,
        audioSha256: persisted?.audioSha256,
      });
      Alert.alert('Draft saved', 'Saved locally with audio replay. Open History to seal on-device.');
      navigation.popToTop();
    } catch (e) {
      Alert.alert('Could not save draft', String(e));
    }
  };

  const fileName = audioPath.split('/').pop() || 'recording';

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={styles.kicker}>REVIEW DICTATION</Text>
        <Text style={styles.title}>Transcript</Text>
        <Card style={styles.fileCard}>
          <Text style={styles.fileLabel}>RECORDING</Text>
          <Text style={styles.file}>{fileName}</Text>
        </Card>

        {silentAudio && !loading && !error ? (
          <Card style={styles.warningCard}>
            <StatusBadge label="NO SPEECH HEARD" tone="warning" />
            <Text style={styles.body}>
              No speech was detected in this recording. Check microphone access or enter the dictation below.
            </Text>
            <Text style={styles.note}>
              Check that your device microphone is enabled and not muted, then try again.
            </Text>
          </Card>
        ) : null}

        <View style={styles.sectionHeading}>
          <Text style={styles.sectionTitle}>
            {Platform.OS === 'android'
              ? engineUsed.startsWith('whisper')
                ? 'WHISPER SMALL.EN TRANSCRIPT'
                : 'MEDASR FINAL TRANSCRIPT'
              : 'DICTATED TEXT'}
          </Text>
          {!loading && !error ? <StatusBadge label="EDITABLE" tone="success" /> : null}
        </View>
        {error ? (
          <>
            <ErrorState message={error} onRetry={load} />
            <Card>
              <Text style={styles.body}>
                MedASR could not finish. Retry transcription or type the dictation manually.
              </Text>
              <TextInput
                style={styles.input}
                multiline
                value={text}
                onChangeText={setText}
                placeholder="Type clinical note manually..."
                placeholderTextColor={colors.textMuted}
                textAlignVertical="top"
                accessibilityLabel="Edit transcript"
              />
            </Card>
          </>
        ) : (
          <Card>
            {loading ? (
              <View style={styles.loadingBlock}>
                <View style={styles.loadingRow}>
                  <ActivityIndicator color={colors.primary} size="small" />
                  <Text style={styles.body}>
                    {Platform.OS === 'android'
                      ? progress
                        ? `Transcribing chunk ${progress.chunkIndex}/${progress.totalChunks}…`
                        : 'Transcribing recording with offline MedASR…'
                      : 'Transcribing recording…'}
                  </Text>
                </View>
                {progress ? (
                  <View style={styles.progressTrack}>
                    <View
                      style={[
                        styles.progressFill,
                        { width: `${Math.max(4, Math.min(100, progress.fraction * 100))}%` },
                      ]}
                    />
                  </View>
                ) : null}
                {Platform.OS === 'android' ? (
                  <Button
                    title="CANCEL TRANSCRIPTION"
                    variant="outline"
                    onPress={handleCancelTranscription}
                  />
                ) : null}
              </View>
            ) : (
              <TextInput
                style={styles.input}
                multiline
                value={text}
                onChangeText={setText}
                placeholder="No speech detected — edit or type transcript here"
                placeholderTextColor={colors.textMuted}
                textAlignVertical="top"
                accessibilityLabel="Edit transcript"
              />
            )}
          </Card>
        )}
        {dspMetrics && !loading ? (
          <Card style={styles.dspCard}>
            <View style={styles.suggestionHeader}>
              <StatusBadge label="DSP NOISE FILTER · 0 MB ML" tone="success" />
              <Text style={styles.dspStat}>
                SNR {dspMetrics.snrBeforeDb.toFixed(1)} → {dspMetrics.snrAfterDb.toFixed(1)} dB
                {dspMetrics.snrGainDb >= 0 ? ` (+${dspMetrics.snrGainDb.toFixed(1)} dB)` : ''}
              </Text>
            </View>
            <Text style={styles.suggestionHint}>
              Processed {dspMetrics.rawDurationS.toFixed(1)}s locally · kept {dspMetrics.keptDurationS.toFixed(1)}s clean · soft-attenuated {dspMetrics.filteredDurationS.toFixed(1)}s noise/siren (original WAV preserved for replay).
            </Text>
            {vadMetrics ? (
              <Text style={styles.suggestionHint}>
                VAD ({vadMetrics.backend}) · {vadMetrics.segmentCount} speech segment(s) · {vadMetrics.speechDurationS.toFixed(1)}s speech · {vadMetrics.trimmedSilenceS.toFixed(1)}s silence gated.
              </Text>
            ) : null}
            {dspMetrics.filteredSegments.length > 0 ? (
              <>
                <TouchableOpacity
                  style={styles.noiseToggle}
                  onPress={() => setShowNoiseLog(v => !v)}
                  accessibilityRole="button"
                  accessibilityState={{ expanded: showNoiseLog }}>
                  <Text style={styles.noiseToggleText}>
                    {showNoiseLog
                      ? 'HIDE FILTERED SEGMENTS −'
                      : `FILTERED NOISE / SIREN LOG (${dspMetrics.filteredSegments.length}) +`}
                  </Text>
                </TouchableOpacity>
                {showNoiseLog
                  ? dspMetrics.filteredSegments.map((seg, idx) => (
                      <View key={`${seg.startS}-${idx}`} style={styles.suggestionRow}>
                        <Text style={styles.suggestionHint}>
                          {seg.startS.toFixed(2)}s – {seg.endS.toFixed(2)}s ·{' '}
                          {seg.reason === 'narrowband_siren' ? 'Narrow-band siren/tone' : 'Non-vocal burst'} ·
                          peak ratio {seg.peakRatio.toFixed(2)} · RMS {seg.rms.toFixed(3)}
                        </Text>
                      </View>
                    ))
                  : null}
              </>
            ) : null}
          </Card>
        ) : null}
        {autoFixedTerms.length > 0 && !loading ? (
          <Card style={styles.dspCard}>
            <StatusBadge label="AUTO-NORMALIZED (NON-LASA)" tone="success" />
            <Text style={styles.suggestionHint}>
              {autoFixedTerms.map(s => `"${s.original}" → "${s.replacement}"`).join(' · ')}
            </Text>
          </Card>
        ) : null}
        {suggestions.length > 0 && !loading ? (
          <Card style={styles.suggestionCard}>
            <View style={styles.suggestionHeader}>
              <StatusBadge label="1-TAP DRUG VERIFY (LASA SAFE)" tone="warning" />
              {safeSuggestionCount > 1 ? (
                <TouchableOpacity
                  onPress={handleApplyAllSafe}
                  accessibilityRole="button"
                  accessibilityLabel="Apply all unambiguous medical term suggestions"
                  style={styles.applyAllButton}>
                  <Text style={styles.applyAllText}>APPLY ALL ({safeSuggestionCount})</Text>
                </TouchableOpacity>
              ) : null}
            </View>
            <Text style={styles.suggestionHint}>
              Tap once to fix flagged terms. Look-alike / sound-alike (LASA) drugs never auto-overwrite.
            </Text>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.quickChipBar}>
              {suggestions.slice(0, 6).map(item => (
                <TouchableOpacity
                  key={`chip-${item.id}`}
                  onPress={() => handleApplySuggestion(item)}
                  accessibilityRole="button"
                  style={[
                    styles.quickChip,
                    item.ambiguous && styles.quickChipLasa,
                  ]}>
                  <Text style={styles.quickChipText}>
                    {item.ambiguous ? '⚠ ' : ''}{item.original} → {item.replacement}
                  </Text>
                </TouchableOpacity>
              ))}
            </ScrollView>
            {suggestions.map(item => (
              <View key={item.id} style={styles.suggestionRow}>
                <View style={styles.suggestionCopy}>
                  <Text style={styles.suggestionText}>
                    <Text style={styles.suggestionOriginal}>"{item.original}"</Text>
                    {' → '}
                    <Text style={styles.suggestionReplacement}>"{item.replacement}"</Text>
                  </Text>
                  {item.ambiguous && item.alternatives?.length ? (
                    <Text style={styles.suggestionWarning}>
                      Verify against: {item.alternatives.join(', ')}
                    </Text>
                  ) : null}
                </View>
                <View style={styles.suggestionActions}>
                  <TouchableOpacity
                    onPress={() => handleApplySuggestion(item)}
                    accessibilityRole="button"
                    accessibilityLabel={`Replace ${item.original} with ${item.replacement}`}
                    style={styles.suggestionChipPrimary}>
                    <Text style={styles.suggestionChipPrimaryText}>
                      {item.ambiguous ? 'USE' : 'APPLY'}
                    </Text>
                  </TouchableOpacity>
                  {item.ambiguous && item.alternatives?.[0] ? (
                    <TouchableOpacity
                      onPress={() => handleApplySuggestion(item, item.alternatives![0])}
                      accessibilityRole="button"
                      accessibilityLabel={`Replace ${item.original} with ${item.alternatives![0]}`}
                      style={styles.suggestionChipSecondary}>
                      <Text style={styles.suggestionChipSecondaryText}>
                        {item.alternatives[0]}
                      </Text>
                    </TouchableOpacity>
                  ) : null}
                  <TouchableOpacity
                    onPress={() => handleDismissSuggestion(item.id)}
                    accessibilityRole="button"
                    accessibilityLabel={`Dismiss suggestion for ${item.original}`}
                    style={styles.suggestionChipSecondary}>
                    <Text style={styles.suggestionChipSecondaryText}>DISMISS</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ))}
          </Card>
        ) : null}
        <Text style={styles.note}>
          Check medication names, doses, routes, and times before creating the handover.
        </Text>
      </ScrollView>

      <View style={[styles.footer, { paddingBottom: spacing.md + insets.bottom }]}>
        {playing ? (
          <View style={styles.playbackBar}>
            <Text style={styles.playbackTime}>
              {formatMs(playPosMs)} / {formatMs(playDurMs)}
            </Text>
            <View style={styles.playbackControls}>
              <TouchableOpacity style={styles.miniChip} onPress={() => seekRelative(-5000)} accessibilityRole="button" accessibilityLabel="Seek back 5 seconds">
                <Text style={styles.miniChipText}>-5s</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.miniChip} onPress={() => seekRelative(5000)} accessibilityRole="button" accessibilityLabel="Seek forward 5 seconds">
                <Text style={styles.miniChipText}>+5s</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.miniChip} onPress={cyclePlaybackSpeed} accessibilityRole="button" accessibilityLabel="Change playback speed">
                <Text style={styles.miniChipText}>{playSpeed}x</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.miniChip} onPress={stopPlaybackIfNeeded} accessibilityRole="button" accessibilityLabel="Stop playback">
                <Text style={styles.miniChipText}>STOP</Text>
              </TouchableOpacity>
            </View>
          </View>
        ) : null}
        <View style={styles.footerRow}>
          <View style={styles.halfButton}>
            <Button
              title={playing ? (playPaused ? 'RESUME' : 'PAUSE') : 'PLAY AUDIO'}
              variant="secondary"
              onPress={togglePlay}
              disabled={loading}
            />
          </View>
          <View style={styles.halfButton}>
            <Button title="RE-RECORD" variant="outline" onPress={confirmDiscard} />
          </View>
        </View>
        {text.trim() ? (
          <View style={styles.footerRow}>
            <View style={styles.halfButton}>
              <Button title="SAVE DRAFT" variant="outline" onPress={saveDraftOffline} />
            </View>
            <View style={styles.halfButton}>
              <Button
                title="EXTRACT HANDOVER"
                onPress={async () => {
                  await stopPlaybackIfNeeded();
                  const cleaned = text.trim();
                  const recId =
                    lastExtractRef.current && lastExtractRef.current.text === cleaned
                      ? lastExtractRef.current.id
                      : `REC-${Date.now()}`;
                  lastExtractRef.current = { text: cleaned, id: recId };
                  const persisted = await persistAudioIfAvailable(recId);
                  navigation.navigate('Note', {
                    transcript: cleaned,
                    draftId: recId,
                    audioPath: persisted?.audioPath,
                    audioSha256: persisted?.audioSha256,
                  });
                }}
                disabled={loading}
              />
            </View>
          </View>
        ) : null}
      </View>

      <Modal
        visible={discardModalVisible}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setDiscardModalVisible(false)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalBox}>
            <StatusBadge
              label={discardModalHasSaved ? 'COPY SAVED ON-DEVICE' : 'UNSAVED RECORDING'}
              tone={discardModalHasSaved ? 'warning' : 'danger'}
            />
            <Text style={styles.modalTitle}>
              {discardModalHasSaved ? 'Leave transcript screen?' : 'Discard transcript?'}
            </Text>
            <Text style={styles.modalBody}>
              {discardModalHasSaved
                ? 'Any handover note or draft you already saved keeps its own archived audio recording. Leaving now clears only this temporary transcript screen and its temp audio copy.'
                : 'Leaving now will discard this transcript and delete the temporary audio recording.'}
            </Text>
            <View style={styles.modalActions}>
              <View style={styles.halfButton}>
                <Button
                  title={discardModalHasSaved ? 'STAY HERE' : 'KEEP EDITING'}
                  variant="outline"
                  compact
                  onPress={() => setDiscardModalVisible(false)}
                />
              </View>
              <View style={styles.halfButton}>
                <Button
                  title={discardModalHasSaved ? 'LEAVE' : 'DISCARD'}
                  variant={discardModalHasSaved ? 'primary' : 'danger'}
                  compact
                  onPress={() => {
                    setDiscardModalVisible(false);
                    navigation.goBack();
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
  content: { padding: spacing.md, paddingBottom: spacing.xl },
  kicker: { fontSize: font.small, color: colors.primary, fontWeight: '900', letterSpacing: 0.8 },
  title: { fontSize: font.heading, fontWeight: '900', color: colors.text, marginVertical: spacing.xs },
  fileCard: { borderLeftWidth: 4, borderLeftColor: colors.primary },
  fileLabel: { fontSize: font.small, fontWeight: '800', color: colors.textMuted, letterSpacing: 0.6 },
  file: { fontSize: font.body, color: colors.text, fontWeight: '700', marginTop: spacing.xs },
  warningCard: { borderColor: colors.warning },
  body: { fontSize: font.body, color: colors.text, lineHeight: 24, marginTop: spacing.sm },
  sectionHeading: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: spacing.sm },
  sectionTitle: { fontSize: font.title, fontWeight: '900', color: colors.text },
  loadingBlock: { gap: spacing.sm },
  loadingRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 56 },
  progressTrack: { height: 6, backgroundColor: colors.background, borderRadius: radius.round, overflow: 'hidden' },
  progressFill: { height: '100%', backgroundColor: colors.primary },
  playbackBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: spacing.xs },
  playbackTime: { fontSize: font.small, color: colors.textMuted, fontWeight: '700', fontVariant: ['tabular-nums'] },
  playbackControls: { flexDirection: 'row', gap: spacing.xs },
  miniChip: { paddingHorizontal: spacing.sm, paddingVertical: 5, borderRadius: radius.sm, borderWidth: 1, borderColor: colors.border },
  miniChipText: { color: colors.text, fontSize: font.small, fontWeight: '800' },
  input: {
    minHeight: 168,
    fontSize: font.body,
    color: colors.text,
    lineHeight: 24,
    padding: spacing.md,
    borderWidth: 1.5,
    borderColor: colors.border,
    backgroundColor: colors.background,
    borderRadius: radius.sm,
  },
  note: { fontSize: font.small, color: colors.textMuted, marginTop: spacing.sm, lineHeight: 19 },
  suggestionCard: { borderColor: colors.warning },
  dspCard: { borderColor: colors.success },
  dspStat: { fontSize: font.small, color: colors.success, fontWeight: '800', fontVariant: ['tabular-nums'] },
  noiseToggle: { paddingVertical: 6 },
  noiseToggleText: { fontSize: 12, color: colors.primary, fontWeight: '900' },
  suggestionHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: spacing.xs },
  quickChipBar: { flexGrow: 0, marginBottom: spacing.xs },
  quickChip: { paddingHorizontal: spacing.sm, paddingVertical: 10, borderRadius: radius.round, backgroundColor: colors.primary, marginRight: spacing.xs },
  quickChipLasa: { backgroundColor: colors.warning },
  quickChipText: { color: '#FFFFFF', fontSize: font.small, fontWeight: '900' },
  applyAllButton: { paddingHorizontal: spacing.sm, paddingVertical: 6, borderRadius: radius.sm, backgroundColor: colors.primary },
  applyAllText: { color: '#FFFFFF', fontSize: font.small, fontWeight: '800' },
  suggestionHint: { fontSize: font.small, color: colors.textMuted, marginTop: spacing.xs, marginBottom: spacing.sm, lineHeight: 18 },
  suggestionRow: { borderTopWidth: 1, borderTopColor: colors.border, paddingTop: spacing.sm, marginTop: spacing.sm, gap: spacing.xs },
  suggestionCopy: { gap: 2 },
  suggestionText: { color: colors.text, fontSize: font.body, lineHeight: 22 },
  suggestionOriginal: { color: colors.textMuted },
  suggestionReplacement: { color: colors.text, fontWeight: '800' },
  suggestionWarning: { color: colors.warning, fontSize: font.small, fontWeight: '700' },
  suggestionActions: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  suggestionChipPrimary: { paddingHorizontal: spacing.sm, paddingVertical: 6, borderRadius: radius.sm, backgroundColor: colors.primary },
  suggestionChipPrimaryText: { color: '#FFFFFF', fontSize: font.small, fontWeight: '800' },
  suggestionChipSecondary: { paddingHorizontal: spacing.sm, paddingVertical: 6, borderRadius: radius.sm, borderWidth: 1, borderColor: colors.border },
  suggestionChipSecondaryText: { color: colors.textMuted, fontSize: font.small, fontWeight: '700' },
  footer: { padding: spacing.md, backgroundColor: colors.surface, borderTopWidth: 1.5, borderTopColor: colors.border, gap: spacing.sm },
  footerRow: { flexDirection: 'row', gap: spacing.sm },
  halfButton: { flex: 1 },
  headerBackButton: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: spacing.xs,
  },
  headerBackArrowWrap: {
    width: 18,
    height: 18,
    justifyContent: 'center',
  },
  headerBackChevron: {
    width: 10,
    height: 10,
    borderLeftWidth: 2.2,
    borderBottomWidth: 2.2,
    borderColor: colors.text,
    transform: [{ rotate: '45deg' }],
    marginLeft: 2,
  },
  headerBackStem: {
    position: 'absolute',
    left: 2,
    width: 15,
    height: 2.2,
    backgroundColor: colors.text,
    borderRadius: 1,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.72)',
    justifyContent: 'center',
    padding: spacing.md,
  },
  modalBox: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1.5,
    borderColor: colors.border,
    padding: spacing.md,
    gap: spacing.sm,
  },
  modalTitle: { fontSize: font.title, fontWeight: '900', color: colors.text },
  modalBody: { fontSize: font.body, color: colors.textMuted, lineHeight: 23 },
  modalActions: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.xs },
});
