import React from 'react';
import { StyleSheet, Text, View, ViewStyle } from 'react-native';
import { colors, font, radius, spacing } from '../theme';

export type BadgeTone = 'success' | 'danger' | 'warning' | 'primary' | 'neutral';

interface Props {
  label: string;
  tone?: BadgeTone;
  style?: ViewStyle;
}

const TONE_MAP: Record<BadgeTone, { bg: string; fg: string; border: string }> = {
  success: { bg: colors.successSurface, fg: colors.successText, border: colors.success },
  danger: { bg: colors.dangerSurface, fg: colors.dangerText, border: colors.danger },
  warning: { bg: colors.warningSurface, fg: colors.warningText, border: colors.warning },
  primary: { bg: colors.primarySurface, fg: '#93C5FD', border: colors.primary },
  neutral: { bg: colors.surfaceInset, fg: colors.textSecondary, border: colors.border },
};

export default function StatusBadge({ label, tone = 'neutral', style }: Props) {
  const palette = TONE_MAP[tone];
  return (
    <View
      style={[
        styles.badge,
        { backgroundColor: palette.bg, borderColor: palette.border },
        style,
      ]}>
      <Text style={[styles.text, { color: palette.fg }]}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    alignSelf: 'flex-start',
    paddingVertical: 3,
    paddingHorizontal: spacing.sm,
    borderRadius: radius.sm,
    borderWidth: 1,
  },
  text: {
    fontSize: font.caption,
    fontWeight: '600',
  },
});
