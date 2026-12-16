import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { colors, spacing, font, radius } from '../theme';
import type { HealthStatus } from '../types';

type Props = {
  health: HealthStatus | null;
  checking: boolean;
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
  health,
  checking,
  pendingCount,
  recordingSeconds,
}: Props) {
  const [clock, setClock] = useState(() => formatClock(new Date()));

  useEffect(() => {
    const id = setInterval(() => setClock(formatClock(new Date())), 1000);
    return () => clearInterval(id);
  }, []);

  let syncLabel = 'OFFLINE';
  let badgeBg = colors.dangerBg;
  let badgeFg = colors.danger;

  if (checking && health === null) {
    syncLabel = 'CHECKING...';
    badgeBg = colors.warningBg;
    badgeFg = colors.warning;
  } else if (health && health.stt_ready && health.nlp_ready) {
    if (pendingCount > 0) {
      syncLabel = `${pendingCount} PENDING`;
      badgeBg = colors.warningBg;
      badgeFg = colors.warning;
    } else {
      syncLabel = 'SYNCED';
      badgeBg = colors.successBg;
      badgeFg = colors.success;
    }
  } else if (health) {
    syncLabel = 'MODEL MISSING';
    badgeBg = colors.warningBg;
    badgeFg = colors.warning;
  }

  return (
    <View style={styles.bar}>
      <View style={styles.left}>
        <Text style={styles.caption}>TIME</Text>
        <Text style={styles.time}>{clock}</Text>
        {recordingSeconds !== null && recordingSeconds !== undefined ? (
          <Text style={styles.recElapsed}>
            REC {Math.floor(recordingSeconds / 60).toString().padStart(2, '0')}:
            {(recordingSeconds % 60).toString().padStart(2, '0')}
          </Text>
        ) : null}
      </View>

      <View style={styles.right}>
        <Text style={styles.caption}>SYNC STATUS</Text>
        <View style={[styles.pill, { backgroundColor: badgeBg }]}>
          <View style={[styles.dot, { backgroundColor: badgeFg }]} />
          <Text style={[styles.pillText, { color: badgeFg }]}>{syncLabel}</Text>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.surface,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderBottomWidth: 2,
    borderBottomColor: colors.text,
  },
  left: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  right: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  caption: {
    fontSize: 11,
    fontWeight: '700',
    color: colors.textMuted,
    letterSpacing: 0.5,
  },
  time: {
    fontSize: font.body,
    fontWeight: '700',
    color: colors.text,
    fontVariant: ['tabular-nums'],
  },
  recElapsed: {
    fontSize: 12,
    fontWeight: '700',
    color: colors.danger,
    fontVariant: ['tabular-nums'],
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: spacing.sm,
    paddingVertical: 4,
    borderRadius: radius.round,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  pillText: {
    fontSize: 12,
    fontWeight: '700',
  },
});
