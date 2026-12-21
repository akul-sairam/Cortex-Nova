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
import { extractNote, verifyLocalChain } from '../api';
import {
  PdfExport,
  type AsrEngineStatus,
  type LocalStorageStats,
  type SecurityPosture,
} from '../native/PdfExport';
import {
  clearAllLocalRecords,
  exportLocalBackupJson,
  loadAsrEngineMode,
  loadAudioSourceMode,
  loadCustomTerms,
  loadHistory,
  loadHistoryLockEnabled,
  loadProfile,
  replaceLocalDraft,
  saveAsrEngineMode,
  saveAudioSourceMode,
  saveCustomTerms,
  saveHistoryLockEnabled,
  saveMedAsrTermsAccepted,
  saveProfile,
} from '../storage';
import type { AsrEngineMode, AudioSourceMode, LedgerVerifyResult } from '../types';
import Button from '../components/Button';
import Card from '../components/Card';
import StatusBadge from '../components/StatusBadge';
import { colors, font, radius, spacing } from '../theme';

type Props = {
  pendingCount: number;
  onStatusRefresh: () => Promise<void>;
};

export default function ProfileScreen({
  pendingCount,
  onStatusRefresh,
}: Props) {
  const [clinicianName, setClinicianName] = useState('Field Paramedic');
  const [unitCallSign, setUnitCallSign] = useState('Medic 1');
  const [customTermsText, setCustomTermsText] = useState('');
  const [audioSourceMode, setAudioSourceMode] = useState<AudioSourceMode>('VOICE_RECOGNITION');
  const [asrEngineMode, setAsrEngineMode] = useState<AsrEngineMode>('AUTO');
  const [asrStatus, setAsrStatus] = useState<AsrEngineStatus | null>(null);
  const [importingWhisper, setImportingWhisper] = useState(false);
  const [importProgress, setImportProgress] = useState(0);
  const [removingWhisper, setRemovingWhisper] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [sealingDrafts, setSealingDrafts] = useState(false);
  const [localLedgerCheck, setLocalLedgerCheck] = useState<LedgerVerifyResult | null>(null);
  const [storageStats, setStorageStats] = useState<LocalStorageStats | null>(null);
  const [securityPosture, setSecurityPosture] = useState<SecurityPosture | null>(null);
  const [historyLock, setHistoryLock] = useState(false);
  const [licenseModalVisible, setLicenseModalVisible] = useState(false);
  const [licenseFiles, setLicenseFiles] = useState<string[]>([]);
  const [activeLicenseTitle, setActiveLicenseTitle] = useState('');
  const [activeLicenseText, setActiveLicenseText] = useState('');

  const loadSettings = useCallback(async () => {
    const [profile, stats, posture, lockOn, savedTerms, savedAudioSource, savedEngine, engineStatus] = await Promise.all([
      loadProfile(),
      PdfExport.getLocalStorageStats().catch(() => null),
      PdfExport.getSecurityPosture().catch(() => null),
      loadHistoryLockEnabled(),
      loadCustomTerms(),
      loadAudioSourceMode(),
      loadAsrEngineMode(),
      PdfExport.getAsrEngineStatus().catch(() => null),
    ]);
    setClinicianName(profile.clinicianName);
    setUnitCallSign(profile.unitCallSign);
    setStorageStats(stats);
    setSecurityPosture(posture);
    setHistoryLock(lockOn);
    setCustomTermsText(savedTerms.join(', '));
    setAudioSourceMode(savedAudioSource);
    setAsrEngineMode(savedEngine);
    setAsrStatus(engineStatus);
  }, []);

  const handleImportWhisper = async () => {
    if (importingWhisper) {
      return;
    }
    setImportingWhisper(true);
    setImportProgress(0);
    const sub = PdfExport.addWhisperImportProgressListener(evt => {
      setImportProgress(Math.max(0, Math.min(1, evt.fraction)));
    });
    try {
      const result = await PdfExport.importWhisperModel();
      if (!result) {
        return; // User cancelled picker
      }
      const nextStatus = await PdfExport.getAsrEngineStatus().catch(() => null);
      setAsrStatus(nextStatus);
      setAsrEngineMode('AUTO');
      await saveAsrEngineMode('AUTO');
      Alert.alert(
        'Whisper small.en Ready',
        `Imported ${result.modelName} (${(result.modelBytes / 1048576).toFixed(1)} MB)\nSHA-256 verified:\n${result.sha256.slice(0, 16)}…`,
      );
    } catch (e: unknown) {
      Alert.alert(
        'Whisper import failed',
        e instanceof Error ? e.message : String(e),
      );
    } finally {
      sub?.remove();
      setImportingWhisper(false);
      setImportProgress(0);
    }
  };

  const handleRemoveWhisper = () => {
    Alert.alert(
      'Remove Whisper model?',
      'This deletes ggml-small.en-q5_1.bin (~181 MB) from this phone. Cortex Nova will immediately fall back to built-in MedASR INT8.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: async () => {
            setRemovingWhisper(true);
            try {
              const res = await PdfExport.removeWhisperModel();
              const nextStatus = await PdfExport.getAsrEngineStatus().catch(() => null);
              setAsrStatus(nextStatus);
              if (asrEngineMode === 'WHISPER') {
                setAsrEngineMode('AUTO');
                await saveAsrEngineMode('AUTO');
              }
              Alert.alert(
                'Model removed',
                `Freed ${(res.freedBytes / 1048576).toFixed(1)} MB. Active ASR is now MedASR INT8 (Built-in).`,
              );
            } catch (e: unknown) {
              Alert.alert('Remove failed', e instanceof Error ? e.message : String(e));
            } finally {
              setRemovingWhisper(false);
            }
          },
        },
      ],
    );
  };

  const handleSaveVoiceSettings = async () => {
    try {
      const parsed = customTermsText
        .split(/[,\n]+/)
        .map(t => t.trim())
        .filter(Boolean);
      const saved = await saveCustomTerms(parsed);
      setCustomTermsText(saved.join(', '));
      await saveAudioSourceMode(audioSourceMode);
      await saveAsrEngineMode(asrEngineMode);
      Alert.alert(
        'Voice settings saved',
        `Engine: ${asrEngineMode}\nCustom terms: ${saved.length}\nMic source: ${audioSourceMode}`,
      );
    } catch (e) {
      Alert.alert('Could not save voice settings', String(e));
    }
  };

  const handleToggleHistoryLock = async () => {
    const next = !historyLock;
    if (next) {
      const ok = await PdfExport.confirmDeviceCredential(
        'Enable History Lock',
        'Verify your device PIN, pattern, or biometric to protect saved patient records.',
      ).catch(() => false);
      if (!ok) {
        return;
      }
    }
    setHistoryLock(next);
    await saveHistoryLockEnabled(next);
  };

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

  const handleSealPendingDrafts = async () => {
    setSealingDrafts(true);
    try {
      const list = await loadHistory();
      const drafts = list.filter(i => i.status === 'pending' && i.transcript);
      if (drafts.length === 0) {
        Alert.alert('All caught up', 'No unsealed drafts waiting.');
        return;
      }
      let sealed = 0;
      let failed = 0;
      for (const draft of drafts) {
        try {
          const extracted = await extractNote(draft.transcript!, draft.id);
          await replaceLocalDraft(draft.id, {
            id: extracted.encounterId || draft.id,
            title: extracted.title || draft.title,
            time: extracted.timestamp || new Date().toISOString(),
            status: 'local',
            transcript: draft.transcript,
            audioPath: draft.audioPath,
            audioSha256: draft.audioSha256,
            hasNote: true,
            note: {
              ...extracted,
              audioPath: extracted.audioPath ?? draft.audioPath,
              audioSha256: extracted.audioSha256 ?? draft.audioSha256,
            },
          });
          sealed++;
        } catch {
          failed++;
        }
      }
      await onStatusRefresh();
      Alert.alert(
        sealed > 0 ? 'On-device seal complete' : 'Seal incomplete',
        `Sealed on-device: ${sealed}\nErrors: ${failed}`,
      );
    } catch (e: unknown) {
      Alert.alert('Seal failed', e instanceof Error ? e.message : String(e));
    } finally {
      setSealingDrafts(false);
    }
  };

  const handleOpenLicenses = async () => {
    try {
      const files = await PdfExport.listBundledLicenses();
      if (files.length === 0) {
        Alert.alert('Licenses', 'No bundled license files found.');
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
      await PdfExport.shareTextContent(json, 'CortexNova_Backup.json', 'application/json');
    } catch (e) {
      Alert.alert('Backup export failed', String(e));
    }
  };

  const handleResetTerms = async () => {
    await saveMedAsrTermsAccepted(false);
    Alert.alert('Reset', 'MedASR model terms will be shown before your next transcription.');
  };

  const handleClearLocal = () => {
    Alert.alert(
      'Delete all local records?',
      'This permanently deletes all saved notes, drafts, and the on-device audit chain from this phone.',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Clear all',
          style: 'destructive',
          onPress: async () => {
            await clearAllLocalRecords();
            setLocalLedgerCheck(null);
            await onStatusRefresh();
            Alert.alert('Cleared', 'All local records removed from this phone.');
          },
        },
      ],
    );
  };

  return (
    <KeyboardAvoidingView
      style={styles.container}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={styles.kicker}>CORTEX NOVA · STANDALONE</Text>
        <Text style={styles.title}>Profile & audit</Text>

        <Card style={styles.privacyCard}>
          <StatusBadge label="SECURITY ARCHITECTURE · ACTIVE" tone="success" />
          <Text style={styles.secLine}>
            At-Rest Encryption · {securityPosture?.encryptionAlgorithm || 'AES-256-GCM'} ({securityPosture?.keyBacking || 'Android Keystore'})
          </Text>
          <Text style={styles.secLine}>
            Tamper Audit · {securityPosture?.auditAlgorithm || 'SHA-256 Hash Chain v2'}
          </Text>
          <Text style={styles.secLine}>
            Network Permission · {securityPosture?.internetPermissionDeclared ? 'Debug build (Metro only)' : 'Removed (OS Zero-Network)'}
          </Text>
          <Text style={styles.secLine}>
            Screen Capture · {securityPosture?.flagSecureEnabled ? 'FLAG_SECURE Enforced' : 'Debug build'}
          </Text>
          <Text style={styles.bodyText}>
            All clinical records, drafts, and audit ledger blocks are encrypted locally before writing to storage. Temporary recordings are wiped automatically.
          </Text>
          <View style={styles.gap} />
          <Button
            title={
              historyLock
                ? 'HISTORY & AUDIT LOCK: ON (RECORD STAYS INSTANT)'
                : 'ENABLE PIN / BIOMETRIC LOCK FOR HISTORY'
            }
            variant={historyLock ? 'secondary' : 'outline'}
            onPress={handleToggleHistoryLock}
          />
        </Card>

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
          <Text style={styles.sectionTitle}>VOICE RECOGNITION & HOTWORDS</Text>
          <View style={styles.asrStatusBox}>
            <StatusBadge
              label={
                asrStatus?.whisperModelPresent && asrStatus.whisperNativeLoaded && asrEngineMode !== 'MEDASR'
                  ? 'ACTIVE ASR: WHISPER SMALL.EN (READY)'
                  : 'ACTIVE ASR: MEDASR INT8 (BUILT-IN)'
              }
              tone={
                asrStatus?.whisperModelPresent && asrStatus.whisperNativeLoaded && asrEngineMode !== 'MEDASR'
                  ? 'success'
                  : 'warning'
              }
            />
            {asrStatus?.whisperModelPresent ? (
              <Text style={styles.bodyText}>
                Model: {asrStatus.whisperModelName} ({(asrStatus.whisperModelBytes / 1048576).toFixed(1)} MB) ·{' '}
                {asrStatus.whisperSha256Verified ? 'SHA-256 Verified ✓' : 'SHA-256 Unverified'}
                {asrStatus.whisperLocation ? ` · ${asrStatus.whisperLocation} storage` : ''}
              </Text>
            ) : (
              <Text style={styles.bodyText}>
                Built-in MedASR INT8 works 100% offline right away. Import ggml-small.en-q5_1.bin (181.3 MB) from Downloads for stronger noisy & Indian-accent recognition.
              </Text>
            )}
            {importingWhisper ? (
              <View style={styles.importProgressWrap}>
                <View style={styles.importProgressTrack}>
                  <View
                    style={[
                      styles.importProgressFill,
                      { width: `${Math.max(4, Math.min(100, importProgress * 100))}%` },
                    ]}
                  />
                </View>
                <Text style={styles.bodyText}>
                  Copying & verifying SHA-256… {Math.round(importProgress * 100)}%
                </Text>
              </View>
            ) : null}
            <View style={styles.gap} />
            <Button
              title={
                importingWhisper
                  ? `IMPORTING… ${Math.round(importProgress * 100)}%`
                  : asrStatus?.whisperModelPresent
                  ? 'RE-IMPORT WHISPER MODEL (.bin)'
                  : 'IMPORT WHISPER MODEL (.bin)'
              }
              variant={asrStatus?.whisperModelPresent ? 'secondary' : 'primary'}
              loading={importingWhisper}
              disabled={importingWhisper || removingWhisper}
              onPress={handleImportWhisper}
            />
            {asrStatus?.whisperModelPresent ? (
              <View style={styles.syncButton}>
                <Button
                  title={removingWhisper ? 'REMOVING…' : 'REMOVE WHISPER MODEL (FREE 181 MB)'}
                  variant="outline"
                  loading={removingWhisper}
                  disabled={importingWhisper || removingWhisper}
                  onPress={handleRemoveWhisper}
                />
              </View>
            ) : null}
          </View>
          <Text style={styles.fieldLabel}>ON-DEVICE SPEECH ENGINE</Text>
          <View style={styles.sourceRow}>
            {(['AUTO', 'WHISPER', 'MEDASR'] as AsrEngineMode[]).map(mode => (
              <TouchableOpacity
                key={mode}
                style={[styles.sourceChip, asrEngineMode === mode && styles.sourceChipActive]}
                onPress={() => setAsrEngineMode(mode)}
                accessibilityRole="button"
                accessibilityState={{ selected: asrEngineMode === mode }}>
                <Text
                  style={[
                    styles.sourceChipText,
                    asrEngineMode === mode && styles.sourceChipTextActive,
                  ]}>
                  {mode === 'AUTO'
                    ? 'AUTO (BEST)'
                    : mode === 'WHISPER'
                    ? 'WHISPER SMALL.EN'
                    : 'MEDASR INT8'}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
          {asrEngineMode === 'WHISPER' && !asrStatus?.whisperModelPresent ? (
            <Text style={styles.bodyText}>
              Whisper .bin is not imported yet — recordings will safely fall back to built-in MedASR INT8 until you import it.
            </Text>
          ) : null}
          <Text style={styles.fieldLabel}>CUSTOM MEDICAL TERMS (COMMA OR NEWLINE SEPARATED)</Text>
          <TextInput
            style={[styles.input, styles.multilineInput]}
            value={customTermsText}
            onChangeText={setCustomTermsText}
            multiline
            placeholder="e.g. Dolo 650, Glycomet, Apollo Hospital"
            placeholderTextColor={colors.textMuted}
            accessibilityLabel="Custom medical terms"
          />
          <Text style={styles.bodyText}>
            Boosts these terms in both on-device MedASR beam search and post-transcript suggestions.
          </Text>
          <Text style={styles.fieldLabel}>MICROPHONE AUDIO SOURCE</Text>
          <View style={styles.sourceRow}>
            {(['VOICE_RECOGNITION', 'MIC', 'UNPROCESSED'] as AudioSourceMode[]).map(mode => (
              <TouchableOpacity
                key={mode}
                style={[styles.sourceChip, audioSourceMode === mode && styles.sourceChipActive]}
                onPress={() => setAudioSourceMode(mode)}
                accessibilityRole="button"
                accessibilityState={{ selected: audioSourceMode === mode }}>
                <Text
                  style={[
                    styles.sourceChipText,
                    audioSourceMode === mode && styles.sourceChipTextActive,
                  ]}>
                  {mode === 'VOICE_RECOGNITION' ? 'VOICE_REC' : mode}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
          <Text style={styles.bodyText}>
            Try MIC or UNPROCESSED if phone noise suppression clips consonants in drug names.
          </Text>
          <View style={styles.gap} />
          <Button title="SAVE VOICE SETTINGS" variant="secondary" onPress={handleSaveVoiceSettings} />
        </Card>

        <Card style={styles.auditCard}>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>ON-DEVICE AUDIT CHAIN</Text>
            <StatusBadge
              label={pendingCount > 0 ? `${pendingCount} UNSEALED` : 'ALL SEALED'}
              tone={pendingCount > 0 ? 'warning' : 'success'}
            />
          </View>
          <View style={styles.chainStatus}>
            <View
              style={[
                styles.chainMark,
                !localLedgerCheck && styles.chainMarkNeutral,
                localLedgerCheck?.valid === false && styles.chainMarkError,
              ]}
            />
            <View style={styles.chainCopy}>
              <Text style={styles.chainTitle}>
                {localLedgerCheck
                  ? localLedgerCheck.valid
                    ? 'On-device chain intact'
                    : 'Integrity check failed'
                  : 'SHA-256 v2 hash chain'}
              </Text>
              <Text style={styles.chainBody}>
                {localLedgerCheck
                  ? `${localLedgerCheck.block_count} sealed block(s) verified`
                  : 'Tap Verify to audit every sealed note on this phone.'}
              </Text>
            </View>
          </View>
          {localLedgerCheck ? (
            <View style={styles.telemetry}>
              <StatusBadge
                label={localLedgerCheck.valid ? 'LOCAL CHAIN INTACT' : 'TAMPER DETECTED'}
                tone={localLedgerCheck.valid ? 'success' : 'danger'}
              />
              <Text selectable style={styles.hash}>HEAD · {localLedgerCheck.head_hash}</Text>
              {localLedgerCheck.reason ? (
                <Text style={styles.errorText}>{localLedgerCheck.reason}</Text>
              ) : null}
            </View>
          ) : null}
          <View style={styles.gap} />
          <Button
            title={verifying ? 'VERIFYING…' : 'VERIFY ON-DEVICE CHAIN'}
            variant="secondary"
            loading={verifying}
            disabled={verifying}
            onPress={handleVerifyLocalLedger}
          />
          {pendingCount > 0 ? (
            <View style={styles.syncButton}>
              <Button
                title={sealingDrafts ? 'SEALING…' : `SEAL ${pendingCount} DRAFT(S) ON-DEVICE`}
                loading={sealingDrafts}
                disabled={sealingDrafts}
                onPress={handleSealPendingDrafts}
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
            Verify every transcript, dose, route, and time before clinical handover. Not a certified medical device or clinical decision-support system.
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
            title="DELETE ALL LOCAL RECORDS"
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
  privacyCard: { borderColor: colors.success, backgroundColor: colors.successBg },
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
  bodyText: { color: colors.text, fontSize: font.small, lineHeight: 20, marginTop: spacing.xs },
  secLine: { color: colors.text, fontSize: font.small, fontWeight: '800', marginTop: spacing.xs, fontVariant: ['tabular-nums'] },
  errorText: { color: colors.danger, fontSize: font.small, lineHeight: 20, marginTop: spacing.xs },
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
  multilineInput: { minHeight: 84, textAlignVertical: 'top' },
  sourceRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, marginBottom: spacing.xs },
  sourceChip: { paddingHorizontal: spacing.sm, paddingVertical: 8, borderRadius: radius.sm, borderWidth: 1.5, borderColor: colors.border, backgroundColor: colors.background },
  sourceChipActive: { backgroundColor: colors.primary, borderColor: colors.primary },
  sourceChipText: { color: colors.textMuted, fontSize: font.small, fontWeight: '800' },
  sourceChipTextActive: { color: '#FFFFFF' },
  asrStatusBox: { marginTop: spacing.sm, padding: spacing.sm, borderRadius: radius.sm, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surfaceRaised },
  importProgressWrap: { marginTop: spacing.sm, gap: 4 },
  importProgressTrack: { height: 8, backgroundColor: colors.background, borderRadius: radius.round, overflow: 'hidden' },
  importProgressFill: { height: '100%', backgroundColor: colors.primary },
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
