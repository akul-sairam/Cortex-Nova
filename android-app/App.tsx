import React, { useCallback, useEffect, useState } from 'react';
import {
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { DarkTheme, NavigationContainer } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { fetchHealth } from './src/api';
import ServerSettingsModal from './src/components/ServerSettingsModal';
import CaptureScreen from './src/screens/CaptureScreen';
import HandoverScreen from './src/screens/HandoverScreen';
import HistoryScreen from './src/screens/HistoryScreen';
import LedgerScreen from './src/screens/LedgerScreen';
import PdfScreen from './src/screens/PdfScreen';
import {
  DEFAULT_CALL_SIGN,
  DEFAULT_SERVER_URL,
  loadLastEncounter,
  loadSettings,
  saveLastEncounter,
  saveSettings,
} from './src/storage';
import { colors, font, radius, spacing, touchTargetMin } from './src/theme';
import type {
  HealthTelemetry,
  MainTabKey,
  PatientHistorySummary,
  ProcessNoteResponse,
  RootStackParamList,
} from './src/types';

const Stack = createNativeStackNavigator<RootStackParamList>();

const TABS: Array<{ key: MainTabKey; label: string; shortTag: string }> = [
  { key: 'capture', label: 'Capture', shortTag: 'MIC' },
  { key: 'handover', label: 'Handover', shortTag: 'ePCR' },
  { key: 'patients', label: 'Patients', shortTag: 'HIST' },
  { key: 'ledger', label: 'Ledger', shortTag: 'HASH' },
];

const formatIstOrLocalClock = () => {
  try {
    return new Date().toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
  } catch {
    return '--:--:--';
  }
};

function TacticalWorkspace({ navigation }: { navigation: any }) {
  const insets = useSafeAreaInsets();
  const [activeTab, setActiveTab] = useState<MainTabKey>('capture');

  const [serverUrl, setServerUrl] = useState(DEFAULT_SERVER_URL);
  const [callSign, setCallSign] = useState(DEFAULT_CALL_SIGN);
  const [health, setHealth] = useState<HealthTelemetry | null>(null);
  const [checkingHealth, setCheckingHealth] = useState(true);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const [activeEncounter, setActiveEncounter] = useState<ProcessNoteResponse | null>(null);
  const [refreshSignal, setRefreshSignal] = useState(0);
  const [clockText, setClockText] = useState(formatIstOrLocalClock);

  const refreshHealth = useCallback(async (targetUrl: string) => {
    setCheckingHealth(true);
    try {
      const h = await fetchHealth(targetUrl);
      setHealth(h);
    } catch {
      setHealth(null);
    } finally {
      setCheckingHealth(false);
    }
  }, []);

  useEffect(() => {
    let mounted = true;
    (async () => {
      const [cfg, last] = await Promise.all([loadSettings(), loadLastEncounter()]);
      if (!mounted) return;
      setServerUrl(cfg.serverUrl);
      setCallSign(cfg.callSign);
      if (last) setActiveEncounter(last);
      await refreshHealth(cfg.serverUrl);
    })();
    const clockId = setInterval(() => setClockText(formatIstOrLocalClock()), 1000);
    return () => {
      mounted = false;
      clearInterval(clockId);
    };
  }, [refreshHealth]);

  const handleCallSignChange = (nextUnit: string) => {
    setCallSign(nextUnit);
    saveSettings({ callSign: nextUnit });
  };

  const handleEncounterProcessed = async (resp: ProcessNoteResponse) => {
    setActiveEncounter(resp);
    setRefreshSignal(s => s + 1);
    setActiveTab('handover');
    await saveLastEncounter(resp);
    refreshHealth(serverUrl);
  };

  const handleSelectPatient = (item: PatientHistorySummary) => {
    const loaded: ProcessNoteResponse = {
      success: true,
      encounter_id: item.encounter_id,
      transcript: item.transcript || item.narrative_summary || '',
      clinical_data: item.clinical_data,
      fhir_bundle: null,
      audit_block: item.audit_block,
      processing_time_ms: 0,
    };
    setActiveEncounter(loaded);
    setActiveTab('handover');
  };

  const handleOpenPdf = (
    encId: string,
    clinicalData: ProcessNoteResponse['clinical_data'],
    auditBlock?: ProcessNoteResponse['audit_block'],
    unit?: string,
  ) => {
    navigation.navigate('PdfViewer', {
      encounterId: encId,
      clinicalData,
      auditBlock: auditBlock ?? null,
      callSign: unit || callSign,
      serverUrl,
    });
  };

  const isOnline = health?.status === 'online';

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      {/* EMS TACTICAL TOP BAR */}
      <View style={styles.topBar}>
        <View style={styles.brandGroup}>
          <View style={styles.crossBadge}>
            <Text style={styles.crossText}>+</Text>
          </View>
          <View>
            <Text style={styles.brandTitle}>MEDICSCRIBE EMS</Text>
            <Text style={styles.brandSub}>{clockText} • {callSign}</Text>
          </View>
        </View>

        <TouchableOpacity
          accessibilityRole="button"
          onPress={() => setSettingsOpen(true)}
          style={[
            styles.statusPill,
            checkingHealth
              ? styles.statusChecking
              : isOnline
              ? styles.statusOnline
              : styles.statusOffline,
          ]}>
          <View
            style={[
              styles.statusDot,
              {
                backgroundColor: checkingHealth
                  ? colors.yellow
                  : isOnline
                  ? colors.green
                  : colors.red,
              },
            ]}
          />
          <Text style={styles.statusLabel}>
            {checkingHealth ? 'SYNC...' : isOnline ? 'EDGE ON' : 'OFFLINE'}
          </Text>
        </TouchableOpacity>
      </View>

      {/* ACTIVE WORKSPACE */}
      <View style={styles.workspaceBody}>
        {activeTab === 'capture' ? (
          <CaptureScreen
            serverUrl={serverUrl}
            callSign={callSign}
            onChangeCallSign={handleCallSignChange}
            onEncounterProcessed={handleEncounterProcessed}
          />
        ) : null}

        {activeTab === 'handover' ? (
          <HandoverScreen
            encounter={activeEncounter}
            onGoCapture={() => setActiveTab('capture')}
            onGoPatients={() => setActiveTab('patients')}
            onGoLedger={() => setActiveTab('ledger')}
            onOpenPdf={() => {
              if (!activeEncounter) return;
              handleOpenPdf(
                activeEncounter.encounter_id,
                activeEncounter.clinical_data,
                activeEncounter.audit_block,
                activeEncounter.clinical_data.patient?.call_sign_or_unit || callSign,
              );
            }}
          />
        ) : null}

        {activeTab === 'patients' ? (
          <HistoryScreen
            serverUrl={serverUrl}
            refreshSignal={refreshSignal}
            onSelectPatient={handleSelectPatient}
            onDownloadPatientPdf={item =>
              handleOpenPdf(
                item.encounter_id,
                item.clinical_data,
                item.audit_block,
                item.patient?.call_sign_or_unit || callSign,
              )
            }
          />
        ) : null}

        {activeTab === 'ledger' ? (
          <LedgerScreen serverUrl={serverUrl} refreshSignal={refreshSignal} />
        ) : null}
      </View>

      {/* GLOVE-FRIENDLY BOTTOM TACTICAL NAVIGATION */}
      <View style={[styles.bottomNav, { paddingBottom: Math.max(insets.bottom, spacing.xs) }]}>
        {TABS.map(tab => {
          const active = activeTab === tab.key;
          return (
            <TouchableOpacity
              key={tab.key}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              activeOpacity={0.8}
              onPress={() => setActiveTab(tab.key)}
              style={[styles.navTab, active && styles.navTabActive]}>
              <Text style={[styles.navTag, active && styles.navTagActive]}>{tab.shortTag}</Text>
              <Text style={[styles.navLabel, active && styles.navLabelActive]}>{tab.label}</Text>
            </TouchableOpacity>
          );
        })}
      </View>

      <ServerSettingsModal
        visible={settingsOpen}
        serverUrl={serverUrl}
        callSign={callSign}
        health={health}
        onSave={async (nextUrl, nextUnit, testedHealth) => {
          setServerUrl(nextUrl);
          setCallSign(nextUnit);
          if (testedHealth) setHealth(testedHealth);
          await saveSettings({ serverUrl: nextUrl, callSign: nextUnit });
          refreshHealth(nextUrl);
        }}
        onClose={() => setSettingsOpen(false)}
      />
    </View>
  );
}

const navTheme = {
  ...DarkTheme,
  colors: {
    ...DarkTheme.colors,
    background: colors.background,
    card: colors.surface,
    text: colors.text,
    border: colors.border,
    primary: colors.yellow,
  },
};

export default function App() {
  const [activeServerUrl, setActiveServerUrl] = useState(DEFAULT_SERVER_URL);

  useEffect(() => {
    loadSettings().then(cfg => setActiveServerUrl(cfg.serverUrl));
  }, []);

  return (
    <SafeAreaProvider>
      <StatusBar barStyle="light-content" />
      <NavigationContainer theme={navTheme}>
        <Stack.Navigator
          screenOptions={{
            headerStyle: { backgroundColor: colors.surface },
            headerTitleStyle: { color: colors.text, fontWeight: '900' },
            headerTintColor: colors.yellow,
            headerShadowVisible: false,
            contentStyle: { backgroundColor: colors.background },
          }}>
          <Stack.Screen
            name="Workspace"
            component={TacticalWorkspace}
            options={{ headerShown: false }}
          />
          <Stack.Screen
            name="PdfViewer"
            options={({ route }) => ({
              title: `PDF • ${route.params.encounterId}`,
            })}>
            {props => <PdfScreen {...props} serverUrl={activeServerUrl} />}
          </Stack.Screen>
        </Stack.Navigator>
      </NavigationContainer>
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.background,
  },
  topBar: {
    backgroundColor: colors.surface,
    borderBottomWidth: 2,
    borderBottomColor: colors.border,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  brandGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  crossBadge: {
    width: 38,
    height: 38,
    borderRadius: radius.sm,
    backgroundColor: colors.yellow,
    borderWidth: 2,
    borderColor: colors.shadow,
    alignItems: 'center',
    justifyContent: 'center',
  },
  crossText: {
    color: colors.inkOnAccent,
    fontSize: 24,
    fontWeight: '900',
    lineHeight: 26,
  },
  brandTitle: {
    color: colors.text,
    fontSize: font.body,
    fontWeight: '900',
    letterSpacing: 0.6,
  },
  brandSub: {
    color: colors.textMuted,
    fontSize: font.micro,
    fontFamily: 'monospace',
    fontWeight: '700',
  },
  statusPill: {
    minHeight: touchTargetMin - 6,
    paddingHorizontal: spacing.md,
    borderRadius: radius.sm,
    borderWidth: 2,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  statusOnline: {
    backgroundColor: colors.greenDim,
    borderColor: colors.green,
  },
  statusOffline: {
    backgroundColor: colors.redDim,
    borderColor: colors.red,
  },
  statusChecking: {
    backgroundColor: colors.yellowDim,
    borderColor: colors.yellow,
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  statusLabel: {
    color: colors.text,
    fontSize: font.micro,
    fontWeight: '900',
    letterSpacing: 0.6,
  },
  workspaceBody: {
    flex: 1,
  },
  bottomNav: {
    flexDirection: 'row',
    backgroundColor: colors.surface,
    borderTopWidth: 2,
    borderTopColor: colors.border,
    paddingTop: spacing.xs,
    paddingHorizontal: spacing.xs,
    gap: spacing.xs,
  },
  navTab: {
    flex: 1,
    minHeight: 54,
    borderRadius: radius.sm,
    borderWidth: 1.5,
    borderColor: 'transparent',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 4,
  },
  navTabActive: {
    backgroundColor: colors.yellowDim,
    borderColor: colors.yellow,
  },
  navTag: {
    fontSize: 10,
    fontWeight: '900',
    fontFamily: 'monospace',
    color: colors.textMuted,
    letterSpacing: 0.8,
  },
  navTagActive: {
    color: colors.yellow,
  },
  navLabel: {
    fontSize: font.small,
    fontWeight: '800',
    color: colors.textSecondary,
    marginTop: 2,
  },
  navLabelActive: {
    color: colors.text,
  },
});
