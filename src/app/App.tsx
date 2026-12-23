import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  Keyboard,
  PermissionsAndroid,
  Platform,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { NavigationContainer } from '@react-navigation/native';
import {
  createNativeStackNavigator,
  type NativeStackScreenProps,
} from '@react-navigation/native-stack';
import {
  SafeAreaProvider,
  SafeAreaView,
  initialWindowMetrics,
} from 'react-native-safe-area-context';
import type { BottomTabKey, RootStackParamList } from '../core/types/types';
import {
  DEFAULT_SERVER_API_BASE_URL,
  loadServerApiBaseUrl,
  saveServerApiBaseUrl,
} from '../core/config/hospitalConfig';
import {
  clearParamedicAccess,
  createEmptyAccessState,
  loadParamedicAccess,
  subscribeParamedicAccess,
  verifyAccessWhenOnline,
  type ParamedicAccessState,
} from '../features/auth/services/paramedicAccess';
import {
  loadSyncOutboxSnapshot,
  markPendingReadyNow,
  resumePausedAuthEntries,
  runBackgroundSyncFlush,
  subscribeSyncOutbox,
  type SyncOutboxSnapshot,
} from '../features/sync/services/syncOutbox';
import { countPendingDrafts, loadHistoryLockEnabled } from '../core/storage/storage';
import { PdfExport } from '../core/native/PdfExport';
import {
  LAST_ONLINE_STORAGE_KEY,
  OFFLINE_REMINDER_CUTOFF_MS,
  OFFLINE_REMINDER_MESSAGE,
  shouldSendOfflineReminder,
} from '../features/sync/utils/offlineReminder';
import TopStatusHeader from '../shared/components/TopStatusHeader';
import BottomNavBar from '../shared/components/BottomNavBar';
import ParamedicAccessScreen from '../features/auth/screens/ParamedicAccessScreen';
import RecordScreen from '../features/recording/screens/RecordScreen';
import HistoryScreen from '../features/history/screens/HistoryScreen';
import ProfileScreen from '../features/profile/screens/ProfileScreen';
import TranscriptScreen from '../features/recording/screens/TranscriptScreen';
import NoteScreen from '../features/clinical-note/screens/NoteScreen';
import PdfScreen from '../features/export/screens/PdfScreen';
import { colors, font, radius, spacing } from '../core/theme/theme';

const Stack = createNativeStackNavigator<RootStackParamList>();

type ErrorBoundaryState = { hasError: boolean; message: string };

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { hasError: true, message: error?.message || 'Unexpected rendering error' };
  }

  render() {
    if (this.state.hasError) {
      return (
        <View style={styles.crashContainer}>
          <Text style={styles.crashTitle}>Something went wrong</Text>
          <Text style={styles.crashBody}>{this.state.message}</Text>
          <TouchableOpacity
            style={styles.crashButton}
            accessibilityRole="button"
            onPress={() => this.setState({ hasError: false, message: '' })}>
            <Text style={styles.crashButtonText}>Reload App</Text>
          </TouchableOpacity>
        </View>
      );
    }
    return this.props.children;
  }
}

type MainTabsProps = NativeStackScreenProps<RootStackParamList, 'MainTabs'> & {
  accessState: ParamedicAccessState;
  serverBaseUrl: string;
  onSaveServerBaseUrl: (url: string) => Promise<string>;
  onOpenAccessScreen: () => void;
  onSignOut: () => void;
};

const EMPTY_OUTBOX: SyncOutboxSnapshot = {
  entries: [],
  activePendingCount: 0,
  syncedCount: 0,
  conflictCount: 0,
  failedSchemaCount: 0,
  pausedAuthCount: 0,
  lastSyncedAt: null,
};

function MainTabsScreen({
  navigation,
  route,
  accessState,
  serverBaseUrl,
  onSaveServerBaseUrl,
  onOpenAccessScreen,
  onSignOut,
}: MainTabsProps) {
  const [activeTab, setActiveTab] = useState<BottomTabKey>(
    route.params?.initialTab ?? 'Record',
  );
  const [pendingCount, setPendingCount] = useState(0);
  const [outboxSnapshot, setOutboxSnapshot] = useState<SyncOutboxSnapshot>(EMPTY_OUTBOX);
  const [isOnline, setIsOnline] = useState<boolean | null>(null);
  const [syncingQueue, setSyncingQueue] = useState(false);
  const syncingQueueRef = useRef(false);
  const lastOnlineAtRef = useRef<number | null>(null);
  const offlineNotifiedRef = useRef(false);
  const notificationPermissionAskedRef = useRef(false);
  const pendingQueueCountRef = useRef(0);
  const prevOnlineRef = useRef<boolean | null>(null);
  const prevPendingCountRef = useRef(0);
  const [recordingSeconds, setRecordingSeconds] = useState<number | null>(null);
  const [historyRefreshKey, setHistoryRefreshKey] = useState(0);
  const [historyUnlocked, setHistoryUnlocked] = useState(false);
  const [keyboardVisible, setKeyboardVisible] = useState(false);
  const [keyboardOffset, setKeyboardOffset] = useState(0);
  const keyboardVisibleRef = useRef(false);
  const lastKeyboardHeightRef = useRef(0);
  const shellSizeRef = useRef({ width: 0, height: 0 });
  const restingHeightRef = useRef(0);

  const computeKeyboardOffset = useCallback((imeHeight: number, currentHeight: number) => {
    if (imeHeight <= 0) {
      return 0;
    }
    const shrunk =
      restingHeightRef.current > 0
        ? Math.max(0, restingHeightRef.current - currentHeight)
        : 0;
    return Math.max(0, imeHeight - shrunk);
  }, []);

  const handleShellLayout = useCallback(
    (e: LayoutChangeEvent) => {
      const { width, height } = e.nativeEvent.layout;
      const widthChanged =
        shellSizeRef.current.width > 0 &&
        Math.abs(width - shellSizeRef.current.width) > 1;
      shellSizeRef.current = { width, height };
      if (widthChanged || !keyboardVisibleRef.current) {
        restingHeightRef.current = height;
      } else {
        setKeyboardOffset(computeKeyboardOffset(lastKeyboardHeightRef.current, height));
      }
    },
    [computeKeyboardOffset],
  );

  useEffect(() => {
    const showEvent = Platform.OS === 'ios' ? 'keyboardWillShow' : 'keyboardDidShow';
    const hideEvent = Platform.OS === 'ios' ? 'keyboardWillHide' : 'keyboardDidHide';
    const showSub = Keyboard.addListener(showEvent, e => {
      const h = e.endCoordinates?.height ?? 0;
      keyboardVisibleRef.current = true;
      lastKeyboardHeightRef.current = h;
      setKeyboardVisible(true);
      setKeyboardOffset(computeKeyboardOffset(h, shellSizeRef.current.height));
    });
    const hideSub = Keyboard.addListener(hideEvent, () => {
      keyboardVisibleRef.current = false;
      lastKeyboardHeightRef.current = 0;
      setKeyboardVisible(false);
      setKeyboardOffset(0);
    });
    return () => {
      showSub.remove();
      hideSub.remove();
    };
  }, [computeKeyboardOffset]);

  const handleSelectTab = useCallback(
    async (tab: BottomTabKey) => {
      // Never block instant emergency access to Record.
      if (tab === 'Record' || historyUnlocked) {
        setActiveTab(tab);
        if (tab === 'Profile' && isOnline === true && accessState.status === 'APPROVED') {
          verifyAccessWhenOnline().catch(() => {});
        }
        return;
      }
      const lockOn = await loadHistoryLockEnabled();
      if (!lockOn) {
        setActiveTab(tab);
        if (tab === 'Profile' && isOnline === true && accessState.status === 'APPROVED') {
          verifyAccessWhenOnline().catch(() => {});
        }
        return;
      }
      const ok = await PdfExport.confirmDeviceCredential(
        'Unlock Patient Records',
        'Verify your PIN, pattern, or biometric to view saved patients.',
      ).catch(() => false);
      if (ok) {
        setHistoryUnlocked(true);
        setActiveTab(tab);
        if (tab === 'Profile' && isOnline === true && accessState.status === 'APPROVED') {
          verifyAccessWhenOnline().catch(() => {});
        }
      }
    },
    [accessState.status, historyUnlocked, isOnline],
  );

  const refreshStatus = useCallback(async () => {
    const [pendingDrafts, loadedOutbox] = await Promise.all([
      countPendingDrafts(),
      loadSyncOutboxSnapshot(),
    ]);
    setPendingCount(pendingDrafts);
    setOutboxSnapshot(loadedOutbox);
  }, []);

  const triggerQueueSync = useCallback(
    async (manual = false) => {
      if (syncingQueueRef.current || accessState.status !== 'APPROVED') {
        return;
      }
      if (manual) {
        await markPendingReadyNow();
      }
      const latest = await loadSyncOutboxSnapshot();
      if (latest.activePendingCount === 0) {
        setOutboxSnapshot(latest);
        return;
      }
      syncingQueueRef.current = true;
      setSyncingQueue(true);
      try {
        const result = await runBackgroundSyncFlush({ isOnline });
        setOutboxSnapshot(result.snapshot);
      } finally {
        syncingQueueRef.current = false;
        setSyncingQueue(false);
      }
    },
    [accessState.status, isOnline],
  );

  const handleSaveServerBaseUrl = useCallback(
    async (url: string) => {
      const saved = await onSaveServerBaseUrl(url);
      if (saved && isOnline === true && accessState.status === 'APPROVED') {
        triggerQueueSync(true).catch(() => {});
      }
    },
    [accessState.status, isOnline, onSaveServerBaseUrl, triggerQueueSync],
  );

  useEffect(() => {
    const unsubOutbox = subscribeSyncOutbox(setOutboxSnapshot);
    let active = true;
    const netSub = PdfExport.addNetworkStatusListener(status => {
      if (active) {
        setIsOnline(status.connected);
      }
    });
    const appSub = AppState.addEventListener('change', nextState => {
      if (nextState === 'active') {
        PdfExport.getNetworkStatus()
          .then(status => {
            if (active && status) {
              setIsOnline(status.connected);
              if (status.connected && accessState.status === 'APPROVED') {
                verifyAccessWhenOnline().catch(() => {});
                triggerQueueSync(false).catch(() => {});
              }
            }
          })
          .catch(() => {});
      }
    });
    return () => {
      active = false;
      unsubOutbox();
      netSub?.remove();
      appSub.remove();
    };
  }, [accessState.status, triggerQueueSync]);

  useEffect(() => {
    pendingQueueCountRef.current =
      outboxSnapshot.activePendingCount + outboxSnapshot.pausedAuthCount;
  }, [outboxSnapshot.activePendingCount, outboxSnapshot.pausedAuthCount]);

  // Load persisted last-online timestamp and request POST_NOTIFICATIONS on Android 13+.
  useEffect(() => {
    let active = true;
    AsyncStorage.getItem(LAST_ONLINE_STORAGE_KEY)
      .then(raw => {
        if (!active || !raw) {
          return;
        }
        const parsed = Number(raw);
        if (Number.isFinite(parsed) && parsed > 0) {
          lastOnlineAtRef.current = lastOnlineAtRef.current ?? parsed;
        }
      })
      .catch(() => {});

    if (
      Platform.OS === 'android' &&
      typeof Platform.Version === 'number' &&
      Platform.Version >= 33 &&
      !notificationPermissionAskedRef.current
    ) {
      notificationPermissionAskedRef.current = true;
      PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS)
        .then(granted => {
          if (!granted) {
            return PermissionsAndroid.request(
              PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS,
              {
                title: 'Offline Sync Reminders',
                message:
                  'Allow notifications so Cortex Nova can remind you to reconnect when offline so records reach the hospital.',
                buttonPositive: 'Allow',
                buttonNegative: 'Not now',
              },
            );
          }
          return PermissionsAndroid.RESULTS.GRANTED;
        })
        .catch(() => {});
    }
    return () => {
      active = false;
    };
  }, []);

  // Track lastConnectedTime and trigger a local reminder once offline duration > 3 hrs
  // AND the persistent local queue contains at least one unsent record.
  useEffect(() => {
    const evaluateOfflineReminder = () => {
      const unsentCount = pendingQueueCountRef.current;

      if (isOnline === true) {
        const ts = Date.now();
        lastOnlineAtRef.current = ts;
        AsyncStorage.setItem(LAST_ONLINE_STORAGE_KEY, String(ts)).catch(() => {});
        offlineNotifiedRef.current = false;
        PdfExport.cancelOfflineNotification().catch(() => {});
        prevOnlineRef.current = true;
        return;
      }

      if (isOnline === false) {
        // When losing internet access, save the time it was last connected.
        if (prevOnlineRef.current !== false && lastOnlineAtRef.current === null) {
          const ts = Date.now();
          lastOnlineAtRef.current = ts;
          AsyncStorage.setItem(LAST_ONLINE_STORAGE_KEY, String(ts)).catch(() => {});
        }
        prevOnlineRef.current = false;

        // Cancel any pending reminder if the queue becomes empty.
        if (unsentCount <= 0) {
          PdfExport.cancelOfflineNotification().catch(() => {});
          return;
        }

        const nowMs = Date.now();
        if (
          shouldSendOfflineReminder({
            isOnline,
            lastConnectedTime: lastOnlineAtRef.current,
            nowMs,
            unsentCount,
            cutoffMs: OFFLINE_REMINDER_CUTOFF_MS,
            alreadyNotified: offlineNotifiedRef.current,
          })
        ) {
          offlineNotifiedRef.current = true;
          PdfExport.showOfflineNotification(
            'Reconnect to internet',
            OFFLINE_REMINDER_MESSAGE,
          ).catch(() => {});
        }
      }
    };

    evaluateOfflineReminder();
    const reminderId = setInterval(() => {
      if (AppState.currentState === 'active') {
        evaluateOfflineReminder();
      }
    }, 5000);
    return () => clearInterval(reminderId);
  }, [isOnline, outboxSnapshot.activePendingCount, outboxSnapshot.pausedAuthCount]);

  // Continuously check internet status while foregrounded and move pending
  // records to Sent whenever online (keeps in Pending while offline).
  useEffect(() => {
    const checkOnline = () => {
      PdfExport.getNetworkStatus()
        .then(status => {
          if (status) {
            setIsOnline(status.connected);
          }
        })
        .catch(() => {});
    };
    const pollId = setInterval(() => {
      if (AppState.currentState === 'active') {
        checkOnline();
      }
    }, 3000);
    return () => {
      clearInterval(pollId);
    };
  }, []);

  useEffect(() => {
    if (
      isOnline !== true ||
      accessState.status !== 'APPROVED' ||
      syncingQueueRef.current
    ) {
      prevOnlineRef.current = isOnline;
      prevPendingCountRef.current = outboxSnapshot.activePendingCount;
      return;
    }
    if (prevOnlineRef.current !== true) {
      verifyAccessWhenOnline().catch(() => {});
    }
    prevOnlineRef.current = isOnline;
    prevPendingCountRef.current = outboxSnapshot.activePendingCount;
    if (outboxSnapshot.activePendingCount > 0) {
      triggerQueueSync(false).catch(() => {});
    }
  }, [
    accessState.status,
    isOnline,
    outboxSnapshot.activePendingCount,
    serverBaseUrl,
    triggerQueueSync,
  ]);

  // Schedule a single wake-up timer for the earliest exponential backoff retry timestamp.
  useEffect(() => {
    if (isOnline !== true || accessState.status !== 'APPROVED') {
      return;
    }
    const nowMs = Date.now();
    let earliestFutureMs: number | null = null;
    for (const entry of outboxSnapshot.entries) {
      if (entry.supersededByQueueId || entry.status !== 'PENDING') {
        continue;
      }
      const dueMs = Date.parse(entry.nextRetryAt);
      if (Number.isFinite(dueMs) && dueMs > nowMs) {
        if (earliestFutureMs === null || dueMs < earliestFutureMs) {
          earliestFutureMs = dueMs;
        }
      }
    }
    if (earliestFutureMs === null) {
      return;
    }
    const delayMs = Math.max(1_000, earliestFutureMs - nowMs);
    const timer = setTimeout(() => {
      if (AppState.currentState === 'active') {
        triggerQueueSync(false).catch(() => {});
      }
    }, delayMs);
    return () => clearTimeout(timer);
  }, [accessState.status, isOnline, outboxSnapshot.entries, triggerQueueSync]);

  const appStateRef = useRef(AppState.currentState);

  useEffect(() => {
    refreshStatus();
    const unsub = navigation.addListener('focus', () => {
      refreshStatus();
      setHistoryRefreshKey(k => k + 1);
    });
    const appSub = AppState.addEventListener('change', nextState => {
      const prev = appStateRef.current;
      appStateRef.current = nextState;
      if (prev !== 'active' && nextState === 'active') {
        refreshStatus();
      } else if (nextState === 'background') {
        setHistoryUnlocked(false);
      }
    });
    return () => {
      unsub();
      appSub.remove();
    };
  }, [navigation, refreshStatus]);

  return (
    <SafeAreaView
      style={styles.shell}
      edges={['top', 'bottom']}
      onLayout={handleShellLayout}>
      <TopStatusHeader
        pendingCount={pendingCount}
        queuePendingCount={outboxSnapshot.activePendingCount + outboxSnapshot.pausedAuthCount}
        isOnline={isOnline}
        recordingSeconds={recordingSeconds}
      />

      {accessState.status === 'REVOKED' || outboxSnapshot.pausedAuthCount > 0 ? (
        <View style={styles.authBanner} accessibilityRole="alert" testID="access-revoked-banner">
          <Text style={styles.authBannerText}>
            Access required — contact hospital admin. Your saved records are safe on this phone.
          </Text>
          <TouchableOpacity
            style={styles.authBannerButton}
            onPress={onOpenAccessScreen}
            accessibilityRole="button">
            <Text style={styles.authBannerButtonText}>Review</Text>
          </TouchableOpacity>
        </View>
      ) : null}

      {/* Keep tabs mounted so switching tabs never stops recording or discards edits/search. */}
      <View
        style={[
          styles.body,
          keyboardOffset > 0 ? { paddingBottom: keyboardOffset } : undefined,
        ]}>
        <View style={[styles.tabPane, activeTab !== 'Record' && styles.hiddenPane]}>
          <RecordScreen
            onAudioRecorded={audioPath =>
              navigation.navigate('Transcript', { audioPath })
            }
            onSubmitText={(transcript, draftId) =>
              navigation.navigate('Note', { transcript, draftId })
            }
            onRecordingTimerChange={setRecordingSeconds}
            onPendingUpdated={refreshStatus}
          />
        </View>

        <View style={[styles.tabPane, activeTab !== 'ViewRecords' && styles.hiddenPane]}>
          <HistoryScreen
            refreshTrigger={historyRefreshKey}
            onOpenNote={(transcript, savedNote, draftId, verificationValid) =>
              navigation.navigate('Note', {
                transcript,
                savedNote,
                draftId,
                verificationValid,
              })
            }
            onOpenPdf={(note, transcript, verificationValid) =>
              navigation.navigate('Pdf', { note, transcript, verificationValid })
            }
            onRecordsChanged={refreshStatus}
          />
        </View>

        <View style={[styles.tabPane, activeTab !== 'Profile' && styles.hiddenPane]}>
          <ProfileScreen
            accessState={accessState}
            outboxSnapshot={outboxSnapshot}
            pendingDraftCount={pendingCount}
            serverBaseUrl={serverBaseUrl}
            isOnline={isOnline}
            syncing={syncingQueue}
            onSyncNow={() => {
              triggerQueueSync(true).catch(() => {});
            }}
            onSaveServerBaseUrl={url => {
              handleSaveServerBaseUrl(url).catch(() => {});
            }}
            onOpenAccessScreen={onOpenAccessScreen}
            onSignOut={onSignOut}
            onStatusRefresh={async () => {
              await refreshStatus();
              setHistoryRefreshKey(k => k + 1);
            }}
          />
        </View>
      </View>

      {!keyboardVisible ? (
        <BottomNavBar
          activeTab={activeTab}
          onSelect={handleSelectTab}
          pendingCount={pendingCount}
          queuePendingCount={outboxSnapshot.activePendingCount + outboxSnapshot.pausedAuthCount}
        />
      ) : null}
    </SafeAreaView>
  );
}

export default function App() {
  const [accessReady, setAccessReady] = useState(false);
  const [accessState, setAccessState] = useState<ParamedicAccessState>(() =>
    createEmptyAccessState(),
  );
  const [serverBaseUrl, setServerBaseUrl] = useState(DEFAULT_SERVER_API_BASE_URL);
  const [showAccessOverlay, setShowAccessOverlay] = useState(false);

  useEffect(() => {
    const unsub = subscribeParamedicAccess(next => {
      setAccessState(next);
      if (next.status === 'APPROVED') {
        setShowAccessOverlay(false);
        resumePausedAuthEntries().catch(() => {});
      }
    });
    let active = true;
    Promise.all([loadParamedicAccess(), loadServerApiBaseUrl()])
      .then(([loadedAccess, loadedUrl]) => {
        if (!active) {
          return;
        }
        setAccessState(loadedAccess);
        setServerBaseUrl(loadedUrl);
      })
      .finally(() => {
        if (active) {
          setAccessReady(true);
        }
      });
    return () => {
      active = false;
      unsub();
    };
  }, []);

  const handleSaveServerBaseUrl = useCallback(async (rawUrl: string): Promise<string> => {
    const saved = await saveServerApiBaseUrl(rawUrl);
    setServerBaseUrl(saved);
    return saved;
  }, []);

  const handleAccessStateChange = useCallback((next: ParamedicAccessState) => {
    setAccessState(next);
    if (next.status === 'APPROVED') {
      setShowAccessOverlay(false);
      resumePausedAuthEntries().catch(() => {});
    }
  }, []);

  const handleSignOut = useCallback(async () => {
    const next = await clearParamedicAccess();
    setAccessState(next);
    setShowAccessOverlay(false);
  }, []);

  const canEnterApp =
    accessState.status === 'APPROVED' || accessState.status === 'REVOKED';
  const showAccessScreen = !canEnterApp || showAccessOverlay;

  return (
    <AppErrorBoundary>
      <SafeAreaProvider style={styles.shell} initialMetrics={initialWindowMetrics}>
        <StatusBar barStyle="light-content" />
        {!accessReady ? (
          <SafeAreaView style={styles.bootContainer} edges={['top', 'bottom']}>
            <ActivityIndicator size="large" color={colors.primary} />
            <Text style={styles.bootText}>Loading Cortex Nova…</Text>
          </SafeAreaView>
        ) : showAccessScreen ? (
          <SafeAreaView style={styles.authShell} edges={['top', 'bottom']}>
            <ParamedicAccessScreen
              accessState={accessState}
              serverBaseUrl={serverBaseUrl}
              canContinueOffline={accessState.status === 'REVOKED'}
              onSaveServerBaseUrl={handleSaveServerBaseUrl}
              onAccessStateChange={handleAccessStateChange}
              onContinueOffline={() => setShowAccessOverlay(false)}
            />
          </SafeAreaView>
        ) : (
          <NavigationContainer>
            <Stack.Navigator
              initialRouteName="MainTabs"
              screenOptions={{
                headerStyle: { backgroundColor: colors.surface },
                headerTitleStyle: { color: colors.text, fontWeight: '700' },
                headerTintColor: colors.text,
                headerShadowVisible: false,
                contentStyle: { backgroundColor: colors.background },
              }}>
              <Stack.Screen name="MainTabs" options={{ headerShown: false }}>
                {props => (
                  <MainTabsScreen
                    {...props}
                    accessState={accessState}
                    serverBaseUrl={serverBaseUrl}
                    onSaveServerBaseUrl={handleSaveServerBaseUrl}
                    onOpenAccessScreen={() => setShowAccessOverlay(true)}
                    onSignOut={() => {
                      handleSignOut().catch(() => {});
                    }}
                  />
                )}
              </Stack.Screen>
              <Stack.Screen
                name="Transcript"
                component={TranscriptScreen}
                options={{ title: 'Transcript' }}
              />
              <Stack.Screen
                name="Note"
                component={NoteScreen}
                options={{ title: 'Handover' }}
              />
              <Stack.Screen
                name="Pdf"
                component={PdfScreen}
                options={{ title: 'Export PDF' }}
              />
            </Stack.Navigator>
          </NavigationContainer>
        )}
      </SafeAreaProvider>
    </AppErrorBoundary>
  );
}

const styles = StyleSheet.create({
  shell: { flex: 1, backgroundColor: colors.surface },
  authShell: { flex: 1, backgroundColor: colors.background },
  bootContainer: {
    flex: 1,
    backgroundColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.md,
  },
  bootText: { color: colors.textMuted, fontSize: font.body, fontWeight: '700' },
  authBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
    backgroundColor: colors.warningBg,
    borderBottomWidth: 1.5,
    borderBottomColor: colors.warning,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  authBannerText: {
    flex: 1,
    color: colors.text,
    fontSize: font.small,
    fontWeight: '700',
    lineHeight: 18,
  },
  authBannerButton: {
    minHeight: 40,
    paddingHorizontal: spacing.md,
    borderRadius: radius.sm,
    backgroundColor: colors.warning,
    alignItems: 'center',
    justifyContent: 'center',
  },
  authBannerButtonText: {
    color: '#0D1117',
    fontSize: font.small,
    fontWeight: '900',
  },
  body: { flex: 1, backgroundColor: colors.background },
  tabPane: { flex: 1 },
  hiddenPane: { display: 'none' },
  crashContainer: {
    flex: 1,
    backgroundColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.lg,
    gap: spacing.md,
  },
  crashTitle: { fontSize: font.heading, fontWeight: '900', color: colors.text },
  crashBody: { fontSize: font.body, color: colors.textMuted, textAlign: 'center' },
  crashButton: {
    backgroundColor: colors.primary,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderRadius: radius.sm,
  },
  crashButtonText: { color: '#FFFFFF', fontWeight: '800', fontSize: font.body },
});
