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
  EMULATOR_SERVER_URL,
  USB_SERVER_URL,
  isValidServerUrl,
  normalizeServerBaseUrl,
  type AuthSession,
} from '../auth';
import { PdfExport } from '../native/PdfExport';
import type { ServerQueueState } from '../serverQueue';
import {
  clearAllLocalRecords,
  loadAsrEngineMode,
  loadHistoryLockEnabled,
  loadProfile,
  saveAsrEngineMode,
  saveHistoryLockEnabled,
  saveProfile,
} from '../storage';
import type { AsrEngineMode } from '../types';
import Button from '../components/Button';
import Card from '../components/Card';
import StatusBadge from '../components/StatusBadge';
import { colors, font, radius, spacing } from '../theme';

type Props = {
  authSession: AuthSession | null;
  queueState: ServerQueueState;
  pendingDraftCount: number;
  serverBaseUrl: string;
  isOnline: boolean | null;
  syncing: boolean;
  onSyncNow: () => void;
  onSaveServerBaseUrl: (url: string) => void;
  onRequestSignIn: () => void;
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
  authSession,
  queueState,
  pendingDraftCount,
  serverBaseUrl,
  isOnline,
  syncing,
  onSyncNow,
  onSaveServerBaseUrl,
  onRequestSignIn,
  onSignOut,
  onStatusRefresh,
}: Props) {
  const [clinicianName, setClinicianName] = useState(
    authSession?.user.fullName || 'Field Paramedic',
  );
  const [unitCallSign, setUnitCallSign] = useState(
    authSession?.user.unitCallSign || 'Medic 1',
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
  }, [loadSettings, authSession?.user.id, authSession?.user.fullName, authSession?.user.unitCallSign]);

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

  const handleSignOutPress = () => {
    const unsyncedTotal = queueState.pending.length + pendingDraftCount;
    if (unsyncedTotal > 0) {
      Alert.alert(
        'Unsynced records waiting',
        `${unsyncedTotal} record${
          unsyncedTotal === 1 ? ' is' : 's are'
        } still waiting on this phone. They will stay saved locally, but will not sync until you sign in again.`,
        [
          { text: 'Cancel', style: 'cancel' },
          { text: 'Sign Out', style: 'destructive', onPress: onSignOut },
        ],
      );
      return;
    }
    Alert.alert(
      'Sign out?',
      'You will need an internet connection to sign in again later.',
      [
        { text: 'Cancel', style: 'cancel' },
        { text: 'Sign Out', style: 'destructive', onPress: onSignOut },
      ],
    );
  };

  const handleSaveServerUrl = () => {
    const normalized = normalizeServerBaseUrl(serverDraft);
    if (!normalized || !isValidServerUrl(normalized)) {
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
            await onStatusRefresh();
            Alert.alert('Cleared', 'All saved records were removed from this phone.');
          },
        },
      ],
    );
  };

  const knownOnline = isOnline === true;
  const hasServerUrl = normalizeServerBaseUrl(serverBaseUrl).length > 0;
  const pendingCount = queueState.pending.length;
  const pendingCopy =
    pendingCount === 0
      ? 'All records synced'
      : `${pendingCount} record${pendingCount === 1 ? '' : 's'} waiting to sync`;
  const sessionExpired = Boolean(authSession?.authExpired);

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={styles.title}>Profile</Text>

        {authSession ? (
          <Card style={sessionExpired ? styles.accountExpired : undefined}>
            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>{authSession.user.fullName}</Text>
              <StatusBadge
                label={sessionExpired ? 'Sign In Needed' : authSession.user.unitCallSign}
                tone={sessionExpired ? 'warning' : 'success'}
              />
            </View>
            <Text style={styles.bodyText}>{authSession.user.email}</Text>
            {sessionExpired ? (
              <>
                <Text style={styles.expiredText}>
                  Your session expired. Sign in again to keep syncing records.
                </Text>
                <View style={styles.gap} />
                <Button title="Sign In Again" onPress={onRequestSignIn} />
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
        ) : null}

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
          <Text style={styles.fieldLabel}>Unit / Call Sign</Text>
          <TextInput
            style={styles.input}
            value={unitCallSign}
            onChangeText={setUnitCallSign}
            placeholder="e.g. Medic 12"
            placeholderTextColor={colors.textMuted}
            accessibilityLabel="Unit or call sign"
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
          <Text style={styles.bodyText}>
            Last synced: {formatLastSynced(queueState.lastSyncedAt)}
          </Text>
          {!hasServerUrl ? (
            <Text style={styles.hintText}>
              Add a hospital server URL in Advanced below to enable sync.
            </Text>
          ) : null}
          <View style={styles.gap} />
          <Button
            title={
              syncing
                ? 'Syncing…'
                : sessionExpired
                ? 'Sign In to Sync'
                : pendingCount === 0
                ? 'Up to Date'
                : !knownOnline
                ? 'Waiting for Connection'
                : 'Sync Now'
            }
            loading={syncing}
            disabled={
              syncing || (!sessionExpired && (pendingCount === 0 || !knownOnline || !hasServerUrl))
            }
            onPress={sessionExpired ? onRequestSignIn : onSyncNow}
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
                    setServerDraft(EMULATOR_SERVER_URL);
                    onSaveServerBaseUrl(EMULATOR_SERVER_URL);
                  }}
                  accessibilityRole="button">
                  <Text style={styles.presetText}>Emulator</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={styles.presetChip}
                  onPress={() => {
                    setServerDraft(USB_SERVER_URL);
                    onSaveServerBaseUrl(USB_SERVER_URL);
                  }}
                  accessibilityRole="button">
                  <Text style={styles.presetText}>USB</Text>
                </TouchableOpacity>
              </View>
              <TextInput
                style={styles.input}
                value={serverDraft}
                onChangeText={setServerDraft}
                placeholder="https://hospital.example"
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
                    disabled={normalizeServerBaseUrl(serverDraft) === normalizeServerBaseUrl(serverBaseUrl)}
                    onPress={handleSaveServerUrl}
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
  accountExpired: { borderColor: colors.warning },
  expiredText: { fontSize: font.small, color: colors.warning, fontWeight: '700', marginTop: spacing.sm, lineHeight: 19 },
  syncOnline: { borderColor: colors.success },
  syncOffline: { borderColor: colors.warning },
  syncCount: { fontSize: font.title, fontWeight: '900', color: colors.text, marginTop: spacing.xs },
  bodyText: { fontSize: font.small, color: colors.textMuted, marginTop: spacing.xs },
  hintText: { fontSize: font.small, color: colors.textMuted, marginTop: spacing.xs, lineHeight: 19 },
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
