import React from 'react';
import { Text, StyleSheet } from 'react-native';
import Card from './Card';
import Button from './Button';
import StatusBadge from './StatusBadge';
import { colors, spacing, font } from '../theme';

type Props = {
  message: string;
  onRetry: () => void;
  title?: string;
  hint?: string;
};

export default function ErrorState({ message, onRetry, title, hint }: Props) {
  return (
    <Card style={{ borderColor: colors.danger }}>
      <StatusBadge label="Problem" tone="danger" />
      <Text style={styles.title}>{title || 'Transcription failed'}</Text>
      <Text style={styles.body}>{message}</Text>
      <Text style={styles.hint}>
        {hint ||
          'Cortex Nova runs 100% on this phone without any server or internet. Try again, and check microphone permission and available storage.'}
      </Text>
      <Button title="Try again" onPress={onRetry} />
    </Card>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: font.title, fontWeight: '700', color: colors.text, marginTop: spacing.sm },
  body: { fontSize: font.body, color: colors.text, marginTop: spacing.sm },
  hint: { fontSize: font.small, color: colors.textMuted, marginVertical: spacing.md },
});
