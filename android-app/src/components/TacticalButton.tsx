import React from 'react';
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TouchableOpacity,
  ViewStyle,
} from 'react-native';
import { colors, font, radius, spacing, touchTargetMin } from '../theme';

type Variant = 'yellow' | 'green' | 'red' | 'cyan' | 'surface' | 'outline';

interface Props {
  title: string;
  onPress: () => void;
  variant?: Variant;
  disabled?: boolean;
  loading?: boolean;
  compact?: boolean;
  style?: ViewStyle;
}

const VARIANT_STYLES: Record<Variant, { bg: string; fg: string; border: string }> = {
  yellow: { bg: colors.yellow, fg: colors.inkOnAccent, border: colors.shadow },
  green: { bg: colors.green, fg: colors.inkOnAccent, border: colors.shadow },
  red: { bg: colors.red, fg: '#FFFFFF', border: colors.shadow },
  cyan: { bg: colors.cyan, fg: colors.inkOnAccent, border: colors.shadow },
  surface: { bg: colors.surfaceElevated, fg: colors.text, border: colors.borderStrong },
  outline: { bg: colors.surfaceInset, fg: colors.yellow, border: colors.yellow },
};

export default function TacticalButton({
  title,
  onPress,
  variant = 'yellow',
  disabled = false,
  loading = false,
  compact = false,
  style,
}: Props) {
  const palette = VARIANT_STYLES[variant];
  const isBlocked = disabled || loading;

  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityState={{ disabled: isBlocked }}
      activeOpacity={0.82}
      disabled={isBlocked}
      onPress={onPress}
      style={[
        styles.base,
        compact ? styles.compact : styles.regular,
        {
          backgroundColor: palette.bg,
          borderColor: palette.border,
        },
        isBlocked && styles.disabled,
        style,
      ]}>
      {loading ? (
        <ActivityIndicator color={palette.fg} size="small" />
      ) : (
        <Text
          numberOfLines={1}
          style={[
            styles.text,
            compact && styles.compactText,
            { color: palette.fg },
          ]}>
          {title}
        </Text>
      )}
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  base: {
    minHeight: touchTargetMin,
    borderWidth: 2,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: colors.shadow,
    shadowOffset: { width: 3, height: 3 },
    shadowOpacity: 1,
    shadowRadius: 0,
    elevation: 4,
  },
  regular: {
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg,
  },
  compact: {
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
  },
  disabled: {
    opacity: 0.45,
  },
  text: {
    fontSize: font.body,
    fontWeight: '800',
    letterSpacing: 0.5,
    textTransform: 'uppercase',
  },
  compactText: {
    fontSize: font.small,
  },
});
