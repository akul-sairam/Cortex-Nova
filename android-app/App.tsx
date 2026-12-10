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

const TABS: Array<{ key: MainTabKey; label: string }> = [
  { key: 'record', label: 'Record' },
  { key: 'handover', label: 'Handover' },
  { key: 'patients', label: 'Patients' },
  { key: 'audit', label: 'Audit' },
];

function ClinicalWorkspace({ navigation }: { navigation: any }) {
  const insets = useSafeAreaInsets();
  const [activeTab, setActiveTab] = useState<MainTabKey>('record');

  const [serverUrl, setServerUrl] = useState(DEFAULT_SERVER_URL);
  const [callSign, setCallSign] = useState(DEFAULT_CALL_SIGN);
  const [health, setHealth] = useState<HealthTelemetry | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const [activeEncounter, setActiveEncounter] = useState<ProcessNoteResponse | null>(null);
  const [refreshSignal, setRefreshSignal] = useState(0);

  const refreshHealth = useCallback(async (targetUrl: string) => {
    try {
      const h = await fetchHealth(targetUrl);
      setHealth(h);
    } catch {
      setHealth(null);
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
    return () => {
      mounted = false;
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
      fhir_bundle: item.fhir_bundle_id
        ? {
            resourceType: 'Bundle',
            id: item.fhir_bundle_id,
            type: 'document',
            timestamp: item.timestamp,
            total: 0,
            entry: [],
          }
        : null,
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
    fhirBundleId?: string | null,
    transcript?: string | null,
  ) => {
    navigation.navigate('PdfViewer', {
      encounterId: encId,
      clinicalData,
      auditBlock: auditBlock ?? null,
      callSign: unit || callSign,
      fhirBundleId: fhirBundleId ?? null,
      transcript: transcript ?? null,
      serverUrl,
    });
  };

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <View style={styles.topBar}>
        <View>
          <Text style={styles.brandTitle}>MedicScribe EMS</Text>
          <Text style={styles.brandSub}>Unit: {callSign}</Text>
        </View>

        <TouchableOpacity
          accessibilityRole="button"
          onPress={() => setSettingsOpen(true)}
          style={styles.settingsBtn}>
          <Text style={styles.settingsLabel}>Settings</Text>
        </TouchableOpacity>
      </View>

      <View style={styles.workspaceBody}>
        {activeTab === 'record' ? (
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
            serverUrl={serverUrl}
            onGoRecord={() => setActiveTab('record')}
            onGoPatients={() => setActiveTab('patients')}
            onOpenPdf={() => {
              if (!activeEncounter) return;
              handleOpenPdf(
                activeEncounter.encounter_id,
                activeEncounter.clinical_data,
                activeEncounter.audit_block,
                activeEncounter.clinical_data.patient?.call_sign_or_unit || callSign,
                activeEncounter.fhir_bundle?.id ?? null,
                activeEncounter.transcript ?? null,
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
                item.fhir_bundle_id ?? null,
                item.transcript ?? null,
              )
            }
          />
        ) : null}

        {activeTab === 'audit' ? (
          <LedgerScreen serverUrl={serverUrl} refreshSignal={refreshSignal} />
        ) : null}
      </View>

      <View style={[styles.bottomNav, { paddingBottom: Math.max(insets.bottom, spacing.xs) }]}>
        {TABS.map(tab => {
          const active = activeTab === tab.key;
          return (
            <TouchableOpacity
              key={tab.key}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              activeOpacity={0.75}
              onPress={() => setActiveTab(tab.key)}
              style={[styles.navTab, active && styles.navTabActive]}>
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
    primary: colors.primary,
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
            headerTitleStyle: { color: colors.text, fontWeight: '600' },
            headerTintColor: colors.primary,
            headerShadowVisible: false,
            contentStyle: { backgroundColor: colors.background },
          }}>
          <Stack.Screen
            name="Workspace"
            component={ClinicalWorkspace}
            options={{ headerShown: false }}
          />
          <Stack.Screen
            name="PdfViewer"
            options={({ route }) => ({
              title: `PDF · ${route.params.encounterId}`,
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
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  brandTitle: {
    color: colors.text,
    fontSize: font.section,
    fontWeight: '700',
  },
  brandSub: {
    color: colors.textSecondary,
    fontSize: font.small,
    marginTop: 1,
  },
  settingsBtn: {
    minHeight: touchTargetMin,
    paddingHorizontal: 14,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceElevated,
    justifyContent: 'center',
  },
  settingsLabel: {
    color: colors.textSecondary,
    fontSize: font.small,
    fontWeight: '600',
  },
  workspaceBody: {
    flex: 1,
  },
  bottomNav: {
    flexDirection: 'row',
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingTop: spacing.xs,
    paddingHorizontal: spacing.xs,
    gap: spacing.xs,
  },
  navTab: {
    flex: 1,
    minHeight: 52,
    borderRadius: radius.sm,
    borderTopWidth: 2,
    borderTopColor: 'transparent',
    alignItems: 'center',
    justifyContent: 'center',
  },
  navTabActive: {
    backgroundColor: colors.primarySurface,
    borderTopColor: colors.primary,
  },
  navLabel: {
    fontSize: font.body - 1,
    fontWeight: '500',
    color: colors.textSecondary,
  },
  navLabelActive: {
    color: colors.text,
    fontWeight: '600',
  },
});
