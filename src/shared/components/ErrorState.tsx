import React from 'react';
import { StyleSheet, Text } from 'react-native';
import Card from './Card';
import Button from './Button';
import StatusBadge from './StatusBadge';
import { colors, font, spacing } from '../../core/theme/theme';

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
      <Text style={styles.title}>{title || 'Could not process audio'}</Text>
      <Text style={styles.body}>{message}</Text>
      <Text style={styles.hint}>
        {hint || 'Check microphone access and free storage, then try again.'}
      </Text>
      <Button title="Try Again" onPress={onRetry} />
    </Card>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: font.title, fontWeight: '700', color: colors.text, marginTop: spacing.sm },
  body: { fontSize: font.body, color: colors.text, marginTop: spacing.sm },
  hint: { fontSize: font.small, color: colors.textMuted, marginVertical: spacing.md },
});
