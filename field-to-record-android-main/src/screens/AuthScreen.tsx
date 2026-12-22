import React, { useEffect, useState } from 'react';
import {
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
  loginWithServer,
  normalizeServerBaseUrl,
  signupWithServer,
  type AuthSession,
} from '../auth';
import Button from '../components/Button';
import Card from '../components/Card';
import { colors, font, radius, spacing } from '../theme';

type Mode = 'login' | 'signup';

type Props = {
  serverBaseUrl: string;
  initialEmail?: string;
  sessionExpiredBanner?: boolean;
  canContinueOffline?: boolean;
  onSaveServerBaseUrl: (url: string) => Promise<string>;
  onAuthenticated: (session: AuthSession) => void;
  onContinueOffline?: () => void;
};

export default function AuthScreen({
  serverBaseUrl,
  initialEmail = '',
  sessionExpiredBanner = false,
  canContinueOffline = false,
  onSaveServerBaseUrl,
  onAuthenticated,
  onContinueOffline,
}: Props) {
  const [mode, setMode] = useState<Mode>('login');
  const [fullName, setFullName] = useState('');
  const [unitCallSign, setUnitCallSign] = useState('');
  const [email, setEmail] = useState(initialEmail);
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [infoMessage, setInfoMessage] = useState<string | null>(null);

  const [showServerSettings, setShowServerSettings] = useState(false);
  const [serverDraft, setServerDraft] = useState(serverBaseUrl);
  const [serverSavedNote, setServerSavedNote] = useState<string | null>(null);

  useEffect(() => {
    setServerDraft(serverBaseUrl);
  }, [serverBaseUrl]);

  useEffect(() => {
    if (initialEmail && !email) {
      setEmail(initialEmail);
    }
  }, [initialEmail, email]);

  const activeBaseUrl = normalizeServerBaseUrl(serverDraft || serverBaseUrl);

  const switchMode = (next: Mode) => {
    setMode(next);
    setErrorMessage(null);
    setInfoMessage(null);
  };

  const applyServerPreset = async (presetUrl: string) => {
    setServerDraft(presetUrl);
    setServerSavedNote(null);
    setErrorMessage(null);
    const saved = await onSaveServerBaseUrl(presetUrl);
    setServerDraft(saved);
    setServerSavedNote(`Using ${saved}`);
  };

  const handleSaveServer = async () => {
    setErrorMessage(null);
    setServerSavedNote(null);
    const normalized = normalizeServerBaseUrl(serverDraft);
    if (!isValidServerUrl(normalized)) {
      setErrorMessage('Enter a valid server address starting with http:// or https://');
      return;
    }
    const saved = await onSaveServerBaseUrl(normalized);
    setServerDraft(saved);
    setServerSavedNote(`Saved: ${saved}`);
  };

  const handleSubmit = async () => {
    setErrorMessage(null);
    setInfoMessage(null);
    setSubmitting(true);
    try {
      const targetUrl = normalizeServerBaseUrl(serverDraft || serverBaseUrl);
      if (targetUrl && isValidServerUrl(targetUrl) && targetUrl !== serverBaseUrl) {
        await onSaveServerBaseUrl(targetUrl);
      }

      if (mode === 'login') {
        const session = await loginWithServer({
          email,
          password,
          baseUrl: targetUrl || serverBaseUrl,
        });
        onAuthenticated(session);
        return;
      }

      const result = await signupWithServer({
        fullName,
        unitCallSign,
        email,
        password,
        confirmPassword,
        baseUrl: targetUrl || serverBaseUrl,
      });

      if (result.session) {
        onAuthenticated(result.session);
      } else {
        setMode('login');
        setPassword('');
        setConfirmPassword('');
        setInfoMessage(result.message);
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Unable to connect right now.');
    } finally {
      setSubmitting(false);
    }
  };

  const isEmulatorPreset = activeBaseUrl === EMULATOR_SERVER_URL;
  const isUsbPreset = activeBaseUrl === USB_SERVER_URL;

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
          <Text style={styles.brandSubtitle}>
            Field Handover &amp; Hospital Sync
          </Text>
        </View>

        {sessionExpiredBanner ? (
          <View style={styles.warningBanner} accessibilityRole="alert">
            <Text style={styles.warningTitle}>Session Expired</Text>
            <Text style={styles.warningBody}>
              Sign in again to resume syncing. All saved patient records stay safe on this phone.
            </Text>
          </View>
        ) : null}

        <Card style={styles.card}>
          <View style={styles.modeRow}>
            <TouchableOpacity
              style={[styles.modeTab, mode === 'login' && styles.modeTabActive]}
              onPress={() => switchMode('login')}
              accessibilityRole="tab"
              accessibilityState={{ selected: mode === 'login' }}
              testID="auth-tab-login">
              <Text style={[styles.modeTabText, mode === 'login' && styles.modeTabTextActive]}>
                Sign In
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.modeTab, mode === 'signup' && styles.modeTabActive]}
              onPress={() => switchMode('signup')}
              accessibilityRole="tab"
              accessibilityState={{ selected: mode === 'signup' }}
              testID="auth-tab-signup">
              <Text style={[styles.modeTabText, mode === 'signup' && styles.modeTabTextActive]}>
                Sign Up
              </Text>
            </TouchableOpacity>
          </View>

          {errorMessage ? (
            <View style={styles.errorBanner} accessibilityRole="alert" testID="auth-error-banner">
              <Text style={styles.errorText}>{errorMessage}</Text>
            </View>
          ) : null}

          {infoMessage ? (
            <View style={styles.infoBanner} accessibilityRole="alert" testID="auth-info-banner">
              <Text style={styles.infoText}>{infoMessage}</Text>
            </View>
          ) : null}

          {mode === 'signup' ? (
            <>
              <Text style={styles.fieldLabel}>Full Name</Text>
              <TextInput
                style={styles.input}
                value={fullName}
                onChangeText={setFullName}
                placeholder="e.g. Alex Rivera"
                placeholderTextColor={colors.textMuted}
                autoCapitalize="words"
                textContentType="name"
                accessibilityLabel="Full name"
                testID="auth-input-name"
              />

              <Text style={styles.fieldLabel}>Unit / Call Sign</Text>
              <TextInput
                style={styles.input}
                value={unitCallSign}
                onChangeText={setUnitCallSign}
                placeholder="e.g. Medic 12"
                placeholderTextColor={colors.textMuted}
                autoCapitalize="words"
                accessibilityLabel="Unit or call sign"
                testID="auth-input-unit"
              />
            </>
          ) : null}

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
            testID="auth-input-email"
          />

          <Text style={styles.fieldLabel}>Password</Text>
          <TextInput
            style={styles.input}
            value={password}
            onChangeText={setPassword}
            placeholder={mode === 'signup' ? 'At least 8 characters' : 'Enter password'}
            placeholderTextColor={colors.textMuted}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            textContentType={mode === 'signup' ? 'newPassword' : 'password'}
            accessibilityLabel="Password"
            testID="auth-input-password"
          />

          {mode === 'signup' ? (
            <>
              <Text style={styles.fieldLabel}>Confirm Password</Text>
              <TextInput
                style={styles.input}
                value={confirmPassword}
                onChangeText={setConfirmPassword}
                placeholder="Re-enter password"
                placeholderTextColor={colors.textMuted}
                secureTextEntry
                autoCapitalize="none"
                autoCorrect={false}
                textContentType="newPassword"
                accessibilityLabel="Confirm password"
                testID="auth-input-confirm-password"
              />
            </>
          ) : null}

          <View style={styles.submitGap} />
          <Button
            title={
              submitting
                ? mode === 'login'
                  ? 'Signing In…'
                  : 'Creating Account…'
                : mode === 'login'
                ? 'Sign In'
                : 'Create Account'
            }
            loading={submitting}
            onPress={() => {
              handleSubmit().catch(() => {});
            }}
            testID="auth-submit-button"
          />

          {canContinueOffline && onContinueOffline ? (
            <View style={styles.offlineWrap}>
              <Button
                title="Continue Offline"
                variant="outline"
                onPress={onContinueOffline}
                testID="auth-continue-offline"
              />
            </View>
          ) : null}
        </Card>

        <View style={styles.serverSection}>
          <TouchableOpacity
            style={styles.serverToggle}
            onPress={() => setShowServerSettings(v => !v)}
            accessibilityRole="button"
            accessibilityState={{ expanded: showServerSettings }}
            testID="auth-server-settings-toggle">
            <Text style={styles.serverToggleText}>
              {showServerSettings ? 'Hide Server Settings' : 'Server Settings'}
            </Text>
          </TouchableOpacity>

          {showServerSettings ? (
            <Card style={styles.serverCard}>
              <View style={styles.presetRow}>
                <TouchableOpacity
                  style={[styles.presetChip, isEmulatorPreset && styles.presetChipActive]}
                  onPress={() => {
                    applyServerPreset(EMULATOR_SERVER_URL).catch(() => {});
                  }}
                  accessibilityRole="button">
                  <Text style={[styles.presetText, isEmulatorPreset && styles.presetTextActive]}>
                    Emulator
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.presetChip, isUsbPreset && styles.presetChipActive]}
                  onPress={() => {
                    applyServerPreset(USB_SERVER_URL).catch(() => {});
                  }}
                  accessibilityRole="button">
                  <Text style={[styles.presetText, isUsbPreset && styles.presetTextActive]}>
                    USB
                  </Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[
                    styles.presetChip,
                    !isEmulatorPreset && !isUsbPreset && styles.presetChipActive,
                  ]}
                  onPress={() => setServerDraft('https://')}
                  accessibilityRole="button">
                  <Text
                    style={[
                      styles.presetText,
                      !isEmulatorPreset && !isUsbPreset && styles.presetTextActive,
                    ]}>
                    Custom
                  </Text>
                </TouchableOpacity>
              </View>

              <Text style={styles.fieldLabel}>Hospital Server Address</Text>
              <TextInput
                style={styles.input}
                value={serverDraft}
                onChangeText={val => {
                  setServerDraft(val);
                  setServerSavedNote(null);
                }}
                placeholder="https://hospital.example"
                placeholderTextColor={colors.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                accessibilityLabel="Hospital server address"
                testID="auth-server-url-input"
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
  card: {
    marginBottom: 0,
  },
  modeRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginBottom: spacing.sm,
  },
  modeTab: {
    flex: 1,
    minHeight: 52,
    borderRadius: radius.sm,
    borderWidth: 1.5,
    borderColor: colors.border,
    backgroundColor: colors.background,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modeTabActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  modeTabText: {
    fontSize: font.body,
    fontWeight: '800',
    color: colors.textMuted,
  },
  modeTabTextActive: {
    color: '#FFFFFF',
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
  warningBanner: {
    borderWidth: 1.5,
    borderColor: colors.warning,
    backgroundColor: colors.warningBg,
    borderRadius: radius.md,
    padding: spacing.md,
    gap: spacing.xs,
  },
  warningTitle: {
    fontSize: font.body,
    fontWeight: '900',
    color: colors.warning,
  },
  warningBody: {
    fontSize: font.small,
    color: colors.text,
    lineHeight: 19,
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
    marginTop: spacing.xs,
  },
  infoText: {
    color: colors.text,
    fontSize: font.small,
    fontWeight: '700',
    lineHeight: 20,
  },
  submitGap: {
    height: spacing.lg,
  },
  offlineWrap: {
    marginTop: spacing.sm,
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
  smallGap: {
    height: spacing.md,
  },
});
