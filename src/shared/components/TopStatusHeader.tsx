import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { colors, font, radius, spacing } from '../../core/theme/theme';

type Props = {
  pendingCount?: number;
  queuePendingCount?: number;
  isOnline?: boolean | null;
  recordingSeconds?: number | null;
};

function formatClock(d: Date): string {
  const h = d.getHours().toString().padStart(2, '0');
  const m = d.getMinutes().toString().padStart(2, '0');
  return `${h}:${m}`;
}

export default function TopStatusHeader({
  queuePendingCount = 0,
  isOnline = null,
  recordingSeconds,
}: Props) {
  const [clock, setClock] = useState(() => formatClock(new Date()));

  useEffect(() => {
    const id = setInterval(() => setClock(formatClock(new Date())), 10000);
    return () => clearInterval(id);
  }, []);

  const isRecording = recordingSeconds !== null && recordingSeconds !== undefined;
  const formattedTimer = isRecording
    ? `${Math.floor(recordingSeconds / 60).toString().padStart(2, '0')}:${(
        recordingSeconds % 60
      )
        .toString()
        .padStart(2, '0')}`
    : null;

  let statusLabel = 'Offline';
  let statusBg: string = colors.dangerBg;
  let statusFg: string = colors.danger;
  if (queuePendingCount > 0) {
    statusLabel = `${queuePendingCount} Pending`;
    statusBg = colors.warningBg;
    statusFg = colors.warning;
  } else if (isOnline === true) {
    statusLabel = 'Synced';
    statusBg = colors.successBg;
    statusFg = colors.success;
  }

  return (
    <View style={styles.bar}>
      <View style={styles.left}>
        <Text style={styles.time}>{clock}</Text>
        {formattedTimer ? (
          <View style={styles.recPill}>
            <View style={styles.recDot} />
            <Text style={styles.recText}>REC {formattedTimer}</Text>
          </View>
        ) : null}
      </View>

      <View
        style={[styles.pill, { backgroundColor: statusBg }]}
        accessibilityLabel={`Sync status: ${statusLabel}`}
        testID="network-status-badge">
        <View style={[styles.dot, { backgroundColor: statusFg }]} />
        <Text style={[styles.pillText, { color: statusFg }]} numberOfLines={1}>
          {statusLabel}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    minHeight: 54,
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
  },
  time: {
    fontSize: font.title,
    fontWeight: '900',
    color: colors.text,
    fontVariant: ['tabular-nums'],
  },
  recPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: spacing.sm,
    paddingVertical: 4,
    borderRadius: radius.round,
    backgroundColor: colors.dangerBg,
  },
  recDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.danger,
  },
  recText: {
    fontSize: font.small,
    fontWeight: '900',
    color: colors.danger,
    fontVariant: ['tabular-nums'],
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: spacing.md,
    paddingVertical: 6,
    borderRadius: radius.round,
    borderWidth: 1,
    borderColor: colors.border,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  pillText: {
    fontSize: font.small,
    fontWeight: '800',
  },
});
