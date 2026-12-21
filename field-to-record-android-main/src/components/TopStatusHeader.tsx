import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AppState,
  Modal,
  PermissionsAndroid,
  Platform,
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { PdfExport, type NetworkStatusEvent } from '../native/PdfExport';
import Button from './Button';
import StatusBadge from './StatusBadge';
import { colors, spacing, font, radius } from '../theme';

const LAST_ONLINE_KEY = 'last-online-at-v1';
// Testing threshold: 1 minute. Increase later (e.g., 30 * 60_000 for 30 min).
const OFFLINE_ALERT_THRESHOLD_MS = 60_000;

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

function formatLastOnline(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) {
    return 'Never';
  }
  const d = new Date(ms);
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();
  if (sameDay) {
    return formatClock(d);
  }
  const mon = d.toLocaleString(undefined, { month: 'short' });
  const h = d.getHours().toString().padStart(2, '0');
  const m = d.getMinutes().toString().padStart(2, '0');
  return `${mon} ${d.getDate()}, ${h}:${m}`;
}

export default function TopStatusHeader({
  recordingSeconds,
}: Props) {
  const [clock, setClock] = useState(() => formatClock(new Date()));
  const [networkStatus, setNetworkStatus] = useState<NetworkStatusEvent | null>(null);
  const [lastOnlineAt, setLastOnlineAt] = useState<number | null>(null);
  const [viewerVisible, setViewerVisible] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const offlineSinceRef = useRef<number | null>(null);
  const offlineAlertSentRef = useRef(false);

  const maybeNotifyOffline = useCallback((connected: boolean, nowMs: number) => {
    if (connected) {
      offlineSinceRef.current = null;
      if (offlineAlertSentRef.current) {
        offlineAlertSentRef.current = false;
        PdfExport.cancelOfflineNotification().catch(() => {});
      }
      return;
    }
    if (offlineSinceRef.current === null) {
      offlineSinceRef.current = nowMs;
      return;
    }
    if (
      !offlineAlertSentRef.current &&
      nowMs - offlineSinceRef.current >= OFFLINE_ALERT_THRESHOLD_MS
    ) {
      offlineAlertSentRef.current = true;
      PdfExport.showOfflineNotification(
        'No internet connection',
        'You have not been connected to the internet for a long period.',
      ).catch(() => {});
    }
  }, []);

  const applyNetworkStatus = useCallback(
    (status: NetworkStatusEvent) => {
      setNetworkStatus(status);
      const ts = status.checkedAtMs ?? Date.now();
      if (status.connected) {
        setLastOnlineAt(ts);
        AsyncStorage.setItem(LAST_ONLINE_KEY, String(ts)).catch(() => {});
      }
      maybeNotifyOffline(status.connected, ts);
    },
    [maybeNotifyOffline],
  );

  const refreshNetwork = useCallback(async () => {
    setRefreshing(true);
    try {
      const status = await PdfExport.getNetworkStatus();
      if (status) {
        applyNetworkStatus(status);
      }
    } catch {
      // Non-fatal: keep last known status.
    } finally {
      setRefreshing(false);
    }
  }, [applyNetworkStatus]);

  useEffect(() => {
    const id = setInterval(() => setClock(formatClock(new Date())), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (Platform.OS !== 'android' || Number(Platform.Version) < 33) {
      return;
    }
    const perm = PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS;
    if (!perm) {
      return;
    }
    PermissionsAndroid.check(perm)
      .then(granted => {
        if (!granted) {
          return PermissionsAndroid.request(perm);
        }
        return undefined;
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    let active = true;
    AsyncStorage.getItem(LAST_ONLINE_KEY)
      .then(raw => {
        if (!active || !raw) {
          return;
        }
        const parsed = Number(raw);
        if (Number.isFinite(parsed) && parsed > 0) {
          setLastOnlineAt(prev => prev ?? parsed);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    let active = true;
    const sub = PdfExport.addNetworkStatusListener(status => {
      if (active) {
        applyNetworkStatus(status);
      }
    });
    const checkNow = () => {
      PdfExport.getNetworkStatus()
        .then(status => {
          if (active && status) {
            applyNetworkStatus(status);
          }
        })
        .catch(() => {});
    };
    const pollId = setInterval(() => {
      if (AppState.currentState === 'active') {
        checkNow();
      }
    }, 3000);
    const appSub = AppState.addEventListener('change', nextState => {
      if (nextState === 'active') {
        checkNow();
      }
    });
    return () => {
      active = false;
      clearInterval(pollId);
      sub?.remove();
      appSub.remove();
    };
  }, [applyNetworkStatus]);

  const isOnline = networkStatus?.connected ?? null;
  const knownOnline = isOnline === true;
  const netBg =
    isOnline === null
      ? colors.surfaceRaised
      : knownOnline
      ? colors.successBg
      : colors.dangerBg;
  const netFg =
    isOnline === null
      ? colors.textMuted
      : knownOnline
      ? colors.success
      : colors.danger;
  const netLabel =
    isOnline === null ? 'OFFLINE' : knownOnline ? 'ONLINE' : 'OFFLINE';
  const lastOnlineText = formatLastOnline(lastOnlineAt);
  const validationText = networkStatus?.validated
    ? 'Validated internet'
    : networkStatus?.hasInternetCapability
    ? 'Connected (no internet)'
    : 'Unavailable';
  const checkedAtText = networkStatus?.checkedAtMs
    ? formatClock(new Date(networkStatus.checkedAtMs))
    : clock;
  const permissionText = networkStatus?.internetPermissionDeclared
    ? 'Debug only (Metro)'
    : 'None (Release zero-net)';

  return (
    <View style={styles.bar}>
      <View style={styles.left}>
        <Text style={styles.brand} numberOfLines={1}>CORTEX NOVA</Text>
        <View style={styles.metaRow}>
          <Text style={styles.time}>{clock}</Text>
          {recordingSeconds !== null && recordingSeconds !== undefined ? (
            <Text style={styles.recElapsed}>
              REC {Math.floor(recordingSeconds / 60).toString().padStart(2, '0')}:
              {(recordingSeconds % 60).toString().padStart(2, '0')}
            </Text>
          ) : null}
        </View>
      </View>

      <TouchableOpacity
        style={styles.right}
        onPress={() => setViewerVisible(true)}
        activeOpacity={0.78}
        accessibilityRole="button"
        accessibilityLabel={`Internet status: ${netLabel}. Last online: ${lastOnlineText}. Tap to view details.`}
        testID="network-status-badge">
        <View style={[styles.pill, { backgroundColor: netBg }]}>
          <View style={[styles.dot, { backgroundColor: netFg }]} />
          <Text style={[styles.pillText, { color: netFg }]} numberOfLines={1}>
            {netLabel}
          </Text>
        </View>
        {!knownOnline ? (
          <Text style={styles.lastOnlineText} numberOfLines={1}>
            Last: {lastOnlineText}
          </Text>
        ) : null}
      </TouchableOpacity>

      <Modal
        visible={viewerVisible}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => setViewerVisible(false)}>
        <View style={styles.modalBackdrop}>
          <View style={styles.modalBox}>
            <StatusBadge
              label={knownOnline ? 'ONLINE · VALIDATED' : 'OFFLINE · NO INTERNET'}
              tone={knownOnline ? 'success' : 'danger'}
            />
            <Text style={styles.modalTitle}>Internet Status</Text>

            <View style={styles.detailCard}>
              <View style={styles.detailRow}>
                <Text style={styles.detailLabel}>Status</Text>
                <Text style={[styles.detailValue, { color: netFg }]}>{netLabel}</Text>
              </View>
              <View style={styles.detailRow}>
                <Text style={styles.detailLabel}>Last Online</Text>
                <Text style={[styles.detailValue, styles.mono]}>{lastOnlineText}</Text>
              </View>
              <View style={styles.detailRow}>
                <Text style={styles.detailLabel}>Active Network</Text>
                <Text style={styles.detailValue}>{networkStatus?.transport || 'None'}</Text>
              </View>
              <View style={styles.detailRow}>
                <Text style={styles.detailLabel}>Connectivity</Text>
                <Text style={styles.detailValue}>{validationText}</Text>
              </View>
              <View style={styles.detailRow}>
                <Text style={styles.detailLabel}>Airplane Mode</Text>
                <Text style={styles.detailValue}>
                  {networkStatus?.airplaneMode ? 'On' : 'Off'}
                </Text>
              </View>
              <View style={styles.detailRow}>
                <Text style={styles.detailLabel}>INTERNET Perm</Text>
                <Text style={styles.detailValue}>{permissionText}</Text>
              </View>
              <View style={[styles.detailRow, styles.detailRowLast]}>
                <Text style={styles.detailLabel}>Last Checked</Text>
                <Text style={[styles.detailValue, styles.mono]}>{checkedAtText}</Text>
              </View>
            </View>

            <Text style={styles.modalHint}>
              Cortex Nova runs 100% offline. This viewer reads Android&apos;s local network state only — zero app traffic or patient data is ever transmitted.
            </Text>

            <View style={styles.modalActions}>
              <View style={styles.modalBtn}>
                <Button
                  title="REFRESH"
                  variant="secondary"
                  compact
                  loading={refreshing}
                  onPress={refreshNetwork}
                />
              </View>
              <View style={styles.modalBtn}>
                <Button
                  title="CLOSE"
                  compact
                  onPress={() => setViewerVisible(false)}
                />
              </View>
            </View>
          </View>
        </View>
      </Modal>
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
    flexDirection: 'column',
    justifyContent: 'center',
    gap: 2,
    flexShrink: 1,
    paddingRight: spacing.sm,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  right: {
    flexDirection: 'column',
    alignItems: 'flex-end',
    justifyContent: 'center',
    gap: 2,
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
    paddingVertical: 4,
    borderRadius: radius.round,
    borderWidth: 1,
    borderColor: colors.border,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  pillText: { fontSize: 11, fontWeight: '900', letterSpacing: 0.5 },
  lastOnlineText: {
    fontSize: 10,
    fontWeight: '700',
    color: colors.textMuted,
    fontVariant: ['tabular-nums'],
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.72)',
    justifyContent: 'center',
    padding: spacing.md,
  },
  modalBox: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: 1.5,
    borderColor: colors.border,
    padding: spacing.md,
    gap: spacing.sm,
  },
  modalTitle: {
    fontSize: font.title,
    fontWeight: '900',
    color: colors.text,
  },
  detailCard: {
    backgroundColor: colors.background,
    borderRadius: radius.sm,
    borderWidth: 1.5,
    borderColor: colors.border,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.xs,
  },
  detailRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    gap: spacing.sm,
  },
  detailRowLast: {
    borderBottomWidth: 0,
  },
  detailLabel: {
    fontSize: font.small,
    fontWeight: '700',
    color: colors.textMuted,
  },
  detailValue: {
    fontSize: font.small,
    fontWeight: '800',
    color: colors.text,
    textAlign: 'right',
    flexShrink: 1,
  },
  mono: {
    fontVariant: ['tabular-nums'],
  },
  modalHint: {
    fontSize: font.small,
    color: colors.textMuted,
    lineHeight: 19,
  },
  modalActions: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
  modalBtn: {
    flex: 1,
  },
});
