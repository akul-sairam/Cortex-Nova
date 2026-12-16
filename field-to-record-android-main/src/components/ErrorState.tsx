import React from 'react';
import { Text, StyleSheet } from 'react-native';
import Card from './Card';
import Button from './Button';
import StatusBadge from './StatusBadge';
import { colors, spacing, font } from '../theme';

type Props = { message: string; onRetry: () => void };

export default function ErrorState({ message, onRetry }: Props) {
  return (
    <Card style={{ borderColor: colors.danger }}>
      <StatusBadge label="Problem" tone="danger" />
      <Text style={styles.title}>Something went wrong</Text>
      <Text style={styles.body}>{message}</Text>
      <Text style={styles.hint}>Check that the backend device is connected, then try again.</Text>
      <Button title="Try again" onPress={onRetry} />
    </Card>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: font.title, fontWeight: '700', color: colors.text, marginTop: spacing.sm },
  body: { fontSize: font.body, color: colors.text, marginTop: spacing.sm },
  hint: { fontSize: font.small, color: colors.textMuted, marginVertical: spacing.md },
});