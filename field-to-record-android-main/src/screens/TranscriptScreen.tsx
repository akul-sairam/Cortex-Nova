import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Sound from 'react-native-nitro-sound';
import type { RootStackParamList } from '../types';
import { transcribeAudio } from '../api';
import { PdfExport } from '../native/PdfExport';
import { saveHistoryItem } from '../storage';
import Button from '../components/Button';
import Card from '../components/Card';
import ErrorState from '../components/ErrorState';
import StatusBadge from '../components/StatusBadge';
import { colors, spacing, font, radius } from '../theme';

type Props = NativeStackScreenProps<RootStackParamList, 'Transcript'>;

export default function TranscriptScreen({ navigation, route }: Props) {
  const { audioPath, streamedTranscript } = route.params;
  const insets = useSafeAreaInsets();
  const [text, setText] = useState('');
  const [silentAudio, setSilentAudio] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    setSilentAudio(false);
    if (Platform.OS === 'android') {
      if (streamedTranscript !== undefined) {
        setText(streamedTranscript);
        setSilentAudio(!streamedTranscript.trim());
      }
      const runMedAsr = () => {
        const transcription = PdfExport.transcribeMedicalAudio(audioPath);
        if (!transcription) {
          setError('The on-device MedASR engine is unavailable in this app build.');
          setLoading(false);
          return;
        }
        transcription
          .then(result => {
            if (!result.trim() && streamedTranscript?.trim()) {
              setText(streamedTranscript);
              setSilentAudio(false);
              setError('MedASR returned no text. Showing the live preview; review it carefully.');
              return;
            }
            setText(result);
            setSilentAudio(!result.trim());
          })
          .catch(e =>
            setError(
              `${e?.message ?? 'On-device MedASR transcription failed.'}${
                streamedTranscript?.trim()
                  ? ' The live preview is still available for correction.'
                  : ''
              }`,
            ),
          )
          .finally(() => setLoading(false));
      };
      Alert.alert(
        'MedASR model terms',
        'By continuing, you agree to comply with Google’s HAI-DEF Terms and Prohibited Use Policy. Do not use this demo for clinical decisions or unlicensed medical practice, in a way that could make Google a medical-device manufacturer, or in violation of applicable law. Obtain any required health regulatory authorization. Verify every transcript; the model can make serious errors. The full terms and policy are included with the app.',
        [
          {
            text: 'Cancel',
            style: 'cancel',
            onPress: () => setLoading(false),
          },
          {
            text: 'Agree & transcribe',
            onPress: runMedAsr,
          },
        ],
      );
      return;
    }
    if (streamedTranscript !== undefined) {
      setText(streamedTranscript);
      setSilentAudio(!streamedTranscript.trim());
      setLoading(false);
      return;
    }
    transcribeAudio(audioPath)
      .then(res => {
        setText(res.text);
        setSilentAudio(res.silent || !res.text);
      })
      .catch(e => setError(e?.message ?? 'Could not reach the edge server.'))
      .finally(() => setLoading(false));
  }, [audioPath, streamedTranscript]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    return () => {
      Sound.stopPlayer().catch(() => {});
      Sound.removePlayBackListener();
      Sound.removePlaybackEndListener();
      PdfExport.deleteLocalFile(audioPath).catch(() => {});
    };
  }, [audioPath]);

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
    <View style={styles.container}>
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
                  ? 'MedASR could not finish. Check the live preview, correct it, or type the dictation manually.'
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
                    ? 'Refining the live preview with offline MedASR…'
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
        {Platform.OS === 'android' &&
        streamedTranscript?.trim() &&
        !loading &&
        !error ? (
          <Card>
            <StatusBadge label="VOSK LIVE PREVIEW — COMPARE" tone="warning" />
            <Text style={styles.body}>{streamedTranscript}</Text>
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
            <Button title="RE-RECORD" variant="outline" onPress={() => navigation.goBack()} />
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
                onPress={() => navigation.navigate('Note', { transcript: text.trim() })}
                disabled={loading}
              />
            </View>
          </View>
        ) : null}
      </View>
    </View>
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
  footer: { padding: spacing.md, backgroundColor: colors.surface, borderTopWidth: 1.5, borderTopColor: colors.border, gap: spacing.sm },
  footerRow: { flexDirection: 'row', gap: spacing.sm },
  halfButton: { flex: 1 },
});
