import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { colors, font, radius, spacing, touchTargetMin } from '../theme';
import ActionButton from './ActionButton';

interface Props {
  message: string;
  onRetry?: () => void;
  onDismiss?: () => void;
}

export default function ErrorBanner({ message, onRetry, onDismiss }: Props) {
  return (
    <View style={styles.box}>
      <View style={styles.headerRow}>
        <Text style={styles.title}>Notice</Text>
        {onDismiss ? (
          <TouchableOpacity onPress={onDismiss} style={styles.closeBtn} accessibilityRole="button">
            <Text style={styles.closeText}>Dismiss</Text>
          </TouchableOpacity>
        ) : null}
      </View>
      <Text style={styles.body}>{message}</Text>
      {onRetry ? (
        <ActionButton
          title="Retry"
          variant="secondary"
          compact
          onPress={onRetry}
          style={styles.retryBtn}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  box: {
    backgroundColor: colors.dangerSurface,
    borderWidth: 1,
    borderColor: colors.danger,
    borderRadius: radius.md,
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.xs,
  },
  title: {
    color: colors.dangerText,
    fontSize: font.body,
    fontWeight: '600',
  },
  closeBtn: {
    minHeight: 36,
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
  },
  closeText: {
    color: colors.textSecondary,
    fontSize: font.small,
    fontWeight: '600',
  },
  body: {
    color: colors.text,
    fontSize: font.body - 1,
    lineHeight: 20,
  },
  retryBtn: {
    marginTop: spacing.sm,
    minHeight: touchTargetMin,
  },
});
