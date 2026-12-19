import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  BackHandler,
  KeyboardAvoidingView,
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
import { transcribeAudio } from '../api';
import { PdfExport } from '../native/PdfExport';
import {
  applyAllSafeSuggestions,
  applyMedicalTermSuggestion,
  findMedicalTermSuggestions,
  type MedicalTermSuggestion,
} from '../medicalTermCorrector';
import {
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

export default function TranscriptScreen({ navigation, route }: Props) {
  const { audioPath } = route.params;
  const insets = useSafeAreaInsets();
  const [text, setText] = useState('');
  const [silentAudio, setSilentAudio] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);
  const [dismissedIds, setDismissedIds] = useState<string[]>([]);
  const mountedRef = useRef(true);
  const transcribingRef = useRef(false);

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
    return findMedicalTermSuggestions(text).filter(s => !dismissed.has(s.id));
  }, [dismissedIds, loading, text]);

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
    setDismissedIds([]);
    if (Platform.OS === 'android') {
      const runMedAsr = () => {
        const transcription = PdfExport.transcribeMedicalAudio(audioPath);
        if (!transcription) {
          if (mountedRef.current) {
            setError('The on-device MedASR engine is unavailable in this app build.');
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
            setText(result);
            setSilentAudio(!result.trim());
          })
          .catch(e => {
            if (!mountedRef.current) {
              return;
            }
            setError(e?.message ?? 'On-device MedASR transcription failed.');
          })
          .finally(() => {
            transcribingRef.current = false;
            if (mountedRef.current) {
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
        'By continuing, you agree to comply with Google’s HAI-DEF Terms and Prohibited Use Policy. Do not use this demo for clinical decisions or unlicensed medical practice, in a way that could make Google a medical-device manufacturer, or in violation of applicable law. Obtain any required health regulatory authorization. Verify every transcript; the model can make serious errors. The full terms and policy are included with the app.',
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
      return;
    }
    transcribeAudio(audioPath)
      .then(res => {
        if (!mountedRef.current) {
          return;
        }
        setText(res.text);
        setSilentAudio(res.silent || !res.text);
      })
      .catch(e => {
        if (!mountedRef.current) {
          return;
        }
        setError(e?.message ?? 'Could not reach the edge server.');
      })
      .finally(() => {
        if (mountedRef.current) {
          setLoading(false);
        }
      });
  }, [audioPath]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    return () => {
      Sound.stopPlayer().catch(() => {});
      Sound.removePlayBackListener();
      Sound.removePlaybackEndListener();
      // Only delete temp WAV once native inference isn't reading it.
      if (!transcribingRef.current) {
        PdfExport.deleteLocalFile(audioPath).catch(() => {});
      }
    };
  }, [audioPath]);

  const stopPlaybackIfNeeded = async () => {
    if (!playing) {
      return;
    }
    await Sound.stopPlayer().catch(() => {});
    Sound.removePlayBackListener();
    Sound.removePlaybackEndListener();
    setPlaying(false);
  };

  const confirmDiscard = useCallback(() => {
    if (!text.trim() && !loading) {
      navigation.goBack();
      return;
    }
    Alert.alert(
      'Discard transcript?',
      'Leaving now will discard this transcript and delete the temporary audio recording.',
      [
        { text: 'Keep editing', style: 'cancel' },
        { text: 'Discard', style: 'destructive', onPress: () => navigation.goBack() },
      ],
    );
  }, [loading, navigation, text]);

  useEffect(() => {
    if (Platform.OS !== 'android') {
      return;
    }
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      confirmDiscard();
      return true;
    });
    return () => sub.remove();
  }, [confirmDiscard]);

  const togglePlay = async () => {
    try {
      if (playing) {
        await Sound.stopPlayer();
        Sound.removePlayBackListener();
        Sound.removePlaybackEndListener();
        setPlaying(false);
        return;
      }
      Sound.addPlaybackEndListener(() => setPlaying(false));
      await Sound.startPlayer(audioPath);
      setPlaying(true);
    } catch (e) {
      Alert.alert('Playback failed', String(e));
    }
  };

  const saveDraftOffline = async () => {
    const cleaned = text.trim();
    if (!cleaned) {
      Alert.alert('Nothing to save', 'Enter or transcribe text first.');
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
      Alert.alert('Draft saved', 'Saved locally for offline sync later.');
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
              On an emulator, enable its microphone and select the host audio input.
            </Text>
          </Card>
        ) : null}

        <View style={styles.sectionHeading}>
          <Text style={styles.sectionTitle}>
            {Platform.OS === 'android' ? 'MEDASR FINAL TRANSCRIPT' : 'DICTATED TEXT'}
          </Text>
          {!loading && !error ? <StatusBadge label="EDITABLE" tone="success" /> : null}
        </View>
        {error ? (
          <>
            <ErrorState message={error} onRetry={load} />
            <Card>
              <Text style={styles.body}>
                {Platform.OS === 'android'
                  ? 'MedASR could not finish. Retry transcription or type the dictation manually.'
                  : 'Backend unreachable? Type the dictation here to extract later or save as an offline draft.'}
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
              <View style={styles.loadingRow}>
                <ActivityIndicator color={colors.primary} size="small" />
                <Text style={styles.body}>
                  {Platform.OS === 'android'
                    ? 'Transcribing recording with offline MedASR…'
                    : 'Transcribing recording…'}
                </Text>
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
        {suggestions.length > 0 && !loading ? (
          <Card style={styles.suggestionCard}>
            <View style={styles.suggestionHeader}>
              <StatusBadge label="POSSIBLE MEDICAL TERMS — VERIFY" tone="warning" />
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
              Review before applying. Sound-alike/look-alike drugs are never auto-applied.
            </Text>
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
        <View style={styles.footerRow}>
          <View style={styles.halfButton}>
            <Button
              title={playing ? 'STOP PLAYBACK' : 'PLAY AUDIO'}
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
                  navigation.navigate('Note', { transcript: text.trim() });
                }}
                disabled={loading}
              />
            </View>
          </View>
        ) : null}
      </View>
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
  loadingRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 72 },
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
  suggestionHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: spacing.xs },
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
});
