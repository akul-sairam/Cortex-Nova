import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AppState,
  Keyboard,
  Platform,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  type LayoutChangeEvent,
} from 'react-native';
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
import type { BottomTabKey, RootStackParamList } from './src/types';
import { countPendingDrafts, loadHistoryLockEnabled } from './src/storage';
import { PdfExport } from './src/native/PdfExport';
import TopStatusHeader from './src/components/TopStatusHeader';
import BottomNavBar from './src/components/BottomNavBar';
import RecordScreen from './src/screens/RecordScreen';
import HistoryScreen from './src/screens/HistoryScreen';
import ProfileScreen from './src/screens/ProfileScreen';
import TranscriptScreen from './src/screens/TranscriptScreen';
import NoteScreen from './src/screens/NoteScreen';
import PdfScreen from './src/screens/PdfScreen';
import { colors, font, radius, spacing } from './src/theme';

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
            <Text style={styles.crashButtonText}>RELOAD CORTEX NOVA</Text>
          </TouchableOpacity>
        </View>
      );
    }
    return this.props.children;
  }
}

type MainTabsProps = NativeStackScreenProps<RootStackParamList, 'MainTabs'>;

function MainTabsScreen({ navigation, route }: MainTabsProps) {
  const [activeTab, setActiveTab] = useState<BottomTabKey>(
    route.params?.initialTab ?? 'Record',
  );
  const [pendingCount, setPendingCount] = useState(0);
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
        return;
      }
      const lockOn = await loadHistoryLockEnabled();
      if (!lockOn) {
        setActiveTab(tab);
        return;
      }
      const ok = await PdfExport.confirmDeviceCredential(
        'Unlock Cortex Nova Records',
        'Verify your PIN, pattern, or biometric to view saved patient records and audit tools.',
      ).catch(() => false);
      if (ok) {
        setHistoryUnlocked(true);
        setActiveTab(tab);
      }
    },
    [historyUnlocked],
  );

  const refreshStatus = useCallback(async () => {
    setPendingCount(await countPendingDrafts());
  }, []);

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
        recordingSeconds={recordingSeconds}
      />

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
            onSubmitText={transcript => navigation.navigate('Note', { transcript })}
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
            pendingCount={pendingCount}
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
        />
      ) : null}
    </SafeAreaView>
  );
}

export default function App() {
  return (
    <AppErrorBoundary>
      <SafeAreaProvider style={styles.shell} initialMetrics={initialWindowMetrics}>
        <StatusBar barStyle="light-content" />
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
            <Stack.Screen
              name="MainTabs"
              component={MainTabsScreen}
              options={{ headerShown: false }}
            />
            <Stack.Screen
              name="Transcript"
              component={TranscriptScreen}
              options={{ title: 'Cortex Nova · Transcript' }}
            />
            <Stack.Screen
              name="Note"
              component={NoteScreen}
              options={{ title: 'Cortex Nova · Handover Note' }}
            />
            <Stack.Screen
              name="Pdf"
              component={PdfScreen}
              options={{ title: 'Cortex Nova · Export' }}
            />
          </Stack.Navigator>
        </NavigationContainer>
      </SafeAreaProvider>
    </AppErrorBoundary>
  );
}

const styles = StyleSheet.create({
  shell: { flex: 1, backgroundColor: colors.surface },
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
