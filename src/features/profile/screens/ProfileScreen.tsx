import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import {
  DEFAULT_SERVER_API_BASE_URL,
  EMULATOR_API_BASE_URL,
  USB_API_BASE_URL,
  isValidApiBaseUrl,
  normalizeApiBaseUrl,
} from '../../../core/config/hospitalConfig';
import type { ParamedicAccessState } from '../../auth/services/paramedicAccess';
import { clearSyncOutbox, type SyncOutboxSnapshot } from '../../sync/services/syncOutbox';
import { PdfExport } from '../../../core/native/PdfExport';
import {
  clearAllLocalRecords,
  loadAsrEngineMode,
  loadHistoryLockEnabled,
  loadProfile,
  saveAsrEngineMode,
  saveHistoryLockEnabled,
  saveProfile,
} from '../../../core/storage/storage';
import type { AsrEngineMode } from '../../../core/types/types';
import Button from '../../../shared/components/Button';
import Card from '../../../shared/components/Card';
import StatusBadge from '../../../shared/components/StatusBadge';
import { colors, font, radius, spacing } from '../../../core/theme/theme';

type Props = {
  accessState: ParamedicAccessState;
  outboxSnapshot: SyncOutboxSnapshot;
  pendingDraftCount: number;
  serverBaseUrl: string;
  isOnline: boolean | null;
  syncing: boolean;
  onSyncNow: () => void;
  onSaveServerBaseUrl: (url: string) => void;
  onOpenAccessScreen: () => void;
  onSignOut: () => void;
  onStatusRefresh: () => Promise<void>;
};

function formatLastSynced(iso: string | null): string {
  if (!iso) {
    return 'Not yet synced';
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return iso;
  }
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function ProfileScreen({
  accessState,
  outboxSnapshot,
  pendingDraftCount,
  serverBaseUrl,
  isOnline,
  syncing,
  onSyncNow,
  onSaveServerBaseUrl,
  onOpenAccessScreen,
  onSignOut,
  onStatusRefresh,
}: Props) {
  const [clinicianName, setClinicianName] = useState(
    accessState.name || 'Field Paramedic',
  );
  const [unitCallSign, setUnitCallSign] = useState(
    accessState.hospital || 'Medic 1',
  );
  const [voiceMode, setVoiceMode] = useState<'STANDARD' | 'HIGH'>('HIGH');
  const [historyLock, setHistoryLock] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [serverDraft, setServerDraft] = useState(serverBaseUrl);

  useEffect(() => {
    setServerDraft(serverBaseUrl);
  }, [serverBaseUrl]);

  const loadSettings = useCallback(async () => {
    const [profile, lockOn, savedEngine] = await Promise.all([
      loadProfile(),
      loadHistoryLockEnabled(),
      loadAsrEngineMode(),
    ]);
    setClinicianName(profile.clinicianName);
    setUnitCallSign(profile.unitCallSign);
    setHistoryLock(lockOn);
    setVoiceMode(savedEngine === 'MEDASR' ? 'STANDARD' : 'HIGH');
  }, []);

  useEffect(() => {
    loadSettings().catch(() => {});
  }, [loadSettings, accessState.name, accessState.hospital]);

  const handleSaveProfile = async () => {
    try {
      const saved = await saveProfile({ clinicianName, unitCallSign });
      setClinicianName(saved.clinicianName);
      setUnitCallSign(saved.unitCallSign);
      Alert.alert('Saved', `${saved.clinicianName} (${saved.unitCallSign})`);
    } catch (e) {
      Alert.alert('Could not save', String(e));
    }
  };

  const handleSelectVoiceMode = async (next: 'STANDARD' | 'HIGH') => {
    setVoiceMode(next);
    const engine: AsrEngineMode = next === 'STANDARD' ? 'MEDASR' : 'AUTO';
    try {
      await saveAsrEngineMode(engine);
    } catch {
      Alert.alert('Could not update voice mode', 'Please try again.');
    }
  };

  const handleToggleHistoryLock = async () => {
    const next = !historyLock;
    if (next) {
      const ok = await PdfExport.confirmDeviceCredential(
        'Lock Patients',
        'Verify your PIN, pattern, or biometric to require unlock when viewing saved patients.',
      ).catch(() => false);
      if (!ok) {
        return;
      }
    }
    setHistoryLock(next);
    await saveHistoryLockEnabled(next);
  };

  const unsyncedOutboxTotal =
    outboxSnapshot.activePendingCount +
    outboxSnapshot.pausedAuthCount +
    outboxSnapshot.conflictCount +
    outboxSnapshot.failedSchemaCount;
  const unsyncedTotal = unsyncedOutboxTotal + pendingDraftCount;

  const handleSignOutPress = () => {
    if (unsyncedTotal > 0) {
      Alert.alert(
        'Unsynced records waiting',
        `${unsyncedTotal} record${
          unsyncedTotal === 1 ? ' is' : 's are'
        } still waiting on this phone. They will stay saved locally, but will not sync until access is approved again.`,
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Sign Out', style: 'destructive', onPress: onSignOut },
        ],
      );
      return;
    }
    Alert.alert(
      'Sign out?',
      'You will need hospital approval to reconnect this device later.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Sign Out', style: 'destructive', onPress: onSignOut },
      ],
    );
  };

  const handleSaveServerUrl = () => {
    const normalized = normalizeApiBaseUrl(serverDraft);
    if (!normalized || !isValidApiBaseUrl(normalized)) {
      Alert.alert('Invalid URL', 'Enter a server address starting with http:// or https://');
      return;
    }
    setServerDraft(normalized);
    onSaveServerBaseUrl(normalized);
    Alert.alert('Saved', `Server address updated to ${normalized}`);
  };

  const handleClearLocal = () => {
    Alert.alert(
      'Clear saved records?',
      'This permanently deletes all saved patient handovers and drafts from this phone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Clear All',
          style: 'destructive',
          onPress: async () => {
            await clearAllLocalRecords();
            await clearSyncOutbox();
            await onStatusRefresh();
            Alert.alert('Cleared', 'All saved records were removed from this phone.');
          },
        },
      ],
    );
  };

  const knownOnline = isOnline === true;
  const isRevoked = accessState.status === 'REVOKED';
  const pendingCount =
    outboxSnapshot.activePendingCount + outboxSnapshot.pausedAuthCount;
  const pendingCopy =
    pendingCount === 0
      ? 'All records synced'
      : `${pendingCount} record${pendingCount === 1 ? '' : 's'} waiting to sync`;

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={styles.title}>Profile</Text>

        <Card style={isRevoked ? styles.accountWarning : undefined}>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>{accessState.name || clinicianName}</Text>
            <StatusBadge
              label={isRevoked ? 'Revoked' : 'Approved'}
              tone={isRevoked ? 'danger' : 'success'}
            />
          </View>
          {accessState.email ? (
            <Text style={styles.bodyText}>{accessState.email}</Text>
          ) : null}
          {accessState.hospital ? (
            <Text style={styles.bodyText}>{accessState.hospital}</Text>
          ) : null}
          {isRevoked ? (
            <>
              <Text style={styles.warningText}>
                Hospital access was revoked. Your saved records are safe on this phone.
              </Text>
              <View style={styles.gap} />
              <Button title="Request Access" onPress={onOpenAccessScreen} />
            </>
          ) : null}
          <View style={styles.gap} />
          <Button
            title="Sign Out"
            variant="outline"
            onPress={handleSignOutPress}
            testID="profile-sign-out-button"
          />
        </Card>

        <Card>
          <Text style={styles.sectionTitle}>Paramedic &amp; Unit</Text>
          <Text style={styles.fieldLabel}>Paramedic Name</Text>
          <TextInput
            style={styles.input}
            value={clinicianName}
            onChangeText={setClinicianName}
            placeholder="e.g. A. Rivera"
            placeholderTextColor={colors.textMuted}
            accessibilityLabel="Paramedic name"
          />
          <Text style={styles.fieldLabel}>Unit / Hospital</Text>
          <TextInput
            style={styles.input}
            value={unitCallSign}
            onChangeText={setUnitCallSign}
            placeholder="e.g. City General Hospital"
            placeholderTextColor={colors.textMuted}
            accessibilityLabel="Unit or hospital"
          />
          <View style={styles.gap} />
          <Button title="Save Profile" onPress={handleSaveProfile} />
        </Card>

        <Card style={knownOnline ? styles.syncOnline : styles.syncOffline}>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>Hospital Sync</Text>
            <StatusBadge
              label={knownOnline ? 'Online' : 'Offline'}
              tone={knownOnline ? 'success' : 'warning'}
            />
          </View>
          <Text style={styles.syncCount}>{pendingCopy}</Text>
          {outboxSnapshot.conflictCount > 0 ? (
            <Text style={styles.issueText}>
              {outboxSnapshot.conflictCount} record{outboxSnapshot.conflictCount === 1 ? '' : 's'} with conflict — open Patients to submit as amendment.
            </Text>
          ) : null}
          {outboxSnapshot.failedSchemaCount > 0 ? (
            <Text style={styles.issueText}>
              {outboxSnapshot.failedSchemaCount} record{outboxSnapshot.failedSchemaCount === 1 ? '' : 's'} need review before sending.
            </Text>
          ) : null}
          <Text style={styles.bodyText}>
            Last synced: {formatLastSynced(outboxSnapshot.lastSyncedAt)}
          </Text>
          <View style={styles.gap} />
          <Button
            title={
              syncing
                ? 'Syncing…'
                : isRevoked
                ? 'Request Access to Sync'
                : pendingCount === 0
                ? 'Up to Date'
                : !knownOnline
                ? 'Waiting for Connection'
                : 'Sync Now'
            }
            loading={syncing}
            disabled={syncing || (!isRevoked && (pendingCount === 0 || !knownOnline))}
            onPress={isRevoked ? onOpenAccessScreen : onSyncNow}
          />
        </Card>

        <Card>
          <Text style={styles.sectionTitle}>Voice Mode</Text>
          <View style={styles.modeRow}>
            <TouchableOpacity
              style={[styles.modeChip, voiceMode === 'STANDARD' && styles.modeChipActive]}
              onPress={() => handleSelectVoiceMode('STANDARD')}
              accessibilityRole="button"
              accessibilityState={{ selected: voiceMode === 'STANDARD' }}>
              <Text style={[styles.modeText, voiceMode === 'STANDARD' && styles.modeTextActive]}>
                Standard (Fast)
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.modeChip, voiceMode === 'HIGH' && styles.modeChipActive]}
              onPress={() => handleSelectVoiceMode('HIGH')}
              accessibilityRole="button"
              accessibilityState={{ selected: voiceMode === 'HIGH' }}>
              <Text style={[styles.modeText, voiceMode === 'HIGH' && styles.modeTextActive]}>
                High Accuracy
              </Text>
            </TouchableOpacity>
          </View>
        </Card>

        <Card>
          <TouchableOpacity
            style={styles.advancedToggle}
            onPress={() => setShowAdvanced(v => !v)}
            accessibilityRole="button"
            accessibilityState={{ expanded: showAdvanced }}>
            <Text style={styles.advancedTitle}>Advanced</Text>
            <Text style={styles.advancedAction}>{showAdvanced ? 'Hide' : 'Show'}</Text>
          </TouchableOpacity>
          {showAdvanced ? (
            <View style={styles.advancedBody}>
              <Text style={styles.fieldLabel}>Server Address</Text>
              <View style={styles.presetRow}>
                <TouchableOpacity
                  style={styles.presetChip}
                  onPress={() => {
                    setServerDraft(EMULATOR_API_BASE_URL);
                    onSaveServerBaseUrl(EMULATOR_API_BASE_URL);
                  }}
                  accessibilityRole="button">
                  <Text style={styles.presetText}>Emulator</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.presetChip}
                  onPress={() => {
                    setServerDraft(USB_API_BASE_URL);
                    onSaveServerBaseUrl(USB_API_BASE_URL);
                  }}
                  accessibilityRole="button">
                  <Text style={styles.presetText}>USB</Text>
                </TouchableOpacity>
              </View>
              <TextInput
                style={styles.input}
                value={serverDraft}
                onChangeText={setServerDraft}
                placeholder="https://hospital.example/api/v1"
                placeholderTextColor={colors.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                accessibilityLabel="Hospital server address"
              />
              <View style={styles.urlActions}>
                <View style={styles.halfBtn}>
                  <Button
                    title="Save Server"
                    variant="secondary"
                    compact
                    disabled={normalizeApiBaseUrl(serverDraft) === normalizeApiBaseUrl(serverBaseUrl)}
                    onPress={handleSaveServerUrl}
                  />
                </View>
                <View style={styles.halfBtn}>
                  <Button
                    title="Reset to Default"
                    variant="outline"
                    compact
                    onPress={() => {
                      setServerDraft(DEFAULT_SERVER_API_BASE_URL);
                      onSaveServerBaseUrl(DEFAULT_SERVER_API_BASE_URL);
                      Alert.alert('Reset', `Server URL reset to ${DEFAULT_SERVER_API_BASE_URL}`);
                    }}
                    testID="profile-reset-server-button"
                  />
                </View>
              </View>
              <View style={styles.gap} />
              <Button
                title={historyLock ? 'App Lock: On' : 'Enable App Lock'}
                variant={historyLock ? 'secondary' : 'outline'}
                onPress={handleToggleHistoryLock}
              />
              <View style={styles.gap} />
              <Button
                title="Clear Saved Records"
                variant="outline"
                onPress={handleClearLocal}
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
  title: { fontSize: font.heading, lineHeight: 34, fontWeight: '900', color: colors.text, marginBottom: spacing.md },
  sectionTitle: { fontSize: font.title, lineHeight: 28, fontWeight: '900', color: colors.text, flexShrink: 1 },
  sectionHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing.sm, marginBottom: spacing.xs },
  fieldLabel: { fontSize: font.small, fontWeight: '800', color: colors.textMuted, marginTop: spacing.md, marginBottom: spacing.xs },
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
  accountWarning: { borderColor: colors.danger },
  warningText: { fontSize: font.small, color: '#FCA5A5', fontWeight: '700', marginTop: spacing.sm, lineHeight: 19 },
  issueText: { fontSize: font.small, color: colors.warning, fontWeight: '700', marginTop: spacing.xs, lineHeight: 19 },
  syncOnline: { borderColor: colors.success },
  syncOffline: { borderColor: colors.warning },
  syncCount: { fontSize: font.title, fontWeight: '900', color: colors.text, marginTop: spacing.xs },
  bodyText: { fontSize: font.small, color: colors.textMuted, marginTop: spacing.xs },
  modeRow: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.md },
  modeChip: {
    flex: 1,
    minHeight: 54,
    paddingHorizontal: spacing.sm,
    borderRadius: radius.sm,
    borderWidth: 1.5,
    borderColor: colors.border,
    backgroundColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modeChipActive: { backgroundColor: colors.primary, borderColor: colors.primary },
  modeText: { color: colors.textMuted, fontSize: font.small, fontWeight: '800', textAlign: 'center' },
  modeTextActive: { color: '#FFFFFF' },
  advancedToggle: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', minHeight: 40 },
  advancedTitle: { fontSize: font.body, fontWeight: '800', color: colors.textMuted },
  advancedAction: { fontSize: font.small, fontWeight: '800', color: colors.primary },
  advancedBody: { marginTop: spacing.xs },
  presetRow: { flexDirection: 'row', gap: spacing.sm, marginBottom: spacing.sm },
  presetChip: {
    flex: 1,
    minHeight: 44,
    borderRadius: radius.sm,
    borderWidth: 1.5,
    borderColor: colors.border,
    backgroundColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
  },
  presetText: { fontSize: font.small, fontWeight: '800', color: colors.textMuted },
  urlActions: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.sm },
  halfBtn: { flex: 1 },
  gap: { height: spacing.md },
});
