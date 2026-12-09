import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { colors, font, radius, spacing, touchTargetMin } from '../theme';
import TacticalButton from './TacticalButton';

interface Props {
  message: string;
  onRetry?: () => void;
  onDismiss?: () => void;
}

export default function ErrorBanner({ message, onRetry, onDismiss }: Props) {
  return (
    <View style={styles.box}>
      <View style={styles.headerRow}>
        <Text style={styles.title}>SYSTEM ALERT</Text>
        {onDismiss ? (
          <TouchableOpacity onPress={onDismiss} style={styles.closeBtn} accessibilityRole="button">
            <Text style={styles.closeText}>DISMISS</Text>
          </TouchableOpacity>
        ) : null}
      </View>
      <Text style={styles.body}>{message}</Text>
      {onRetry ? (
        <TacticalButton
          title="Retry Request"
          variant="surface"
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
    backgroundColor: colors.redDim,
    borderWidth: 2,
    borderColor: colors.red,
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
    color: colors.red,
    fontSize: font.small,
    fontWeight: '900',
    letterSpacing: 0.8,
  },
  closeBtn: {
    minHeight: 32,
    justifyContent: 'center',
    paddingHorizontal: spacing.sm,
  },
  closeText: {
    color: colors.text,
    fontSize: font.micro,
    fontWeight: '800',
  },
  body: {
    color: colors.text,
    fontSize: font.small,
    lineHeight: 18,
  },
  retryBtn: {
    marginTop: spacing.sm,
    minHeight: touchTargetMin,
  },
});
