import React, { useCallback, useEffect, useState } from 'react';
import {
  Alert,
  KeyboardAvoidingView,
  Modal,
  Platform,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import {
  saveParamedicAccess,
  type ParamedicAccessState,
} from '../../auth/services/paramedicAccess';
import type { SyncOutboxSnapshot } from '../../sync/services/syncOutbox';
import { PdfExport } from '../../../core/native/PdfExport';
import {
  loadHistoryLockEnabled,
  loadProfile,
  saveHistoryLockEnabled,
  saveProfile,
} from '../../../core/storage/storage';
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

function getInitials(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter(part => part.length > 0 && !/^(dr|mr|mrs|ms|emt)\.?$/i.test(part));
  if (parts.length === 0) {
    return '';
  }
  if (parts.length === 1) {
    return parts[0].slice(0, 2).toUpperCase();
  }
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function EditIcon() {
  return (
    <View style={styles.editIcon} importantForAccessibility="no-hide-descendants">
      <View style={styles.editPencilWrap}>
        <View style={styles.editTip} />
        <View style={styles.editShaft} />
      </View>
      <View style={styles.editBaseline} />
    </View>
  );
}

function LogoutIcon() {
  return (
    <View style={styles.logoutIcon} importantForAccessibility="no-hide-descendants">
      <View style={styles.logoutDoor} />
      <View style={styles.logoutArrow}>
        <View style={styles.logoutShaft} />
        <View style={styles.logoutChevron} />
      </View>
    </View>
  );
}

export default function ProfileScreen({
  accessState,
  outboxSnapshot,
  pendingDraftCount,
  onOpenAccessScreen,
  onSignOut,
}: Props) {
  const [clinicianName, setClinicianName] = useState(
    accessState.name || 'Field Paramedic',
  );
  const [unitCallSign, setUnitCallSign] = useState(
    accessState.hospital || 'Medic 1',
  );
  const [savedOverride, setSavedOverride] = useState<{
    name: string;
    hospital: string;
  } | null>(null);
  const [editModalVisible, setEditModalVisible] = useState(false);
  const [editNameDraft, setEditNameDraft] = useState('');
  const [editUnitDraft, setEditUnitDraft] = useState('');
  const [editError, setEditError] = useState<string | null>(null);
  const [savingProfile, setSavingProfile] = useState(false);
  const [historyLock, setHistoryLock] = useState(false);

  useEffect(() => {
    setSavedOverride(null);
  }, [accessState.deviceId, accessState.name, accessState.hospital]);

  const loadSettings = useCallback(async () => {
    const [profile, lockOn] = await Promise.all([
      loadProfile(),
      loadHistoryLockEnabled(),
    ]);
    setClinicianName(profile.clinicianName);
    setUnitCallSign(profile.unitCallSign);
    setHistoryLock(lockOn);
  }, []);

  useEffect(() => {
    loadSettings().catch(() => {});
  }, [loadSettings, accessState.name, accessState.hospital]);

  const displayName = (
    savedOverride?.name ||
    accessState.name ||
    clinicianName ||
    'Field Paramedic'
  ).trim();
  const assignedUnit = (
    savedOverride?.hospital ||
    accessState.hospital ||
    unitCallSign
  ).trim();

  const handleOpenEditProfile = () => {
    setEditNameDraft(displayName);
    setEditUnitDraft(assignedUnit);
    setEditError(null);
    setEditModalVisible(true);
  };

  const handleCloseEditProfile = () => {
    if (savingProfile) {
      return;
    }
    setEditModalVisible(false);
    setEditError(null);
  };

  const handleSaveProfile = async () => {
    const nextName = editNameDraft.trim();
    const nextHospital = editUnitDraft.trim();
    if (nextName.length < 2) {
      setEditError('Enter your full name (at least 2 characters).');
      return;
    }
    if (nextHospital.length < 2) {
      setEditError('Enter your assigned hospital or unit.');
      return;
    }
    setSavingProfile(true);
    setEditError(null);
    try {
      const saved = await saveProfile({
        clinicianName: nextName,
        unitCallSign: nextHospital,
      });
      await saveParamedicAccess({
        ...accessState,
        name: saved.clinicianName,
        hospital: saved.unitCallSign,
      });
      setClinicianName(saved.clinicianName);
      setUnitCallSign(saved.unitCallSign);
      setSavedOverride({
        name: saved.clinicianName,
        hospital: saved.unitCallSign,
      });
      setEditModalVisible(false);
    } catch (e) {
      setEditError(`Could not save profile changes. ${String(e)}`);
    } finally {
      setSavingProfile(false);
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

  const isRevoked = accessState.status === 'REVOKED';
  const avatarInitials = getInitials(displayName);

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={styles.title}>Profile</Text>

        <View style={[styles.profileCard, isRevoked && styles.accountWarning]}>
          <View
            style={styles.avatarRing}
            importantForAccessibility="no-hide-descendants">
            <View style={styles.avatarCircle}>
              {avatarInitials ? (
                <Text style={styles.avatarInitials}>{avatarInitials}</Text>
              ) : (
                <View style={styles.avatarGlyph}>
                  <View style={styles.avatarHead} />
                  <View style={styles.avatarBody} />
                </View>
              )}
            </View>
          </View>

          <Text style={styles.profileName}>{displayName}</Text>

          {assignedUnit ? (
            <Text style={styles.profileUnit}>{assignedUnit}</Text>
          ) : null}

          {isRevoked ? (
            <View style={styles.revokedSection}>
              <StatusBadge label="Revoked" tone="danger" />
              <Text style={styles.revokedWarningText}>
                Hospital access was revoked. Your saved records are safe on this phone.
              </Text>
              <View style={styles.revokedActionWrap}>
                <Button title="Request Access" onPress={onOpenAccessScreen} />
              </View>
            </View>
          ) : null}

          <View style={styles.heroActions}>
            <TouchableOpacity
              style={styles.editProfileButton}
              onPress={handleOpenEditProfile}
              activeOpacity={0.78}
              accessibilityRole="button"
              accessibilityLabel="Edit Profile"
              testID="profile-edit-button">
              <EditIcon />
              <Text style={styles.editProfileText}>Edit Profile</Text>
            </TouchableOpacity>

            <TouchableOpacity
              style={styles.signOutButton}
              onPress={handleSignOutPress}
              activeOpacity={0.78}
              accessibilityRole="button"
              accessibilityLabel="Sign Out"
              testID="profile-sign-out-button">
              <LogoutIcon />
              <Text style={styles.signOutText}>Sign Out</Text>
            </TouchableOpacity>
          </View>
        </View>

        <Card>
          <Text style={styles.securityTitle}>Enable Security</Text>
          <View style={styles.securityRow}>
            <View style={styles.securityCopy}>
              <Text style={styles.securityLabel}>App Lock</Text>
              <Text style={styles.securityHint}>
                Require PIN, pattern, or biometric to view patients
              </Text>
            </View>
            <Switch
              value={historyLock}
              onValueChange={handleToggleHistoryLock}
              trackColor={{ false: colors.border, true: colors.primary }}
              thumbColor="#FFFFFF"
              ios_backgroundColor={colors.border}
              accessibilityRole="switch"
              accessibilityLabel="App Lock"
              accessibilityState={{ checked: historyLock }}
              testID="profile-app-lock-switch"
            />
          </View>
        </Card>
      </ScrollView>

      <Modal
        visible={editModalVisible}
        transparent
        animationType="fade"
        onRequestClose={handleCloseEditProfile}>
        <KeyboardAvoidingView
          style={styles.modalBackdrop}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={styles.modalCard} testID="edit-profile-modal">
            <Text style={styles.modalTitle}>Edit Profile</Text>
            <Text style={styles.modalSubtitle}>
              Update your name and assigned hospital unit.
            </Text>

            <Text style={styles.fieldLabel}>Full Name</Text>
            <TextInput
              style={styles.input}
              value={editNameDraft}
              onChangeText={text => {
                setEditNameDraft(text);
                if (editError) {
                  setEditError(null);
                }
              }}
              placeholder="e.g. Jordan Alvarez"
              placeholderTextColor={colors.textMuted}
              autoCapitalize="words"
              editable={!savingProfile}
              accessibilityLabel="Paramedic full name"
              testID="edit-profile-name-input"
            />

            <Text style={styles.fieldLabel}>Hospital / Unit</Text>
            <TextInput
              style={styles.input}
              value={editUnitDraft}
              onChangeText={text => {
                setEditUnitDraft(text);
                if (editError) {
                  setEditError(null);
                }
              }}
              placeholder="e.g. City General Hospital"
              placeholderTextColor={colors.textMuted}
              autoCapitalize="words"
              editable={!savingProfile}
              accessibilityLabel="Hospital or unit"
              testID="edit-profile-unit-input"
            />

            {editError ? (
              <Text style={styles.modalError} testID="edit-profile-error">
                {editError}
              </Text>
            ) : null}

            <View style={styles.modalActions}>
              <View style={styles.halfBtn}>
                <Button
                  title="Cancel"
                  variant="outline"
                  compact
                  disabled={savingProfile}
                  onPress={handleCloseEditProfile}
                  testID="edit-profile-cancel-button"
                />
              </View>
              <View style={styles.halfBtn}>
                <Button
                  title="Save Changes"
                  compact
                  loading={savingProfile}
                  onPress={handleSaveProfile}
                  testID="edit-profile-save-button"
                />
              </View>
            </View>
          </View>
        </KeyboardAvoidingView>
      </Modal>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.md, paddingBottom: spacing.xl },
  title: { fontSize: font.heading, lineHeight: 34, fontWeight: '900', color: colors.text, marginBottom: spacing.md },
  profileCard: {
    width: '100%',
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1.5,
    borderColor: colors.border,
    paddingVertical: spacing.xl,
    paddingHorizontal: spacing.lg,
    marginBottom: spacing.md,
    alignItems: 'center',
  },
  avatarRing: {
    width: 92,
    height: 92,
    borderRadius: radius.round,
    borderWidth: 2,
    borderColor: 'rgba(37, 99, 235, 0.38)',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.md,
  },
  avatarCircle: {
    width: 80,
    height: 80,
    borderRadius: radius.round,
    backgroundColor: colors.surfaceRaised,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  avatarInitials: {
    fontSize: 28,
    lineHeight: 34,
    fontWeight: '800',
    color: colors.text,
    letterSpacing: 1,
  },
  avatarGlyph: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'flex-end',
  },
  avatarHead: {
    width: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: colors.textMuted,
    marginBottom: 4,
  },
  avatarBody: {
    width: 36,
    height: 16,
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    backgroundColor: colors.textMuted,
  },
  profileName: {
    fontSize: font.heading,
    lineHeight: 30,
    fontWeight: '800',
    color: colors.text,
    textAlign: 'center',
    letterSpacing: -0.2,
  },
  profileUnit: {
    fontSize: 15,
    lineHeight: 21,
    fontWeight: '500',
    color: colors.textMuted,
    textAlign: 'center',
    marginTop: spacing.xs,
  },
  revokedSection: {
    width: '100%',
    alignItems: 'center',
    marginTop: spacing.md,
  },
  revokedWarningText: {
    fontSize: font.small,
    color: '#FCA5A5',
    fontWeight: '600',
    textAlign: 'center',
    marginTop: spacing.sm,
    lineHeight: 19,
  },
  revokedActionWrap: {
    width: '100%',
    marginTop: spacing.md,
  },
  heroActions: {
    marginTop: spacing.lg,
    width: '100%',
    maxWidth: 260,
    gap: spacing.sm,
  },
  editProfileButton: {
    width: '100%',
    minHeight: 48,
    paddingVertical: 12,
    paddingHorizontal: spacing.lg,
    borderRadius: radius.lg,
    borderWidth: 1.5,
    borderColor: colors.border,
    backgroundColor: colors.surfaceRaised,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
  },
  editProfileText: {
    fontSize: font.body,
    lineHeight: 20,
    fontWeight: '700',
    color: colors.text,
    letterSpacing: 0.2,
  },
  editIcon: {
    width: 16,
    height: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  editPencilWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 2,
    transform: [{ rotate: '-45deg' }],
  },
  editTip: {
    width: 0,
    height: 0,
    borderTopWidth: 2.5,
    borderBottomWidth: 2.5,
    borderRightWidth: 3.5,
    borderTopColor: 'transparent',
    borderBottomColor: 'transparent',
    borderRightColor: colors.text,
  },
  editShaft: {
    width: 9,
    height: 5,
    borderWidth: 1.5,
    borderLeftWidth: 0,
    borderColor: colors.text,
    borderTopRightRadius: 1.5,
    borderBottomRightRadius: 1.5,
  },
  editBaseline: {
    position: 'absolute',
    bottom: 1,
    width: 14,
    height: 1.5,
    borderRadius: 1,
    backgroundColor: colors.text,
  },
  signOutButton: {
    width: '100%',
    minHeight: 48,
    paddingVertical: 12,
    paddingHorizontal: spacing.lg,
    borderRadius: radius.lg,
    borderWidth: 1.5,
    borderColor: 'rgba(220, 38, 38, 0.45)',
    backgroundColor: colors.dangerBg,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
  },
  signOutText: {
    fontSize: font.body,
    lineHeight: 20,
    fontWeight: '700',
    color: '#FCA5A5',
    letterSpacing: 0.2,
  },
  logoutIcon: {
    width: 18,
    height: 18,
    justifyContent: 'center',
  },
  logoutDoor: {
    width: 9,
    height: 16,
    borderWidth: 1.8,
    borderRightWidth: 0,
    borderColor: '#FCA5A5',
    borderTopLeftRadius: 3,
    borderBottomLeftRadius: 3,
  },
  logoutArrow: {
    position: 'absolute',
    left: 5,
    width: 12,
    height: 12,
    justifyContent: 'center',
  },
  logoutShaft: {
    width: 10,
    height: 1.8,
    backgroundColor: '#FCA5A5',
    borderRadius: 1,
  },
  logoutChevron: {
    position: 'absolute',
    right: 1.5,
    width: 6,
    height: 6,
    borderTopWidth: 1.8,
    borderRightWidth: 1.8,
    borderColor: '#FCA5A5',
    borderTopRightRadius: 1,
    transform: [{ rotate: '45deg' }],
  },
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
  securityTitle: {
    fontSize: font.body,
    lineHeight: 22,
    fontWeight: '800',
    color: colors.text,
    marginBottom: spacing.sm,
  },
  securityRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.md,
  },
  securityCopy: { flex: 1 },
  securityLabel: {
    fontSize: font.body,
    lineHeight: 22,
    fontWeight: '700',
    color: colors.text,
  },
  securityHint: {
    fontSize: font.small,
    lineHeight: 18,
    color: colors.textMuted,
    marginTop: 2,
  },
  halfBtn: { flex: 1 },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.72)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: spacing.md,
  },
  modalCard: {
    width: '100%',
    maxWidth: 400,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1.5,
    borderColor: colors.border,
    padding: spacing.lg,
  },
  modalTitle: {
    fontSize: font.title,
    lineHeight: 26,
    fontWeight: '800',
    color: colors.text,
  },
  modalSubtitle: {
    fontSize: font.small,
    lineHeight: 19,
    color: colors.textMuted,
    marginTop: spacing.xs,
  },
  modalError: {
    fontSize: font.small,
    fontWeight: '700',
    color: '#FCA5A5',
    marginTop: spacing.sm,
  },
  modalActions: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginTop: spacing.lg,
  },
});
