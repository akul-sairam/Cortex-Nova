import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { colors, spacing, font, radius } from '../theme';

type Props = {
  pendingCount: number;
  recordingSeconds?: number | null;
};

function formatClock(d: Date): string {
  const h = d.getHours().toString().padStart(2, '0');
  const m = d.getMinutes().toString().padStart(2, '0');
  const s = d.getSeconds().toString().padStart(2, '0');
  return `${h}:${m}:${s}`;
}

export default function TopStatusHeader({
  pendingCount,
  recordingSeconds,
}: Props) {
  const [clock, setClock] = useState(() => formatClock(new Date()));

  useEffect(() => {
    const id = setInterval(() => setClock(formatClock(new Date())), 1000);
    return () => clearInterval(id);
  }, []);

  const hasDrafts = pendingCount > 0;
  const statusLabel = hasDrafts
    ? `${pendingCount} DRAFT${pendingCount === 1 ? '' : 'S'}`
    : 'ON-DEVICE';
  const badgeBg = hasDrafts ? colors.warningBg : colors.successBg;
  const badgeFg = hasDrafts ? colors.warning : colors.success;

  return (
    <View style={styles.bar}>
      <View style={styles.left}>
        <Text style={styles.brand}>CORTEX NOVA</Text>
        <Text style={styles.time}>{clock}</Text>
        {recordingSeconds !== null && recordingSeconds !== undefined ? (
          <Text style={styles.recElapsed}>
            REC {Math.floor(recordingSeconds / 60).toString().padStart(2, '0')}:
            {(recordingSeconds % 60).toString().padStart(2, '0')}
          </Text>
        ) : null}
      </View>

      <View style={styles.right}>
        <View style={[styles.pill, { backgroundColor: badgeBg }]}>
          <View style={[styles.dot, { backgroundColor: badgeFg }]} />
          <Text style={[styles.pillText, { color: badgeFg }]}>{statusLabel}</Text>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    minHeight: 58,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.surface,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
    borderBottomWidth: 1.5,
    borderBottomColor: colors.border,
  },
  left: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    flexShrink: 1,
  },
  right: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  brand: {
    fontSize: 11,
    fontWeight: '900',
    color: colors.primary,
    letterSpacing: 0.9,
  },
  time: {
    fontSize: font.body,
    fontWeight: '800',
    color: colors.text,
    fontVariant: ['tabular-nums'],
  },
  recElapsed: {
    fontSize: font.small,
    fontWeight: '800',
    color: colors.danger,
    fontVariant: ['tabular-nums'],
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: radius.round,
    minHeight: 36,
    borderWidth: 1,
    borderColor: colors.border,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  pillText: { fontSize: 12, fontWeight: '800' },
});
