import React, { useEffect, useState } from 'react';
import {
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { fetchHealth } from '../api';
import { SERVER_PRESETS, normalizeServerUrl } from '../storage';
import { colors, font, radius, spacing, touchTargetMin } from '../theme';
import type { HealthTelemetry } from '../types';
import ActionButton from './ActionButton';
import StatusBadge from './StatusBadge';

interface Props {
  visible: boolean;
  serverUrl: string;
  callSign: string;
  health: HealthTelemetry | null;
  onSave: (serverUrl: string, callSign: string, testedHealth: HealthTelemetry | null) => void;
  onClose: () => void;
}

export default function ServerSettingsModal({
  visible,
  serverUrl,
  callSign,
  health,
  onSave,
  onClose,
}: Props) {
  const [urlInput, setUrlInput] = useState(serverUrl);
  const [unitInput, setUnitInput] = useState(callSign);
  const [testing, setTesting] = useState(false);
  const [probeResult, setProbeResult] = useState<HealthTelemetry | null>(health);
  const [probeError, setProbeError] = useState<string | null>(null);

  useEffect(() => {
    if (visible) {
      setUrlInput(serverUrl);
      setUnitInput(callSign);
      setProbeResult(health);
      setProbeError(null);
    }
  }, [visible, serverUrl, callSign, health]);

  const handleTest = async () => {
    setTesting(true);
    setProbeError(null);
    try {
      const normalized = normalizeServerUrl(urlInput);
      setUrlInput(normalized);
      const res = await fetchHealth(normalized);
      setProbeResult(res);
    } catch (err: any) {
      setProbeResult(null);
      setProbeError(err?.message ?? 'Failed to reach backend server — check URL and connection.');
    } finally {
      setTesting(false);
    }
  };

  const handleSave = () => {
    onSave(normalizeServerUrl(urlInput), unitInput.trim() || 'Medic 4', probeResult);
    onClose();
  };

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <View style={styles.sheet}>
          <View style={styles.header}>
            <Text style={styles.headerTitle}>Server Settings</Text>
            <TouchableOpacity
              accessibilityRole="button"
              onPress={onClose}
              style={styles.closeBtn}>
              <Text style={styles.closeText}>Close</Text>
            </TouchableOpacity>
          </View>

          <ScrollView contentContainerStyle={styles.body}>
            <Text style={styles.label}>Backend URL</Text>
            <TextInput
              value={urlInput}
              onChangeText={setUrlInput}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              placeholder="http://127.0.0.1:8000"
              placeholderTextColor={colors.textMuted}
              style={[styles.input, styles.monoInput]}
            />

            <View style={styles.presetRow}>
              {SERVER_PRESETS.map(p => {
                const selected = normalizeServerUrl(urlInput) === p.url;
                return (
                  <TouchableOpacity
                    key={p.url}
                    onPress={() => setUrlInput(p.url)}
                    style={[styles.presetChip, selected && styles.presetChipActive]}>
                    <Text style={[styles.presetText, selected && styles.presetTextActive]}>
                      {p.label}
                    </Text>
                  </TouchableOpacity>
                );
              })}
            </View>

            <Text style={[styles.label, styles.unitLabelSpacing]}>Default Unit / Call Sign</Text>
            <TextInput
              value={unitInput}
              onChangeText={setUnitInput}
              placeholder="Medic 4"
              placeholderTextColor={colors.textMuted}
              style={styles.input}
            />

            <ActionButton
              title="Test Connection"
              variant="secondary"
              loading={testing}
              onPress={handleTest}
              style={styles.testBtn}
            />

            {probeError ? (
              <View style={styles.statusBoxError}>
                <StatusBadge label="Server: Offline" tone="danger" />
                <Text style={styles.diagErr}>{probeError}</Text>
                <Text style={styles.diagHint}>
                  USB: run `adb reverse tcp:8000 tcp:8000` with http://127.0.0.1:8000.{'\n'}
                  Emulator: http://10.0.2.2:8000.{'\n'}
                  LAN Tablet: http://&lt;backend-ip&gt;:8000.
                </Text>
              </View>
            ) : null}

            {probeResult ? (
              <View style={styles.statusBoxOk}>
                <View style={styles.diagTop}>
                  <StatusBadge label="Server: Ready" tone="success" />
                  <Text style={styles.blockCount}>Blocks: {probeResult.ledger_block_height}</Text>
                </View>
                <Text style={styles.diagLine}>
                  Speech Model: {probeResult.whisper_model} ({probeResult.whisper_compute_type})
                </Text>
                <Text style={styles.diagLine}>
                  Extraction Engine: {probeResult.text_to_json_engine || probeResult.slm_engine || 'field-to-record-nlp'}
                </Text>
              </View>
            ) : null}
          </ScrollView>

          <View style={styles.footer}>
            <ActionButton title="Save Settings" variant="primary" onPress={handleSave} />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.72)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    borderTopWidth: 1,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: colors.border,
    maxHeight: '90%',
  },
  header: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  headerTitle: {
    color: colors.text,
    fontSize: font.section,
    fontWeight: '600',
  },
  closeBtn: {
    minHeight: touchTargetMin,
    paddingHorizontal: spacing.sm,
    justifyContent: 'center',
  },
  closeText: {
    color: colors.textSecondary,
    fontSize: font.body,
    fontWeight: '600',
  },
  body: {
    padding: spacing.md,
  },
  label: {
    fontSize: font.small,
    fontWeight: '600',
    color: colors.textSecondary,
    marginBottom: spacing.xs,
  },
  unitLabelSpacing: {
    marginTop: spacing.md,
  },
  input: {
    minHeight: touchTargetMin,
    backgroundColor: colors.surfaceInset,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    color: colors.text,
    fontSize: font.body,
  },
  monoInput: {
    fontFamily: 'monospace',
    fontSize: font.body - 1,
  },
  presetRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
  presetChip: {
    minHeight: 40,
    paddingHorizontal: spacing.md,
    justifyContent: 'center',
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceElevated,
  },
  presetChipActive: {
    borderColor: colors.primary,
    backgroundColor: colors.primarySurface,
  },
  presetText: {
    fontSize: font.small,
    fontWeight: '500',
    color: colors.textSecondary,
  },
  presetTextActive: {
    color: colors.text,
  },
  testBtn: {
    marginTop: spacing.md,
  },
  statusBoxOk: {
    marginTop: spacing.md,
    padding: spacing.md,
    borderRadius: radius.md,
    backgroundColor: colors.successSurface,
    borderWidth: 1,
    borderColor: colors.success,
  },
  statusBoxError: {
    marginTop: spacing.md,
    padding: spacing.md,
    borderRadius: radius.md,
    backgroundColor: colors.dangerSurface,
    borderWidth: 1,
    borderColor: colors.danger,
  },
  diagTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.sm,
  },
  blockCount: {
    fontSize: font.small,
    color: colors.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  diagLine: {
    fontSize: font.small,
    color: colors.text,
    marginTop: 4,
  },
  diagErr: {
    color: colors.text,
    fontSize: font.small,
    marginTop: spacing.sm,
  },
  diagHint: {
    color: colors.textSecondary,
    fontSize: font.caption,
    marginTop: spacing.sm,
    lineHeight: 18,
  },
  footer: {
    padding: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
});
