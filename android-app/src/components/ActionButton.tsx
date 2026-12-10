import React from 'react';
import {
  ActivityIndicator,
  StyleSheet,
  Text,
  TouchableOpacity,
  ViewStyle,
} from 'react-native';
import { colors, font, radius, spacing, touchTargetMin } from '../theme';

export type ButtonVariant = 'primary' | 'danger' | 'secondary' | 'success';

interface Props {
  title: string;
  onPress: () => void;
  variant?: ButtonVariant;
  disabled?: boolean;
  loading?: boolean;
  compact?: boolean;
  large?: boolean;
  style?: ViewStyle;
}

const VARIANT_MAP: Record<ButtonVariant, { bg: string; fg: string; border: string }> = {
  primary: { bg: colors.primary, fg: colors.white, border: colors.primary },
  danger: { bg: colors.danger, fg: colors.white, border: colors.danger },
  secondary: { bg: colors.surfaceElevated, fg: colors.text, border: colors.borderStrong },
  success: { bg: colors.success, fg: colors.white, border: colors.success },
};

export default function ActionButton({
  title,
  onPress,
  variant = 'primary',
  disabled = false,
  loading = false,
  compact = false,
  large = false,
  style,
}: Props) {
  const palette = VARIANT_MAP[variant];
  const isBlocked = disabled || loading;

  return (
    <TouchableOpacity
      accessibilityRole="button"
      accessibilityState={{ disabled: isBlocked }}
      activeOpacity={0.8}
      disabled={isBlocked}
      onPress={onPress}
      style={[
        styles.base,
        large ? styles.large : compact ? styles.compact : styles.regular,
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
            large && styles.largeText,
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
    borderWidth: 1,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
  },
  large: {
    minHeight: 56,
    paddingVertical: 14,
    paddingHorizontal: spacing.lg,
  },
  regular: {
    paddingVertical: 12,
    paddingHorizontal: spacing.md,
  },
  compact: {
    paddingVertical: 10,
    paddingHorizontal: 12,
  },
  disabled: {
    opacity: 0.45,
  },
  text: {
    fontSize: font.body,
    fontWeight: '600',
  },
  largeText: {
    fontSize: 16,
    fontWeight: '700',
  },
  compactText: {
    fontSize: 14,
  },
});
