import React, { useCallback, useEffect, useState } from 'react';
import { ScrollView, View, Text, TextInput, StyleSheet, Alert } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import Sound from 'react-native-nitro-sound';
import type { RootStackParamList } from '../types';
import { transcribeAudio } from '../api';
import { saveHistoryItem } from '../storage';
import Button from '../components/Button';
import Card from '../components/Card';
import ErrorState from '../components/ErrorState';
import { colors, spacing, font, radius } from '../theme';

type Props = NativeStackScreenProps<RootStackParamList, 'Transcript'>;

export default function TranscriptScreen({ navigation, route }: Props) {
  const { audioPath } = route.params;
  const [text, setText] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [playing, setPlaying] = useState(false);

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    transcribeAudio(audioPath)
      .then(setText)
      .catch(e => setError(e?.message ?? 'Could not reach the edge server.'))
      .finally(() => setLoading(false));
  }, [audioPath]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    return () => {
      Sound.stopPlayer().catch(() => {});
      Sound.removePlayBackListener();
      Sound.removePlaybackEndListener();
    };
  }, []);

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
    await saveHistoryItem({
      id: `DRAFT-${Date.now()}`,
      title: cleaned.length > 64 ? `${cleaned.slice(0, 61)}...` : cleaned,
      time: new Date().toISOString(),
      status: 'pending',
      transcript: cleaned,
    });
    Alert.alert('Draft saved', 'Saved locally for offline sync later.');
    navigation.popToTop();
  };

  const fileName = audioPath.split('/').pop() || 'recording';

  return (
    <View style={styles.container}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={styles.label}>Recording saved</Text>
        <Card>
          <Text style={styles.file}>{fileName}</Text>
        </Card>

        <Text style={styles.label}>Dictated Transcript</Text>
        {error ? (
          <>
            <ErrorState message={error} onRetry={load} />
            <Card>
              <Text style={styles.note}>
                Backend unreachable? Type what you dictated below to extract later or save as an offline draft.
              </Text>
              <TextInput
                style={styles.input}
                multiline
                value={text}
                onChangeText={setText}
                placeholder="Type clinical note manually..."
                placeholderTextColor={colors.textMuted}
                textAlignVertical="top"
              />
            </Card>
          </>
        ) : (
          <Card>
            {loading ? (
              <Text style={styles.body}>Transcribing audio offline...</Text>
            ) : (
              <TextInput
                style={styles.input}
                multiline
                value={text}
                onChangeText={setText}
                placeholder="No speech detected — edit or type transcript here"
                placeholderTextColor={colors.textMuted}
                textAlignVertical="top"
              />
            )}
          </Card>
        )}
        <Text style={styles.note}>
          Review and fix any misheard terms before generating the structured clinical note.
        </Text>
      </ScrollView>

      <View style={styles.footer}>
        <Button
          title={playing ? 'Stop playback' : 'Play recording'}
          variant="outline"
          onPress={togglePlay}
        />
        <View style={styles.gap} />
        <Button
          title="Generate Note"
          onPress={() => navigation.navigate('Note', { transcript: text.trim() })}
          disabled={loading || !text.trim()}
        />
        {text.trim() ? (
          <>
            <View style={styles.gap} />
            <Button title="Save offline draft" variant="outline" onPress={saveDraftOffline} />
          </>
        ) : null}
        <View style={styles.gap} />
        <Button title="Record again" variant="outline" onPress={() => navigation.goBack()} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.lg },
  label: {
    fontSize: font.small,
    color: colors.textMuted,
    textTransform: 'uppercase',
    fontWeight: '700',
    marginBottom: spacing.sm,
  },
  file: { fontSize: font.body, color: colors.text },
  body: { fontSize: font.title, color: colors.textMuted, lineHeight: 28 },
  input: {
    minHeight: 120,
    fontSize: font.body,
    color: colors.text,
    lineHeight: 24,
    padding: spacing.xs,
    borderRadius: radius.sm,
  },
  note: { fontSize: font.small, color: colors.textMuted, marginTop: spacing.xs },
  footer: {
    padding: spacing.lg,
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  gap: { height: spacing.sm },
});
