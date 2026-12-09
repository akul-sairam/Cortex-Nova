import React from 'react';
import { StyleSheet, Text, View, ViewStyle } from 'react-native';
import { colors, font, radius, spacing } from '../theme';

export type BadgeTone = 'success' | 'danger' | 'warning' | 'info' | 'neutral' | 'purple';

interface Props {
  label: string;
  tone?: BadgeTone;
  style?: ViewStyle;
}

const TONE_MAP: Record<BadgeTone, { bg: string; fg: string; border: string }> = {
  success: { bg: colors.greenDim, fg: colors.green, border: colors.green },
  danger: { bg: colors.redDim, fg: colors.red, border: colors.red },
  warning: { bg: colors.yellowDim, fg: colors.yellow, border: colors.yellow },
  info: { bg: colors.cyanDim, fg: colors.cyan, border: colors.cyan },
  purple: { bg: colors.purpleDim, fg: colors.purple, border: colors.purple },
  neutral: { bg: colors.surfaceInset, fg: colors.textSecondary, border: colors.borderStrong },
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
    borderWidth: 1.5,
  },
  text: {
    fontSize: font.micro,
    fontWeight: '800',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
  },
});
