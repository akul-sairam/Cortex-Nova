import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { colors, font, radius, spacing } from '../theme';

interface Props {
  levelPercent: number; // 0 to 100
  recording: boolean;
}

const SEGMENT_COUNT = 12;

export default function LedMeter({ levelPercent, recording }: Props) {
  const clamped = Math.max(0, Math.min(100, Math.round(levelPercent)));
  const activeCount = recording ? Math.round((clamped / 100) * SEGMENT_COUNT) : 0;

  return (
    <View style={styles.container}>
      <View style={styles.headerRow}>
        <Text style={styles.title}>MIC INPUT LEVEL (16 KHZ MONO)</Text>
        <View style={[styles.pill, recording ? styles.pillActive : styles.pillIdle]}>
          <Text style={[styles.pillText, recording ? styles.pillTextActive : styles.pillTextIdle]}>
            {recording ? `${clamped}% LIVE` : 'READY'}
          </Text>
        </View>
      </View>

      <View style={styles.segmentsRow}>
        {Array.from({ length: SEGMENT_COUNT }).map((_, idx) => {
          const lit = recording && idx < activeCount;
          let bg = colors.surfaceElevated;
          let border = colors.border;
          if (lit) {
            if (idx < 7) {
              bg = colors.green;
              border = colors.green;
            } else if (idx < 10) {
              bg = colors.yellow;
              border = colors.yellow;
            } else {
              bg = colors.red;
              border = colors.red;
            }
          }
          return (
            <View
              key={idx}
              style={[
                styles.segment,
                { backgroundColor: bg, borderColor: border },
              ]}
            />
          );
        })}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    backgroundColor: colors.surfaceInset,
    borderWidth: 2,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: spacing.md,
  },
  headerRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.sm,
  },
  title: {
    fontSize: font.micro,
    fontWeight: '800',
    color: colors.textMuted,
    letterSpacing: 0.7,
  },
  pill: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: radius.sm,
    borderWidth: 1.5,
  },
  pillActive: {
    backgroundColor: colors.redDim,
    borderColor: colors.red,
  },
  pillIdle: {
    backgroundColor: colors.surfaceElevated,
    borderColor: colors.borderStrong,
  },
  pillText: {
    fontSize: font.micro,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  pillTextActive: { color: colors.red },
  pillTextIdle: { color: colors.textMuted },
  segmentsRow: {
    flexDirection: 'row',
    gap: 5,
  },
  segment: {
    flex: 1,
    height: 14,
    borderRadius: 3,
    borderWidth: 1.5,
  },
});
