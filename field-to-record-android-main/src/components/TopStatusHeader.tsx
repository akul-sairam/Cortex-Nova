import React, { useEffect, useState } from 'react';
import { Platform, View, Text, StyleSheet } from 'react-native';
import { colors, spacing, font, radius } from '../theme';
import type { HealthStatus } from '../types';

type Props = {
  health: HealthStatus | null;
  standaloneMode?: boolean;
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
  standaloneMode = true,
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

  if (standaloneMode) {
    if (pendingCount > 0) {
      syncLabel = `STANDALONE · ${pendingCount} DRAFT`;
      badgeBg = colors.warningBg;
      badgeFg = colors.warning;
    } else {
      syncLabel = 'STANDALONE · ON-DEVICE';
      badgeBg = colors.successBg;
      badgeFg = colors.success;
    }
  } else if (checking && health === null) {
    syncLabel = 'CHECKING...';
    badgeBg = colors.warningBg;
    badgeFg = colors.warning;
  } else if (health && health.nlp_ready && (health.stt_ready || Platform.OS === 'android')) {
    if (pendingCount > 0) {
      syncLabel = `${pendingCount} PENDING`;
      badgeBg = colors.warningBg;
      badgeFg = colors.warning;
    } else {
      syncLabel = health.stt_ready ? 'ONLINE' : 'ONLINE · LOCAL STT';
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
          <Text style={[styles.pillText, { color: badgeFg }]}>{syncLabel}</Text>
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
  },
  right: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  time: {
    fontSize: font.title,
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
    minHeight: 38,
    borderWidth: 1,
    borderColor: colors.border,
  },
  dot: {
    width: 9,
    height: 9,
    borderRadius: 5,
  },
  pillText: { fontSize: font.small, fontWeight: '800' },
});
