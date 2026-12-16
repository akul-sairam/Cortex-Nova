import React, { useCallback, useEffect, useState } from 'react';
import {
  ScrollView,
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  Alert,
} from 'react-native';
import {
  checkBackend,
  extractNote,
  getBaseUrl,
  setBaseUrl,
  verifyAuditLedger,
} from '../api';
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
  health: HealthStatus | null;
  pendingCount: number;
  onStatusRefresh: () => Promise<void>;
};

export default function ProfileScreen({ health, pendingCount, onStatusRefresh }: Props) {
  const [clinicianName, setClinicianName] = useState('Field Paramedic');
  const [unitCallSign, setUnitCallSign] = useState('Medic 1');
  const [serverUrl, setServerUrl] = useState('http://10.0.2.2:8000');
  const [testing, setTesting] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [ledgerCheck, setLedgerCheck] = useState<LedgerVerifyResult | null>(null);

  const loadSettings = useCallback(async () => {
    const [profile, url] = await Promise.all([loadProfile(), getBaseUrl()]);
    setClinicianName(profile.clinicianName);
    setUnitCallSign(profile.unitCallSign);
    setServerUrl(url);
  }, []);

  useEffect(() => {
    loadSettings();
  }, [loadSettings]);

  const handleSaveProfile = async () => {
    const saved = await saveProfile({ clinicianName, unitCallSign });
    setClinicianName(saved.clinicianName);
    setUnitCallSign(saved.unitCallSign);
    Alert.alert('Saved', `Updated ${saved.clinicianName} (${saved.unitCallSign}).`);
  };

  const handleTestServer = async (override?: string) => {
    setTesting(true);
    try {
      const target = await setBaseUrl(override || serverUrl);
      setServerUrl(target);
      const res = await checkBackend(target);
      await onStatusRefresh();
      if (!res) {
        Alert.alert('Offline', `Could not reach ${target}. Check that edge_server is running.`);
      }
    } finally {
      setTesting(false);
    }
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

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      <Card>
        <Text style={styles.sectionTitle}>Clinician & Unit Profile</Text>
        <Text style={styles.fieldLabel}>Clinician Name</Text>
        <TextInput
          style={styles.input}
          value={clinicianName}
          onChangeText={setClinicianName}
          placeholder="e.g. A. Rivera"
          placeholderTextColor={colors.textMuted}
        />
        <Text style={styles.fieldLabel}>Unit / Call Sign</Text>
        <TextInput
          style={styles.input}
          value={unitCallSign}
          onChangeText={setUnitCallSign}
          placeholder="e.g. Medic 12"
          placeholderTextColor={colors.textMuted}
        />
        <View style={styles.gap} />
        <Button title="Save Profile" onPress={handleSaveProfile} />
      </Card>

      <Card>
        <View style={styles.rowBetween}>
          <Text style={styles.sectionTitle}>Offline Edge Server</Text>
          <StatusBadge
            label={health ? 'Connected' : 'Disconnected'}
            tone={health ? 'success' : 'danger'}
          />
        </View>

        <Text style={styles.fieldLabel}>Edge Server URL</Text>
        <TextInput
          style={styles.input}
          value={serverUrl}
          onChangeText={setServerUrl}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder="http://10.0.2.2:8000"
          placeholderTextColor={colors.textMuted}
        />

        <View style={styles.presets}>
          <TouchableOpacity
            style={styles.presetChip}
            onPress={() => handleTestServer('http://10.0.2.2:8000')}>
            <Text style={styles.presetText}>Emulator (10.0.2.2)</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={styles.presetChip}
            onPress={() => handleTestServer('http://127.0.0.1:8000')}>
            <Text style={styles.presetText}>ADB USB (127.0.0.1)</Text>
          </TouchableOpacity>
        </View>

        {health ? (
          <View style={styles.telemetry}>
            <Text style={styles.meta}>ASR Model: {health.asr_model} ({health.stt_ready ? 'Ready' : 'Not loaded'})</Text>
            <Text style={styles.meta}>NLP Extractor: {health.nlp_ready ? 'Ready' : 'Unavailable'} (NER: {health.ner_enabled ? 'ON' : 'Rules'})</Text>
            <Text style={styles.meta}>Ledger Blocks: {health.ledger_blocks}</Text>
          </View>
        ) : null}

        <View style={styles.gap} />
        <Button
          title={testing ? 'Testing...' : 'Save & Test Connection'}
          variant="outline"
          disabled={testing}
          onPress={() => handleTestServer()}
        />
      </Card>

      <Card>
        <View style={styles.rowBetween}>
          <Text style={styles.sectionTitle}>Audit Chain & Sync Queue</Text>
          <StatusBadge
            label={pendingCount > 0 ? `${pendingCount} Pending` : 'Queue Clear'}
            tone={pendingCount > 0 ? 'warning' : 'success'}
          />
        </View>

        {ledgerCheck ? (
          <View style={styles.telemetry}>
            <StatusBadge
              label={ledgerCheck.valid ? `Verified (${ledgerCheck.block_count} blocks)` : 'Tamper Detected'}
              tone={ledgerCheck.valid ? 'success' : 'danger'}
            />
            <Text style={styles.hash}>Head: {ledgerCheck.head_hash}</Text>
            {ledgerCheck.reason ? <Text style={styles.err}>{ledgerCheck.reason}</Text> : null}
          </View>
        ) : null}

        <View style={styles.gap} />
        <Button
          title={verifying ? 'Verifying...' : 'Verify SHA-256 Audit Chain'}
          variant="outline"
          disabled={verifying}
          onPress={handleVerifyLedger}
        />
        {pendingCount > 0 ? (
          <>
            <View style={styles.gap} />
            <Button
              title={syncing ? 'Syncing...' : `Sync ${pendingCount} Offline Draft(s)`}
              disabled={syncing}
              onPress={handleSyncPending}
            />
          </>
        ) : null}
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.lg },
  sectionTitle: { fontSize: font.title, fontWeight: '700', color: colors.text },
  rowBetween: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: spacing.sm },
  fieldLabel: { fontSize: font.small, fontWeight: '600', color: colors.textMuted, marginTop: spacing.sm, marginBottom: spacing.xs },
  input: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    backgroundColor: colors.background,
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    fontSize: font.body,
    color: colors.text,
  },
  presets: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm },
  presetChip: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 6,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.primary,
    backgroundColor: '#EBF2FF',
  },
  presetText: { fontSize: 12, fontWeight: '700', color: colors.primary },
  telemetry: { marginTop: spacing.md, gap: 4 },
  meta: { fontSize: font.small, color: colors.text },
  hash: { fontSize: 12, fontFamily: 'monospace', color: colors.textMuted, marginTop: spacing.xs },
  err: { fontSize: font.small, color: colors.danger, marginTop: spacing.xs },
  gap: { height: spacing.sm },
});
