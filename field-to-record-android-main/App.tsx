import React, { useCallback, useEffect, useState } from 'react';
import { View, StyleSheet } from 'react-native';
import { NavigationContainer } from '@react-navigation/native';
import {
  createNativeStackNavigator,
  type NativeStackScreenProps,
} from '@react-navigation/native-stack';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import type { BottomTabKey, HealthStatus, RootStackParamList } from './src/types';
import { checkBackend } from './src/api';
import { loadHistory } from './src/storage';
import TopStatusHeader from './src/components/TopStatusHeader';
import BottomNavBar from './src/components/BottomNavBar';
import RecordScreen from './src/screens/RecordScreen';
import HistoryScreen from './src/screens/HistoryScreen';
import ProfileScreen from './src/screens/ProfileScreen';
import TranscriptScreen from './src/screens/TranscriptScreen';
import NoteScreen from './src/screens/NoteScreen';
import PdfScreen from './src/screens/PdfScreen';
import { colors } from './src/theme';

const Stack = createNativeStackNavigator<RootStackParamList>();

type MainTabsProps = NativeStackScreenProps<RootStackParamList, 'MainTabs'>;

function MainTabsScreen({ navigation, route }: MainTabsProps) {
  const [activeTab, setActiveTab] = useState<BottomTabKey>(
    route.params?.initialTab ?? 'Record',
  );
  const [health, setHealth] = useState<HealthStatus | null>(null);
  const [checking, setChecking] = useState(true);
  const [pendingCount, setPendingCount] = useState(0);
  const [recordingSeconds, setRecordingSeconds] = useState<number | null>(null);
  const [historyRefreshKey, setHistoryRefreshKey] = useState(0);

  const refreshStatus = useCallback(async () => {
    setChecking(true);
    try {
      const [h, localList] = await Promise.all([checkBackend(), loadHistory()]);
      setHealth(h);
      setPendingCount(localList.filter(item => item.status === 'pending').length);
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    refreshStatus();
    const unsub = navigation.addListener('focus', () => {
      refreshStatus();
      setHistoryRefreshKey(k => k + 1);
    });
    const interval = setInterval(refreshStatus, 15000);
    return () => {
      unsub();
      clearInterval(interval);
    };
  }, [navigation, refreshStatus]);

  return (
    <SafeAreaView style={styles.shell} edges={['top', 'bottom']}>
      <TopStatusHeader
        health={health}
        checking={checking}
        pendingCount={pendingCount}
        recordingSeconds={recordingSeconds}
      />

      <View style={styles.body}>
        {activeTab === 'Record' ? (
          <RecordScreen
            onAudioRecorded={audioPath => navigation.navigate('Transcript', { audioPath })}
            onSubmitText={transcript => navigation.navigate('Note', { transcript })}
            onRecordingTimerChange={setRecordingSeconds}
            onPendingUpdated={refreshStatus}
          />
        ) : null}

        {activeTab === 'ViewRecords' ? (
          <HistoryScreen
            refreshTrigger={historyRefreshKey}
            onOpenNote={(transcript, savedNote) =>
              navigation.navigate('Note', { transcript, savedNote })
            }
            onOpenPdf={(note, transcript) =>
              navigation.navigate('Pdf', { note, transcript })
            }
            onRecordsChanged={refreshStatus}
          />
        ) : null}

        {activeTab === 'Profile' ? (
          <ProfileScreen
            health={health}
            pendingCount={pendingCount}
            onStatusRefresh={async () => {
              await refreshStatus();
              setHistoryRefreshKey(k => k + 1);
            }}
          />
        ) : null}
      </View>

      <BottomNavBar activeTab={activeTab} onSelect={setActiveTab} />
    </SafeAreaView>
  );
}

export default function App() {
  return (
    <SafeAreaProvider style={styles.shell}>
      <NavigationContainer>
        <Stack.Navigator
          initialRouteName="MainTabs"
          screenOptions={{
            headerStyle: { backgroundColor: colors.surface },
            headerTitleStyle: { color: colors.text, fontWeight: '700' },
            headerTintColor: colors.primary,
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
  );
}

const styles = StyleSheet.create({
  shell: { flex: 1, backgroundColor: colors.surface },
  body: { flex: 1, backgroundColor: colors.background },
});
