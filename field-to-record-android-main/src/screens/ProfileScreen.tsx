import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { checkBackend, extractNote, getBaseUrl, setBaseUrl, verifyAuditLedger, verifyLocalChain } from '../api';
import { PdfExport, type LocalStorageStats } from '../native/PdfExport';
import {
  clearAllLocalRecords,
  exportLocalBackupJson,
  loadApiKey,
  loadHistory,
  loadProfile,
  loadStandaloneMode,
  replaceLocalDraftWithSynced,
  saveApiKey,
  saveMedAsrTermsAccepted,
  saveProfile,
  saveStandaloneMode,
} from '../storage';
import type { HealthStatus, LedgerVerifyResult } from '../types';
import Button from '../components/Button';
import Card from '../components/Card';
import StatusBadge from '../components/StatusBadge';
import { colors, font, radius, spacing } from '../theme';

type Props = {
  pendingCount: number;
  initialHealth?: HealthStatus | null;
  onStatusRefresh: () => Promise<void>;
};

const VALID_URL_RE = /^https?:\/\/[^/\s]+(:\d+)?(\/.*)?$/i;

export default function ProfileScreen({
  pendingCount,
  initialHealth = null,
  onStatusRefresh,
}: Props) {
  const [clinicianName, setClinicianName] = useState('Field Paramedic');
  const [unitCallSign, setUnitCallSign] = useState('Medic 1');
  const [backendUrl, setBackendUrl] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [backendHealth, setBackendHealth] = useState<HealthStatus | null>(initialHealth);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [testingConnection, setTestingConnection] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [standaloneMode, setStandaloneMode] = useState(true);
  const [ledgerCheck, setLedgerCheck] = useState<LedgerVerifyResult | null>(null);
  const [localLedgerCheck, setLocalLedgerCheck] = useState<LedgerVerifyResult | null>(null);
  const [storageStats, setStorageStats] = useState<LocalStorageStats | null>(null);
  const [licenseModalVisible, setLicenseModalVisible] = useState(false);
  const [licenseFiles, setLicenseFiles] = useState<string[]>([]);
  const [activeLicenseTitle, setActiveLicenseTitle] = useState('');
  const [activeLicenseText, setActiveLicenseText] = useState('');

  useEffect(() => {
    if (initialHealth && !backendHealth && !connectionError) {
      setBackendHealth(initialHealth);
    }
  }, [backendHealth, connectionError, initialHealth]);

  const loadSettings = useCallback(async () => {
    const [profile, savedUrl, savedKey, stats, standalone] = await Promise.all([
      loadProfile(),
      getBaseUrl(),
      loadApiKey(),
      PdfExport.getLocalStorageStats().catch(() => null),
      loadStandaloneMode(),
    ]);
    setClinicianName(profile.clinicianName);
    setUnitCallSign(profile.unitCallSign);
    setBackendUrl(savedUrl);
    setApiKey(savedKey);
    setStorageStats(stats);
    setStandaloneMode(standalone);
  }, []);

  const handleToggleStandalone = async () => {
    const next = !standaloneMode;
    setStandaloneMode(next);
    await saveStandaloneMode(next);
    await onStatusRefresh();
  };

  const handleVerifyLocalLedger = async () => {
    setVerifying(true);
    try {
      setLocalLedgerCheck(await verifyLocalChain());
    } catch (e) {
      Alert.alert('Local audit error', String(e));
    } finally {
      setVerifying(false);
    }
  };

  const handleOpenLicenses = async () => {
    try {
      const files = await PdfExport.listBundledLicenses();
      if (files.length === 0) {
        Alert.alert('Licenses', 'No bundled license files found on this platform.');
        return;
      }
      setLicenseFiles(files);
      setActiveLicenseTitle(files[0]);
      setActiveLicenseText(await PdfExport.getBundledLicenseText(files[0]));
      setLicenseModalVisible(true);
    } catch (e) {
      Alert.alert('Could not load licenses', String(e));
    }
  };

  const handleSelectLicense = async (name: string) => {
    try {
      setActiveLicenseTitle(name);
      setActiveLicenseText(await PdfExport.getBundledLicenseText(name));
    } catch (e) {
      setActiveLicenseText(`Failed to load ${name}: ${String(e)}`);
    }
  };

  const handleExportBackup = async () => {
    try {
      const json = await exportLocalBackupJson();
      await PdfExport.shareTextContent(json, 'FieldToRecord_Backup.json', 'application/json');
    } catch (e) {
      Alert.alert('Backup export failed', String(e));
    }
  };

  useEffect(() => {
    loadSettings().catch(e => Alert.alert('Could not load settings', String(e)));
  }, [loadSettings]);

  const handleSaveProfile = async () => {
    try {
      const saved = await saveProfile({ clinicianName, unitCallSign });
      await saveApiKey(apiKey);
      setClinicianName(saved.clinicianName);
      setUnitCallSign(saved.unitCallSign);
      Alert.alert('Saved', `Updated ${saved.clinicianName} (${saved.unitCallSign}).`);
    } catch (e) {
      Alert.alert('Could not save profile', String(e));
    }
  };

  const handleTestConnection = async () => {
    const trimmedUrl = backendUrl.trim().replace(/\/+$/, '');
    if (!trimmedUrl || !VALID_URL_RE.test(trimmedUrl)) {
      setBackendHealth(null);
      setConnectionError('Enter a valid address including http:// or https:// and host/port.');
      return;
    }
    setTestingConnection(true);
    setConnectionError(null);
    setBackendHealth(null);
    try {
      const health = await checkBackend(trimmedUrl);
      if (!health) {
        setConnectionError('No response from this address. Check the server and network.');
        return;
      }
      const savedUrl = await setBaseUrl(trimmedUrl);
      setBackendUrl(savedUrl);
      setBackendHealth(health);
      await onStatusRefresh();
    } catch (e) {
      setConnectionError(e instanceof Error ? e.message : String(e));
    } finally {
      setTestingConnection(false);
    }
  };

  const handlePresetUrl = (url: string) => {
    setBackendUrl(url);
    setBackendHealth(null);
    setConnectionError(null);
  };

  const handleVerifyLedger = async () => {
    setVerifying(true);
    try {
      const result = await verifyAuditLedger();
      setLedgerCheck(result);
    } catch (e: unknown) {
      Alert.alert(
        'Ledger unavailable',
        e instanceof Error ? e.message : 'Cannot verify ledger while offline.',
      );
    } finally {
      setVerifying(false);
    }
  };

  const handleSyncPending = async () => {
    setSyncing(true);
    try {
      const list = await loadHistory();
      const drafts = list.filter(i => i.status === 'pending' && i.transcript);
      if (drafts.length === 0) {
        Alert.alert('All caught up', 'No offline drafts waiting for sync.');
        return;
      }
      let synced = 0;
      let offline = 0;
      let failed = 0;
      for (const draft of drafts) {
        try {
          const extracted = await extractNote(draft.transcript!, draft.id, { forceServer: true });
          if (
            !extracted.auditHash ||
            extracted.auditHash === 'UNSEALED-OFFLINE' ||
            extracted.sealScope === 'local'
          ) {
            offline++;
            continue;
          }
          await replaceLocalDraftWithSynced(draft.id, {
            id: extracted.encounterId || draft.id,
            title: extracted.title || draft.title,
            time: extracted.timestamp || new Date().toISOString(),
            status: 'verified',
            transcript: draft.transcript,
            note: extracted,
          });
          synced++;
        } catch {
          failed++;
        }
      }
      await onStatusRefresh();
      Alert.alert(
        synced > 0 ? 'Sync summary' : 'Sync incomplete',
        `Sealed: ${synced}\nStill offline: ${offline}\nErrors: ${failed}`,
      );
    } catch (e: unknown) {
      Alert.alert('Sync failed', e instanceof Error ? e.message : 'Edge backend unreachable.');
    } finally {
      setSyncing(false);
    }
  };

  const handleResetTerms = async () => {
    await saveMedAsrTermsAccepted(false);
    Alert.alert('Reset', 'MedASR model terms will be shown before your next transcription.');
  };

  const handleClearLocal = () => {
    Alert.alert(
      'Delete all local records?',
      'This deletes all cached history and unsynced offline drafts from this device. Sealed records on the edge server are unaffected.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Clear all',
          style: 'destructive',
          onPress: async () => {
            await clearAllLocalRecords();
            await onStatusRefresh();
            Alert.alert('Cleared', 'All local records removed from this device.');
          },
        },
      ],
    );
  };

  const connectionTone = backendHealth
    ? backendHealth.nlp_ready && (backendHealth.stt_ready || Platform.OS === 'android')
      ? 'success'
      : 'warning'
    : connectionError
    ? 'danger'
    : 'warning';
  const connectionLabel = backendHealth
    ? backendHealth.stt_ready && backendHealth.nlp_ready
      ? 'CONNECTED · READY'
      : backendHealth.nlp_ready
      ? 'CONNECTED · LOCAL STT'
      : 'CONNECTED · CHECK MODELS'
    : connectionError
    ? 'UNREACHABLE'
    : 'NOT TESTED';

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={styles.kicker}>FIELD SETTINGS</Text>
        <Text style={styles.title}>Profile & connectivity</Text>

        <Card>
          <Text style={styles.sectionTitle}>CLINICIAN & UNIT</Text>
          <Text style={styles.fieldLabel}>CLINICIAN NAME</Text>
          <TextInput
            style={styles.input}
            value={clinicianName}
            onChangeText={setClinicianName}
            placeholder="e.g. A. Rivera"
            placeholderTextColor={colors.textMuted}
            accessibilityLabel="Clinician name"
          />
          <Text style={styles.fieldLabel}>UNIT / CALL SIGN</Text>
          <TextInput
            style={styles.input}
            value={unitCallSign}
            onChangeText={setUnitCallSign}
            placeholder="e.g. Medic 12"
            placeholderTextColor={colors.textMuted}
            accessibilityLabel="Unit call sign"
          />
          <Text style={styles.fieldLabel}>OPTIONAL EDGE API KEY</Text>
          <TextInput
            style={styles.input}
            value={apiKey}
            onChangeText={setApiKey}
            placeholder="Leave blank if server auth is off"
            placeholderTextColor={colors.textMuted}
            autoCapitalize="none"
            autoCorrect={false}
            secureTextEntry
            accessibilityLabel="Optional edge API key"
          />
          <View style={styles.gap} />
          <Button title="SAVE PROFILE" onPress={handleSaveProfile} />
        </Card>

        <Card>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>EDGE SERVER</Text>
            <StatusBadge label={connectionLabel} tone={connectionTone} />
          </View>
          <Text style={styles.fieldLabel}>BACKEND ADDRESS</Text>
          <TextInput
            style={styles.input}
            value={backendUrl}
            onChangeText={value => {
              setBackendUrl(value);
              setBackendHealth(null);
              setConnectionError(null);
            }}
            placeholder="http://192.168.1.20:8000"
            placeholderTextColor={colors.textMuted}
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            accessibilityLabel="Backend server URL"
          />
          <View style={styles.presets}>
            <TouchableOpacity
              style={styles.preset}
              onPress={() => handlePresetUrl('http://10.0.2.2:8000')}
              accessibilityRole="button"
              accessibilityHint="Use Android emulator loopback address">
              <Text style={styles.presetText}>ANDROID EMULATOR</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.preset}
              onPress={() => handlePresetUrl('http://127.0.0.1:8000')}
              accessibilityRole="button"
              accessibilityHint="Use USB adb reverse localhost address">
              <Text style={styles.presetText}>ADB REVERSE</Text>
            </TouchableOpacity>
          </View>
          {backendHealth ? (
            <View style={styles.connectionDetails}>
              <Text style={styles.bodyText}>Address  ·  {backendUrl}</Text>
              <Text style={styles.bodyText}>Speech model  ·  {backendHealth.asr_model}</Text>
              <Text style={styles.bodyText}>
                Server STT  ·  {backendHealth.stt_ready ? 'READY' : 'NOT READY'}
              </Text>
              <Text style={styles.bodyText}>
                Note extraction  ·  {backendHealth.nlp_ready ? 'READY' : 'NOT READY'}
              </Text>
              <Text style={styles.bodyText}>
                Biomedical NER  ·  {backendHealth.ner_enabled ? 'ENABLED' : 'RULES ONLY'}
              </Text>
              <Text style={styles.bodyText}>
                Ledger blocks  ·  {backendHealth.ledger_blocks}
              </Text>
              {backendHealth.stt_error ? (
                <Text style={styles.errorText}>STT error: {backendHealth.stt_error}</Text>
              ) : null}
            </View>
          ) : null}
          {connectionError ? <Text style={styles.errorText}>{connectionError}</Text> : null}
          <View style={styles.gap} />
          <Button
            title={testingConnection ? 'TESTING CONNECTION…' : 'TEST CONNECTION'}
            onPress={handleTestConnection}
            loading={testingConnection}
            disabled={testingConnection}
          />
        </Card>

        <Card style={styles.auditCard}>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>AUDIT & SYNC QUEUE</Text>
            <StatusBadge
              label={pendingCount > 0 ? `${pendingCount} PENDING` : 'QUEUE CLEAR'}
              tone={pendingCount > 0 ? 'warning' : 'success'}
            />
          </View>
          <View style={styles.chainStatus}>
            <View
              style={[
                styles.chainMark,
                !ledgerCheck && styles.chainMarkNeutral,
                ledgerCheck?.valid === false && styles.chainMarkError,
              ]}
            />
            <View style={styles.chainCopy}>
              <Text style={styles.chainTitle}>
                {ledgerCheck
                  ? ledgerCheck.valid
                    ? 'Audit chain verified'
                    : 'Integrity check failed'
                  : 'SHA-256 audit chain'}
              </Text>
              <Text style={styles.chainBody}>
                {ledgerCheck
                  ? `${ledgerCheck.block_count} blocks checked`
                  : 'Tap Verify to check the sealed record sequence.'}
              </Text>
            </View>
          </View>
          {ledgerCheck ? (
            <View style={styles.telemetry}>
              <StatusBadge
                label={ledgerCheck.valid ? 'CHAIN INTACT' : 'TAMPER DETECTED'}
                tone={ledgerCheck.valid ? 'success' : 'danger'}
              />
              <Text selectable style={styles.hash}>HEAD  ·  {ledgerCheck.head_hash}</Text>
              {ledgerCheck.invalid_block_id ? (
                <Text style={styles.errorText}>
                  Invalid block #{ledgerCheck.invalid_block_id}
                </Text>
              ) : null}
              {ledgerCheck.reason ? <Text style={styles.errorText}>{ledgerCheck.reason}</Text> : null}
            </View>
          ) : null}
          <View style={styles.gap} />
          <Button
            title={standaloneMode ? 'MODE: STANDALONE ON-DEVICE (ON)' : 'MODE: EDGE SERVER SYNC (ON)'}
            variant={standaloneMode ? 'secondary' : 'outline'}
            onPress={handleToggleStandalone}
          />
          <View style={styles.gap} />
          <Button
            title={verifying ? 'VERIFYING…' : 'VERIFY ON-DEVICE CHAIN'}
            variant="secondary"
            loading={verifying}
            disabled={verifying}
            onPress={handleVerifyLocalLedger}
          />
          {localLedgerCheck ? (
            <View style={styles.telemetry}>
              <StatusBadge
                label={localLedgerCheck.valid ? 'LOCAL CHAIN INTACT' : 'LOCAL TAMPER DETECTED'}
                tone={localLedgerCheck.valid ? 'success' : 'danger'}
              />
              <Text style={styles.bodyText}>{localLedgerCheck.block_count} on-device sealed block(s)</Text>
              <Text selectable style={styles.hash}>LOCAL HEAD · {localLedgerCheck.head_hash}</Text>
            </View>
          ) : null}
          <View style={styles.gap} />
          <Button
            title={verifying ? 'VERIFYING…' : 'VERIFY EDGE SERVER CHAIN'}
            variant="outline"
            loading={verifying}
            disabled={verifying}
            onPress={handleVerifyLedger}
          />
          {pendingCount > 0 ? (
            <View style={styles.syncButton}>
              <Button
                title={syncing ? 'SYNCING…' : `SYNC ${pendingCount} OFFLINE DRAFT(S)`}
                loading={syncing}
                disabled={syncing}
                onPress={handleSyncPending}
              />
            </View>
          ) : null}
        </Card>

        <Card>
          <Text style={styles.sectionTitle}>APP DATA & NOTICES</Text>
          <Text style={styles.bodyText}>
            On-device ASR: Quantized MedASR Conformer CTC (subject to Google HAI-DEF Terms & Prohibited Use Policy). Full notices are bundled under app assets/licenses/.
          </Text>
          <Text style={styles.bodyText}>
            Educational/demo app — verify every transcript, dose, route, and time before clinical handover.
          </Text>
          {storageStats ? (
            <Text style={styles.bodyText}>
              Storage · MedASR {(storageStats.modelBytes / 1048576).toFixed(1)} MB · Audio {(storageStats.audioBytes / 1048576).toFixed(2)} MB · Cache {(storageStats.cacheBytes / 1048576).toFixed(2)} MB
            </Text>
          ) : null}
          <View style={styles.gap} />
          <Button
            title="VIEW BUNDLED LICENSES"
            variant="secondary"
            onPress={handleOpenLicenses}
          />
          <View style={styles.gap} />
          <Button
            title="EXPORT LOCAL BACKUP JSON"
            variant="outline"
            onPress={handleExportBackup}
          />
          <View style={styles.gap} />
          <Button
            title="RESET MEDASR TERMS PROMPT"
            variant="outline"
            onPress={handleResetTerms}
          />
          <View style={styles.gap} />
          <Button
            title="CLEAR LOCAL CACHE & DRAFTS"
            variant="outline"
            onPress={handleClearLocal}
          />
        </Card>
      </ScrollView>
      <Modal
        visible={licenseModalVisible}
        animationType="slide"
        onRequestClose={() => setLicenseModalVisible(false)}>
        <View style={styles.modalContainer}>
          <Text style={styles.sectionTitle}>BUNDLED LICENSES</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={styles.licenseTabs}>
            {licenseFiles.map(name => (
              <TouchableOpacity
                key={name}
                style={[styles.licenseTab, activeLicenseTitle === name && styles.licenseTabActive]}
                onPress={() => handleSelectLicense(name)}
                accessibilityRole="button">
                <Text style={[styles.licenseTabText, activeLicenseTitle === name && styles.licenseTabTextActive]}>
                  {name}
                </Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
          <ScrollView style={styles.licenseScroll}>
            <Text selectable style={styles.licenseBody}>{activeLicenseText}</Text>
          </ScrollView>
          <Button title="CLOSE" onPress={() => setLicenseModalVisible(false)} />
        </View>
      </Modal>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.md, paddingBottom: spacing.xl },
  kicker: { fontSize: font.small, color: colors.primary, fontWeight: '900', letterSpacing: 0.8 },
  title: { fontSize: font.heading, lineHeight: 34, fontWeight: '900', color: colors.text, marginVertical: spacing.sm },
  sectionTitle: { fontSize: font.title, lineHeight: 28, fontWeight: '900', color: colors.text, flexShrink: 1 },
  sectionHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.sm },
  fieldLabel: { fontSize: font.small, fontWeight: '900', color: colors.textMuted, marginTop: spacing.md, marginBottom: spacing.xs, letterSpacing: 0.4 },
  input: {
    minHeight: 54,
    borderWidth: 1.5,
    borderColor: colors.border,
    borderRadius: radius.sm,
    backgroundColor: colors.background,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    fontSize: font.body,
    color: colors.text,
  },
  presets: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm },
  preset: { flex: 1, minHeight: 46, borderWidth: 1.5, borderColor: colors.border, borderRadius: radius.sm, alignItems: 'center', justifyContent: 'center', paddingHorizontal: spacing.xs },
  presetText: { color: colors.primary, fontSize: 11, fontWeight: '900', textAlign: 'center' },
  connectionDetails: { marginTop: spacing.md, gap: spacing.xs },
  bodyText: { color: colors.text, fontSize: font.small, lineHeight: 20, marginTop: spacing.xs },
  errorText: { color: colors.danger, fontSize: font.small, lineHeight: 20, marginTop: spacing.sm },
  chainStatus: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.md, marginTop: spacing.sm, borderRadius: radius.sm, backgroundColor: colors.surfaceRaised, borderWidth: 1, borderColor: colors.border },
  chainMark: { width: 18, height: 18, borderRadius: 9, backgroundColor: colors.success, borderWidth: 4, borderColor: colors.successBg },
  chainMarkNeutral: { backgroundColor: colors.textMuted, borderColor: colors.border },
  chainMarkError: { backgroundColor: colors.danger, borderColor: colors.dangerBg },
  chainCopy: { flex: 1 },
  chainTitle: { color: colors.text, fontSize: font.body, fontWeight: '800' },
  chainBody: { color: colors.textMuted, fontSize: font.small, marginTop: spacing.xs },
  telemetry: { marginTop: spacing.md, gap: spacing.xs },
  hash: { fontSize: 12, fontFamily: 'monospace', color: colors.textMuted, marginTop: spacing.xs },
  auditCard: { borderColor: colors.border },
  gap: { height: spacing.sm },
  syncButton: { marginTop: spacing.sm },
  modalContainer: { flex: 1, backgroundColor: colors.background, padding: spacing.md, gap: spacing.sm },
  licenseTabs: { flexGrow: 0, maxHeight: 44 },
  licenseTab: { paddingHorizontal: spacing.sm, paddingVertical: 8, borderRadius: radius.sm, borderWidth: 1, borderColor: colors.border, marginRight: spacing.xs, backgroundColor: colors.surfaceRaised },
  licenseTabActive: { backgroundColor: colors.primary, borderColor: colors.primary },
  licenseTabText: { color: colors.textMuted, fontSize: 11, fontWeight: '800' },
  licenseTabTextActive: { color: '#FFFFFF' },
  licenseScroll: { flex: 1, borderWidth: 1, borderColor: colors.border, borderRadius: radius.sm, padding: spacing.sm, backgroundColor: colors.surface },
  licenseBody: { color: colors.text, fontSize: 12, fontFamily: 'monospace', lineHeight: 18 },
});
