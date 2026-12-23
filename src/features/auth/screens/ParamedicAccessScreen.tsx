import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AppState,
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
  SYNC_MODE,
  USB_API_BASE_URL,
  isValidApiBaseUrl,
  normalizeApiBaseUrl,
} from '../../../core/config/hospitalConfig';
import {
  checkAccessStatus,
  previewMockAccessStatus,
  resetToEditAccessRequest,
  submitAccessRequest,
  type ParamedicAccessState,
} from '../services/paramedicAccess';
import Button from '../../../shared/components/Button';
import Card from '../../../shared/components/Card';
import StatusBadge from '../../../shared/components/StatusBadge';
import { colors, font, radius, spacing } from '../../../core/theme/theme';

type Props = {
  accessState: ParamedicAccessState;
  serverBaseUrl: string;
  canContinueOffline?: boolean;
  onSaveServerBaseUrl: (url: string) => Promise<string>;
  onAccessStateChange: (next: ParamedicAccessState) => void;
  onContinueOffline?: () => void;
};

export default function ParamedicAccessScreen({
  accessState,
  serverBaseUrl,
  canContinueOffline = false,
  onSaveServerBaseUrl,
  onAccessStateChange,
  onContinueOffline,
}: Props) {
  const [name, setName] = useState(accessState.name);
  const [email, setEmail] = useState(accessState.email);
  const [hospital, setHospital] = useState(accessState.hospital);

  const [submitting, setSubmitting] = useState(false);
  const [checking, setChecking] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);

  const [showServerSettings, setShowServerSettings] = useState(false);
  const [serverDraft, setServerDraft] = useState(serverBaseUrl);
  const [serverSavedNote, setServerSavedNote] = useState<string | null>(null);
  const checkingRef = useRef(false);
  const pollDelayMsRef = useRef(12_000);

  useEffect(() => {
    setServerDraft(serverBaseUrl);
  }, [serverBaseUrl]);

  useEffect(() => {
    if (accessState.name && !name) {
      setName(accessState.name);
    }
    if (accessState.email && !email) {
      setEmail(accessState.email);
    }
    if (accessState.hospital && !hospital) {
      setHospital(accessState.hospital);
    }
  }, [accessState.email, accessState.hospital, accessState.name, email, hospital, name]);

  const activeBaseUrl = normalizeApiBaseUrl(serverDraft || serverBaseUrl);
  const isDefaultPreset = activeBaseUrl === DEFAULT_SERVER_API_BASE_URL;
  const isEmulatorPreset = activeBaseUrl === EMULATOR_API_BASE_URL;
  const isUsbPreset = activeBaseUrl === USB_API_BASE_URL;

  const runStatusCheck = useCallback(
    async (isManual: boolean): Promise<boolean> => {
      if (checkingRef.current) {
        return false;
      }
      checkingRef.current = true;
      if (isManual) {
        setErrorMessage(null);
        setInfoMessage(null);
        setChecking(true);
      }
      try {
        const next = await checkAccessStatus();
        pollDelayMsRef.current = 12_000;
        onAccessStateChange(next);
        if (next.tokenAlreadyClaimed) {
          setInfoMessage(null);
          setErrorMessage(
            'This approval was already claimed on another install. Tap Edit Request to submit a fresh request.',
          );
        } else if (isManual && next.status === 'PENDING') {
          setInfoMessage('Still waiting for hospital admin approval.');
        }
        return true;
      } catch (err) {
        pollDelayMsRef.current = Math.min(60_000, pollDelayMsRef.current * 2);
        if (isManual) {
          setErrorMessage(
            err instanceof Error ? err.message : 'Could not check status right now.',
          );
        }
        return false;
      } finally {
        checkingRef.current = false;
        if (isManual) {
          setChecking(false);
        }
      }
    },
    [onAccessStateChange],
  );

  // Gentle auto-poll while Pending screen stays visible (pauses in background, backs off on error).
  useEffect(() => {
    if (accessState.status !== 'PENDING' || accessState.tokenAlreadyClaimed) {
      return;
    }
    let cancelled = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;

    const clearTimer = () => {
      if (timerId !== null) {
        clearTimeout(timerId);
        timerId = null;
      }
    };

    const scheduleNext = () => {
      clearTimer();
      if (cancelled || AppState.currentState !== 'active') {
        return;
      }
      timerId = setTimeout(async () => {
        if (cancelled || AppState.currentState !== 'active') {
          return;
        }
        await runStatusCheck(false);
        scheduleNext();
      }, pollDelayMsRef.current);
    };

    scheduleNext();

    const sub = AppState.addEventListener('change', nextState => {
      if (nextState === 'active') {
        pollDelayMsRef.current = 12_000;
        runStatusCheck(false)
          .catch(() => {})
          .finally(() => scheduleNext());
      } else {
        clearTimer();
      }
    });

    return () => {
      cancelled = true;
      clearTimer();
      sub.remove();
    };
  }, [accessState.status, accessState.tokenAlreadyClaimed, runStatusCheck]);

  const handleSaveServer = async (presetUrl?: string) => {
    setErrorMessage(null);
    setServerSavedNote(null);
    const target = normalizeApiBaseUrl(presetUrl ?? serverDraft);
    if (!isValidApiBaseUrl(target)) {
      setErrorMessage('Enter a valid server address starting with http:// or https://');
      return;
    }
    const saved = await onSaveServerBaseUrl(target);
    setServerDraft(saved);
    setServerSavedNote(`Using ${saved}`);
  };

  const handleSubmit = async () => {
    setErrorMessage(null);
    setInfoMessage(null);
    setSubmitting(true);
    try {
      const next = await submitAccessRequest({ name, email, hospital });
      pollDelayMsRef.current = 12_000;
      onAccessStateChange(next);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : 'Could not submit your request. Please try again.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleCheckStatus = async () => {
    await runStatusCheck(true);
  };

  const handleEditRequest = async () => {
    setErrorMessage(null);
    setInfoMessage(null);
    const next = await resetToEditAccessRequest();
    setName(next.name);
    setEmail(next.email);
    setHospital(next.hospital);
    onAccessStateChange(next);
  };

  const handleDevPreview = async (
    targetStatus: 'PENDING' | 'APPROVED' | 'REJECTED' | 'REVOKED',
  ) => {
    const next = await previewMockAccessStatus(
      targetStatus,
      targetStatus === 'REJECTED'
        ? 'Hospital badge could not be verified. Please double-check your email and hospital.'
        : undefined,
    );
    onAccessStateChange(next);
  };

  const showDevPreview = __DEV__ && SYNC_MODE === 'mock';

  return (
    <KeyboardAvoidingView
      style={styles.flex}
      behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
      <ScrollView
        contentContainerStyle={styles.content}
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator={false}>
        <View style={styles.brandBlock}>
          <Text style={styles.brandTitle}>Cortex Nova</Text>
          <Text style={styles.brandSubtitle}>Paramedic Access Request</Text>
        </View>

        {accessState.status === 'PENDING' ? (
          <Card style={styles.card}>
            <StatusBadge label="Pending" tone="warning" />
            <Text style={styles.headline}>Waiting for Approval</Text>
            <Text style={styles.bodyCopy}>
              Your request has been sent to the hospital admin. Once approved, this app will unlock.
            </Text>

            <View style={styles.summaryBox}>
              <Text style={styles.summaryLabel}>Name</Text>
              <Text style={styles.summaryValue}>{accessState.name}</Text>
              <Text style={styles.summaryLabel}>Email</Text>
              <Text style={styles.summaryValue}>{accessState.email}</Text>
              <Text style={styles.summaryLabel}>Hospital</Text>
              <Text style={styles.summaryValue}>{accessState.hospital}</Text>
            </View>

            {accessState.tokenAlreadyClaimed ? (
              <View style={styles.errorBanner} accessibilityRole="alert" testID="access-token-claimed-banner">
                <Text style={styles.errorText}>
                  This approval was already claimed on another install. Tap Edit Request to submit a fresh request.
                </Text>
              </View>
            ) : null}

            {errorMessage && !accessState.tokenAlreadyClaimed ? (
              <View style={styles.errorBanner} accessibilityRole="alert">
                <Text style={styles.errorText}>{errorMessage}</Text>
              </View>
            ) : null}

            {infoMessage ? (
              <View style={styles.infoBanner} accessibilityRole="alert">
                <Text style={styles.infoText}>{infoMessage}</Text>
              </View>
            ) : null}

            <View style={styles.gap} />
            <Button
              title={checking ? 'Checking…' : 'Check Status'}
              loading={checking}
              onPress={() => {
                handleCheckStatus().catch(() => {});
              }}
              testID="access-check-status-button"
            />
            <View style={styles.smallGap} />
            <Button
              title="Edit Request"
              variant="outline"
              onPress={() => {
                handleEditRequest().catch(() => {});
              }}
              testID="access-edit-request-button"
            />

            {showDevPreview ? (
              <View style={styles.devPreviewBox}>
                <Text style={styles.devPreviewTitle}>Preview State (Dev Only)</Text>
                <View style={styles.devPreviewRow}>
                  <TouchableOpacity
                    style={styles.devChip}
                    onPress={() => {
                      handleDevPreview('APPROVED').catch(() => {});
                    }}>
                    <Text style={styles.devChipText}>Approved</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.devChip}
                    onPress={() => {
                      handleDevPreview('REJECTED').catch(() => {});
                    }}>
                    <Text style={styles.devChipText}>Rejected</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={styles.devChip}
                    onPress={() => {
                      handleDevPreview('REVOKED').catch(() => {});
                    }}>
                    <Text style={styles.devChipText}>Revoked</Text>
                  </TouchableOpacity>
                </View>
              </View>
            ) : null}
          </Card>
        ) : accessState.status === 'REJECTED' ? (
          <Card style={styles.dangerCard}>
            <View style={styles.dangerBanner} accessibilityRole="alert">
              <Text style={styles.dangerBannerTitle}>Request Rejected</Text>
              <Text style={styles.dangerBannerBody}>
                {accessState.rejectionReason ||
                  'Please verify your details or contact your hospital admin.'}
              </Text>
            </View>

            <View style={styles.summaryBox}>
              <Text style={styles.summaryLabel}>Name</Text>
              <Text style={styles.summaryValue}>{accessState.name}</Text>
              <Text style={styles.summaryLabel}>Email</Text>
              <Text style={styles.summaryValue}>{accessState.email}</Text>
              <Text style={styles.summaryLabel}>Hospital</Text>
              <Text style={styles.summaryValue}>{accessState.hospital}</Text>
            </View>

            <View style={styles.gap} />
            <Button
              title="Edit & Resubmit"
              onPress={() => {
                handleEditRequest().catch(() => {});
              }}
              testID="access-resubmit-button"
            />
          </Card>
        ) : accessState.status === 'REVOKED' ? (
          <Card style={styles.dangerCard}>
            <View style={styles.dangerBanner} accessibilityRole="alert">
              <Text style={styles.dangerBannerTitle}>Access Revoked</Text>
              <Text style={styles.dangerBannerBody}>
                Your hospital access is no longer active. All saved patient records are still safe on this phone.
              </Text>
            </View>

            <View style={styles.gap} />
            <Button
              title="Edit & Resubmit"
              onPress={() => {
                handleEditRequest().catch(() => {});
              }}
              testID="access-revoked-resubmit-button"
            />
            {canContinueOffline && onContinueOffline ? (
              <>
                <View style={styles.smallGap} />
                <Button
                  title="Continue Offline"
                  variant="outline"
                  onPress={onContinueOffline}
                  testID="access-continue-offline"
                />
              </>
            ) : null}
          </Card>
        ) : (
          <Card style={styles.card}>
            {errorMessage ? (
              <View style={styles.errorBanner} accessibilityRole="alert" testID="access-error-banner">
                <Text style={styles.errorText}>{errorMessage}</Text>
              </View>
            ) : null}

            <Text style={styles.fieldLabel}>Name</Text>
            <TextInput
              style={styles.input}
              value={name}
              onChangeText={setName}
              placeholder="e.g. Alex Rivera"
              placeholderTextColor={colors.textMuted}
              autoCapitalize="words"
              textContentType="name"
              accessibilityLabel="Name"
              testID="access-input-name"
            />

            <Text style={styles.fieldLabel}>Email</Text>
            <TextInput
              style={styles.input}
              value={email}
              onChangeText={setEmail}
              placeholder="name@hospital.org"
              placeholderTextColor={colors.textMuted}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="email-address"
              textContentType="emailAddress"
              accessibilityLabel="Email"
              testID="access-input-email"
            />

            <Text style={styles.fieldLabel}>Hospital</Text>
            <TextInput
              style={styles.input}
              value={hospital}
              onChangeText={setHospital}
              placeholder="e.g. City General Hospital"
              placeholderTextColor={colors.textMuted}
              autoCapitalize="words"
              accessibilityLabel="Hospital"
              testID="access-input-hospital"
            />

            <View style={styles.gap} />
            <Button
              title={submitting ? 'Submitting…' : 'Submit'}
              loading={submitting}
              onPress={() => {
                handleSubmit().catch(() => {});
              }}
              testID="access-submit-button"
            />
          </Card>
        )}

        <View style={styles.serverSection}>
          <TouchableOpacity
            style={styles.serverToggle}
            onPress={() => setShowServerSettings(v => !v)}
            accessibilityRole="button"
            accessibilityState={{ expanded: showServerSettings }}
            testID="access-server-settings-toggle">
            <Text style={styles.serverToggleText}>
              {showServerSettings ? 'Hide Advanced' : 'Advanced'}
            </Text>
          </TouchableOpacity>

          {showServerSettings ? (
            <Card style={styles.serverCard}>
              <View style={styles.presetRow}>
                <TouchableOpacity
                  style={[styles.presetChip, isDefaultPreset && styles.presetChipActive]}
                  onPress={() => {
                    handleSaveServer(DEFAULT_SERVER_API_BASE_URL).catch(() => {});
                  }}
                  accessibilityRole="button">
                  <Text style={[styles.presetText, isDefaultPreset && styles.presetTextActive]}>
                    Default
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.presetChip, isEmulatorPreset && styles.presetChipActive]}
                  onPress={() => {
                    handleSaveServer(EMULATOR_API_BASE_URL).catch(() => {});
                  }}
                  accessibilityRole="button">
                  <Text style={[styles.presetText, isEmulatorPreset && styles.presetTextActive]}>
                    Emulator
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.presetChip, isUsbPreset && styles.presetChipActive]}
                  onPress={() => {
                    handleSaveServer(USB_API_BASE_URL).catch(() => {});
                  }}
                  accessibilityRole="button">
                  <Text style={[styles.presetText, isUsbPreset && styles.presetTextActive]}>
                    USB
                  </Text>
                </TouchableOpacity>
              </View>

              <Text style={styles.fieldLabel}>Hospital Server URL</Text>
              <TextInput
                style={styles.input}
                value={serverDraft}
                onChangeText={val => {
                  setServerDraft(val);
                  setServerSavedNote(null);
                }}
                placeholder="https://hospital.example/api/v1"
                placeholderTextColor={colors.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                accessibilityLabel="Hospital server URL"
              />
              {serverSavedNote ? (
                <Text style={styles.savedNote}>{serverSavedNote}</Text>
              ) : null}
              <View style={styles.smallGap} />
              <Button
                title="Save Server"
                variant="secondary"
                compact
                onPress={() => {
                  handleSaveServer().catch(() => {});
                }}
              />
              <View style={styles.smallGap} />
              <Button
                title="Reset to Default"
                variant="outline"
                compact
                onPress={() => {
                  handleSaveServer(DEFAULT_SERVER_API_BASE_URL).catch(() => {});
                }}
                testID="access-reset-server-button"
              />
            </Card>
          ) : null}
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, backgroundColor: colors.background },
  content: {
    flexGrow: 1,
    justifyContent: 'center',
    padding: spacing.md,
    paddingVertical: spacing.xl,
    gap: spacing.md,
  },
  brandBlock: {
    alignItems: 'flex-start',
    gap: spacing.xs,
    marginBottom: spacing.xs,
  },
  brandTitle: {
    fontSize: 32,
    lineHeight: 38,
    fontWeight: '900',
    color: colors.text,
  },
  brandSubtitle: {
    fontSize: font.body,
    color: colors.textMuted,
    fontWeight: '600',
  },
  card: { marginBottom: 0 },
  dangerCard: { marginBottom: 0, borderColor: colors.danger },
  headline: {
    fontSize: font.heading,
    lineHeight: 32,
    fontWeight: '900',
    color: colors.text,
    marginTop: spacing.md,
  },
  bodyCopy: {
    fontSize: font.body,
    lineHeight: 23,
    color: colors.textMuted,
    marginTop: spacing.xs,
  },
  summaryBox: {
    marginTop: spacing.md,
    padding: spacing.md,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.background,
    gap: 2,
  },
  summaryLabel: {
    fontSize: 12,
    fontWeight: '800',
    color: colors.textMuted,
    marginTop: spacing.xs,
  },
  summaryValue: {
    fontSize: font.body,
    fontWeight: '700',
    color: colors.text,
  },
  dangerBanner: {
    borderRadius: radius.sm,
    borderWidth: 1.5,
    borderColor: colors.danger,
    backgroundColor: colors.dangerBg,
    padding: spacing.md,
    gap: spacing.xs,
  },
  dangerBannerTitle: {
    fontSize: font.title,
    fontWeight: '900',
    color: '#FCA5A5',
  },
  dangerBannerBody: {
    fontSize: font.body,
    lineHeight: 22,
    color: colors.text,
  },
  fieldLabel: {
    fontSize: font.small,
    fontWeight: '800',
    color: colors.textMuted,
    marginTop: spacing.md,
    marginBottom: spacing.xs,
  },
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
  errorBanner: {
    borderWidth: 1.5,
    borderColor: colors.danger,
    backgroundColor: colors.dangerBg,
    borderRadius: radius.sm,
    padding: spacing.md,
    marginTop: spacing.xs,
  },
  errorText: {
    color: '#FCA5A5',
    fontSize: font.small,
    fontWeight: '700',
    lineHeight: 20,
  },
  infoBanner: {
    borderWidth: 1.5,
    borderColor: colors.warning,
    backgroundColor: colors.warningBg,
    borderRadius: radius.sm,
    padding: spacing.md,
    marginTop: spacing.md,
  },
  infoText: {
    color: colors.text,
    fontSize: font.small,
    fontWeight: '700',
    lineHeight: 20,
  },
  gap: { height: spacing.lg },
  smallGap: { height: spacing.sm },
  devPreviewBox: {
    marginTop: spacing.lg,
    paddingTop: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    gap: spacing.sm,
  },
  devPreviewTitle: {
    fontSize: 12,
    fontWeight: '800',
    color: colors.textMuted,
  },
  devPreviewRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  devChip: {
    flex: 1,
    minHeight: 44,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
  },
  devChipText: {
    fontSize: 12,
    fontWeight: '800',
    color: colors.text,
  },
  serverSection: {
    alignItems: 'center',
    gap: spacing.sm,
  },
  serverToggle: {
    minHeight: 44,
    paddingHorizontal: spacing.md,
    justifyContent: 'center',
    alignItems: 'center',
  },
  serverToggleText: {
    fontSize: font.small,
    fontWeight: '800',
    color: colors.textMuted,
  },
  serverCard: {
    width: '100%',
    marginBottom: 0,
  },
  presetRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  presetChip: {
    flex: 1,
    minHeight: 48,
    borderRadius: radius.sm,
    borderWidth: 1.5,
    borderColor: colors.border,
    backgroundColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
  },
  presetChipActive: {
    borderColor: colors.primary,
    backgroundColor: colors.surfaceRaised,
  },
  presetText: {
    fontSize: font.small,
    fontWeight: '800',
    color: colors.textMuted,
  },
  presetTextActive: {
    color: colors.text,
  },
  savedNote: {
    marginTop: spacing.xs,
    fontSize: font.small,
    color: colors.success,
    fontWeight: '700',
  },
});
