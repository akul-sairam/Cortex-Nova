import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  TouchableOpacity,
  View,
  Text,
  TextInput,
  StyleSheet,
} from 'react-native';
import { checkBackend, extractNote, getBaseUrl, setBaseUrl, verifyAuditLedger } from '../api';
import {
  loadHistory,
  loadProfile,
  replaceLocalDraftWithSynced,
  saveProfile,
} from '../storage';
import type { HealthStatus, LedgerVerifyResult } from '../types';
import Button from '../components/Button';
import Card from '../components/Card';
import StatusBadge from '../components/StatusBadge';
import { colors, spacing, font, radius } from '../theme';

type Props = {
  pendingCount: number;
  onStatusRefresh: () => Promise<void>;
};

export default function ProfileScreen({ pendingCount, onStatusRefresh }: Props) {
  const [clinicianName, setClinicianName] = useState('Field Paramedic');
  const [unitCallSign, setUnitCallSign] = useState('Medic 1');
  const [backendUrl, setBackendUrl] = useState('');
  const [backendHealth, setBackendHealth] = useState<HealthStatus | null>(null);
  const [connectionError, setConnectionError] = useState<string | null>(null);
  const [testingConnection, setTestingConnection] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [ledgerCheck, setLedgerCheck] = useState<LedgerVerifyResult | null>(null);
  const loadSettings = useCallback(async () => {
    const [profile, savedUrl] = await Promise.all([loadProfile(), getBaseUrl()]);
    setClinicianName(profile.clinicianName);
    setUnitCallSign(profile.unitCallSign);
    setBackendUrl(savedUrl);
  }, []);

  useEffect(() => {
    loadSettings().catch(e => Alert.alert('Could not load settings', String(e)));
  }, [loadSettings]);

  const handleSaveProfile = async () => {
    try {
      const saved = await saveProfile({ clinicianName, unitCallSign });
      setClinicianName(saved.clinicianName);
      setUnitCallSign(saved.unitCallSign);
      Alert.alert('Saved', `Updated ${saved.clinicianName} (${saved.unitCallSign}).`);
    } catch (e) {
      Alert.alert('Could not save profile', String(e));
    }
  };

  const handleTestConnection = async () => {
    const trimmedUrl = backendUrl.trim();
    if (!trimmedUrl) {
      setConnectionError('Enter the backend address, including http:// and the port.');
      return;
    }
    setTestingConnection(true);
    setConnectionError(null);
    setBackendHealth(null);
    try {
      const savedUrl = await setBaseUrl(trimmedUrl);
      setBackendUrl(savedUrl);
      const health = await checkBackend(savedUrl);
      setBackendHealth(health);
      if (!health) {
        setConnectionError('No response from this address. Check the server and network.');
      }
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
      for (const draft of drafts) {
        const extracted = await extractNote(draft.transcript!);
        await replaceLocalDraftWithSynced(draft.id, {
          id: extracted.encounterId || `ENC-${Date.now()}`,
          title: extracted.title || draft.title,
          time: extracted.timestamp || new Date().toISOString(),
          status: 'verified',
          transcript: draft.transcript,
          note: extracted,
        });
        synced++;
      }
      await onStatusRefresh();
      Alert.alert('Sync complete', `Synced ${synced} offline draft(s) cleanly.`);
    } catch (e: unknown) {
      Alert.alert('Sync failed', e instanceof Error ? e.message : 'Edge backend unreachable.');
    } finally {
      setSyncing(false);
    }
  };

  const connectionTone = backendHealth
    ? backendHealth.stt_ready && backendHealth.nlp_ready
      ? 'success'
      : 'warning'
    : 'danger';
  const connectionLabel = backendHealth
    ? backendHealth.stt_ready && backendHealth.nlp_ready
      ? 'CONNECTED · READY'
      : 'CONNECTED · CHECK MODELS'
    : 'NOT TESTED';

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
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
              accessibilityRole="button">
              <Text style={styles.presetText}>ANDROID EMULATOR</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.preset}
              onPress={() => handlePresetUrl('http://127.0.0.1:8000')}
              accessibilityRole="button">
              <Text style={styles.presetText}>ADB REVERSE</Text>
            </TouchableOpacity>
          </View>
          {backendHealth ? (
            <View style={styles.connectionDetails}>
              <Text style={styles.bodyText}>Address  ·  {backendUrl}</Text>
              <Text style={styles.bodyText}>Speech model  ·  {backendHealth.asr_model}</Text>
              <Text style={styles.bodyText}>
                Speech recognition  ·  {backendHealth.stt_ready ? 'READY' : 'NOT READY'}
              </Text>
              <Text style={styles.bodyText}>
                Note extraction  ·  {backendHealth.nlp_ready ? 'READY' : 'NOT READY'}
              </Text>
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
            <View style={[styles.chainMark, ledgerCheck?.valid === false && styles.chainMarkError]} />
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
                  : 'Verify the signed record sequence.'}
              </Text>
            </View>
          </View>
          {ledgerCheck ? (
            <View style={styles.telemetry}>
              <StatusBadge
                label={ledgerCheck.valid ? 'CHAIN INTACT' : 'TAMPER DETECTED'}
                tone={ledgerCheck.valid ? 'success' : 'danger'}
              />
              <Text style={styles.hash}>HEAD  ·  {ledgerCheck.head_hash}</Text>
              {ledgerCheck.reason ? <Text style={styles.errorText}>{ledgerCheck.reason}</Text> : null}
            </View>
          ) : null}
          <View style={styles.gap} />
          <Button
            title={verifying ? 'VERIFYING…' : 'VERIFY AUDIT CHAIN'}
            variant="secondary"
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
      </ScrollView>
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
  bodyText: { color: colors.text, fontSize: font.small, lineHeight: 20 },
  errorText: { color: colors.danger, fontSize: font.small, lineHeight: 20, marginTop: spacing.sm },
  chainStatus: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, padding: spacing.md, marginTop: spacing.sm, borderRadius: radius.sm, backgroundColor: colors.surfaceRaised, borderWidth: 1, borderColor: colors.border },
  chainMark: { width: 18, height: 18, borderRadius: 9, backgroundColor: colors.success, borderWidth: 4, borderColor: colors.successBg },
  chainMarkError: { backgroundColor: colors.danger, borderColor: colors.dangerBg },
  chainCopy: { flex: 1 },
  chainTitle: { color: colors.text, fontSize: font.body, fontWeight: '800' },
  chainBody: { color: colors.textMuted, fontSize: font.small, marginTop: spacing.xs },
  telemetry: { marginTop: spacing.md, gap: spacing.xs },
  hash: { fontSize: 12, fontFamily: 'monospace', color: colors.textMuted, marginTop: spacing.xs },
  auditCard: { borderColor: colors.border },
  gap: { height: spacing.sm },
  syncButton: { marginTop: spacing.sm },
});
