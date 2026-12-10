import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { colors, font, radius, spacing } from '../theme';

interface Props {
  levelPercent: number;
  recording: boolean;
}

export default function AudioLevelBar({ levelPercent, recording }: Props) {
  const clamped = recording ? Math.max(0, Math.min(100, Math.round(levelPercent))) : 0;
  const fillColor = clamped >= 88 ? colors.danger : colors.primary;

  return (
    <View style={styles.container}>
      <View style={styles.headerRow}>
        <Text style={styles.label}>Input level</Text>
        <Text style={styles.readout}>{recording ? `${clamped}%` : 'Idle'}</Text>
      </View>
      <View style={styles.track}>
        <View
          style={[
            styles.fill,
            {
              width: `${clamped}%`,
              backgroundColor: fillColor,
            },
          ]}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: spacing.sm,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  label: {
    fontSize: font.small,
    color: colors.textSecondary,
  },
  readout: {
    fontSize: font.small,
    color: colors.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  track: {
    height: 8,
    backgroundColor: colors.surfaceInset,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  fill: {
    height: '100%',
  },
});
