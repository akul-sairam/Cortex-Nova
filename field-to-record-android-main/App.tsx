import React, { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, StatusBar, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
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
import type { BottomTabKey, HealthStatus, RootStackParamList } from './src/types';
import { checkBackend } from './src/api';
import { countPendingDrafts, loadStandaloneMode } from './src/storage';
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
            <Text style={styles.crashButtonText}>RELOAD APP</Text>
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
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [standaloneMode, setStandaloneMode] = useState(true);
  const [checking, setChecking] = useState(true);
  const [pendingCount, setPendingCount] = useState(0);
  const [recordingSeconds, setRecordingSeconds] = useState<number | null>(null);
  const [historyRefreshKey, setHistoryRefreshKey] = useState(0);

  const refreshStatus = useCallback(async () => {
    setChecking(true);
    try {
      const [standalone, pending] = await Promise.all([
        loadStandaloneMode(),
        countPendingDrafts(),
      ]);
      setStandaloneMode(standalone);
      setPendingCount(pending);
      if (standalone) {
        setHealth(null);
      } else {
        setHealth(await checkBackend());
      }
    } finally {
      setChecking(false);
    }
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
      }
    });
    const interval = setInterval(() => {
      if (appStateRef.current === 'active') {
        refreshStatus();
      }
    }, 15000);
    return () => {
      unsub();
      appSub.remove();
      clearInterval(interval);
    };
  }, [navigation, refreshStatus]);

  return (
    <SafeAreaView style={styles.shell} edges={['top', 'bottom']}>
      <TopStatusHeader
        health={health}
        standaloneMode={standaloneMode}
        checking={checking}
        pendingCount={pendingCount}
        recordingSeconds={recordingSeconds}
      />

      {/* Keep tabs mounted so switching tabs never stops recording or discards edits/search. */}
      <View style={styles.body}>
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
            initialHealth={health}
            onStatusRefresh={async () => {
              await refreshStatus();
              setHistoryRefreshKey(k => k + 1);
            }}
          />
        </View>
      </View>

      <BottomNavBar
        activeTab={activeTab}
        onSelect={setActiveTab}
        pendingCount={pendingCount}
      />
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
              options={{ title: 'Transcript' }}
            />
            <Stack.Screen
              name="Note"
              component={NoteScreen}
              options={{ title: 'Structured Note' }}
            />
            <Stack.Screen
              name="Pdf"
              component={PdfScreen}
              options={{ title: 'PDF Export' }}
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
