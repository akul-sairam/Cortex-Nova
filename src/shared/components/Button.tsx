import React from 'react';
import {
  ActivityIndicator,
  TouchableOpacity,
  Text,
  StyleSheet,
} from 'react-native';
import { colors, radius, spacing, font } from '../../core/theme/theme';

type Props = {
  title: string;
  onPress: () => void;
  variant?: 'primary' | 'danger' | 'emergency' | 'secondary' | 'outline';
  disabled?: boolean;
  loading?: boolean;
  compact?: boolean;
  accessibilityLabel?: string;
  testID?: string;
};

export default function Button({
  title,
  onPress,
  variant = 'primary',
  disabled,
  loading = false,
  compact = false,
  accessibilityLabel,
  testID,
}: Props) {
  const isDisabled = disabled || loading;
  const textStyle =
    variant === 'outline' || variant === 'secondary'
      ? styles.secondaryText
      : styles.text;
  const labelStyle = compact ? styles.compactText : null;
  return (
    <TouchableOpacity
      style={[styles.base, compact && styles.compact, styles[variant], isDisabled && styles.disabled]}
      onPress={onPress}
      disabled={isDisabled}
      activeOpacity={0.78}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel || title}
      testID={testID}>
      {loading ? (
        <ActivityIndicator color={variant === 'outline' || variant === 'secondary' ? colors.primary : '#FFFFFF'} />
      ) : (
        <Text style={[textStyle, labelStyle]}>{title}</Text>
      )}
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  base: {
    minHeight: 56,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.lg,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
  },
  compact: { paddingHorizontal: spacing.sm },
  compactText: { fontSize: font.small, lineHeight: 18 },
  primary: { backgroundColor: colors.primary, borderColor: colors.primary },
  danger: { backgroundColor: colors.danger, borderColor: colors.danger },
  emergency: { backgroundColor: '#991B1B', borderColor: '#DC2626', borderWidth: 2 },
  secondary: { backgroundColor: colors.surfaceRaised, borderColor: colors.border },
  outline: { backgroundColor: 'transparent', borderColor: colors.border },
  disabled: { opacity: 0.55 },
  text: {
    color: '#FFFFFF',
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '800',
    textAlign: 'center',
    letterSpacing: 0.3,
  },
  secondaryText: { color: colors.text },
});