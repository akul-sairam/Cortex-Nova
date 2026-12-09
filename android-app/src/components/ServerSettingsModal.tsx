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
import StatusBadge from './StatusBadge';
import TacticalButton from './TacticalButton';
import TacticalCard from './TacticalCard';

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
      setProbeError(err?.message ?? 'Connection check failed');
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
            <View>
              <Text style={styles.headerTitle}>EDGE GATEWAY & ENGINE STATUS</Text>
              <Text style={styles.headerSub}>Local FastAPI Server + Offline AI Diagnostics</Text>
            </View>
            <TouchableOpacity onPress={onClose} style={styles.closeBtn}>
              <Text style={styles.closeText}>X</Text>
            </TouchableOpacity>
          </View>

          <ScrollView contentContainerStyle={styles.body}>
            <Text style={styles.label}>EDGE BACKEND URL (LAN IP / ADB / EMULATOR)</Text>
            <TextInput
              value={urlInput}
              onChangeText={setUrlInput}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              placeholder="http://127.0.0.1:8000"
              placeholderTextColor={colors.textDim}
              style={styles.input}
            />

            <View style={styles.presetRow}>
              {SERVER_PRESETS.map(p => (
                <TouchableOpacity
                  key={p.url}
                  onPress={() => setUrlInput(p.url)}
                  style={[
                    styles.presetChip,
                    normalizeServerUrl(urlInput) === p.url && styles.presetChipActive,
                  ]}>
                  <Text
                    style={[
                      styles.presetText,
                      normalizeServerUrl(urlInput) === p.url && styles.presetTextActive,
                    ]}>
                    {p.label}
                  </Text>
                </TouchableOpacity>
              ))}
            </View>

            <Text style={[styles.label, { marginTop: spacing.md }]}>DEFAULT RESPONDING UNIT CALL SIGN</Text>
            <TextInput
              value={unitInput}
              onChangeText={setUnitInput}
              placeholder="Medic 4"
              placeholderTextColor={colors.textDim}
              style={styles.input}
            />

            <TacticalButton
              title="Test Edge Connection (/api/health)"
              variant="cyan"
              loading={testing}
              onPress={handleTest}
              style={{ marginTop: spacing.md }}
            />

            {probeError ? (
              <TacticalCard accentColor={colors.red} style={{ marginTop: spacing.md }}>
                <StatusBadge label="EDGE OFFLINE / UNREACHABLE" tone="danger" />
                <Text style={styles.diagErr}>{probeError}</Text>
                <Text style={styles.diagHint}>
                  USB: run `adb reverse tcp:8000 tcp:8000` and use http://127.0.0.1:8000.{'\n'}
                  Emulator: use http://10.0.2.2:8000.{'\n'}
                  Ambulance Wi-Fi LAN: use http://&lt;laptop-ip&gt;:8000.
                </Text>
              </TacticalCard>
            ) : null}

            {probeResult ? (
              <TacticalCard accentColor={colors.green} style={{ marginTop: spacing.md }}>
                <View style={styles.diagTop}>
                  <StatusBadge label="EDGE ONLINE • ZERO CLOUD" tone="success" />
                  <StatusBadge label={`BLOCK #${probeResult.ledger_block_height}`} tone="info" />
                </View>
                <Text style={styles.diagLine}>
                  ASR Engine: <Text style={styles.diagVal}>{probeResult.asr_engine || 'stt-engine'}</Text>
                </Text>
                <Text style={styles.diagLine}>
                  Whisper Model: <Text style={styles.diagVal}>{probeResult.whisper_model} ({probeResult.whisper_compute_type})</Text>
                </Text>
                <Text style={styles.diagLine}>
                  Silero VAD: <Text style={styles.diagVal}>{probeResult.vad_available ? `READY (${probeResult.vad_backend})` : 'DISABLED'}</Text>
                </Text>
                <Text style={styles.diagLine}>
                  Text-to-JSON: <Text style={styles.diagVal}>{probeResult.text_to_json_engine || probeResult.slm_engine}</Text>
                </Text>
                <Text style={styles.diagLine}>
                  CPU Threads: <Text style={styles.diagVal}>{probeResult.cpu_threads}</Text>
                </Text>
              </TacticalCard>
            ) : null}
          </ScrollView>

          <View style={styles.footer}>
            <TacticalButton title="Save Configuration" variant="yellow" onPress={handleSave} />
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.78)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.lg,
    borderTopRightRadius: radius.lg,
    borderTopWidth: 2.5,
    borderLeftWidth: 2,
    borderRightWidth: 2,
    borderColor: colors.yellow,
    maxHeight: '90%',
  },
  header: {
    backgroundColor: colors.yellow,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    borderTopLeftRadius: radius.md,
    borderTopRightRadius: radius.md,
  },
  headerTitle: {
    color: colors.inkOnAccent,
    fontSize: font.body,
    fontWeight: '900',
    letterSpacing: 0.6,
  },
  headerSub: {
    color: colors.inkOnAccent,
    fontSize: font.small,
    fontWeight: '600',
  },
  closeBtn: {
    minWidth: touchTargetMin,
    minHeight: touchTargetMin,
    backgroundColor: colors.inkOnAccent,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeText: {
    color: colors.yellow,
    fontSize: font.body,
    fontWeight: '900',
  },
  body: {
    padding: spacing.lg,
  },
  label: {
    fontSize: font.micro,
    fontWeight: '800',
    color: colors.textMuted,
    letterSpacing: 0.8,
    marginBottom: spacing.xs,
  },
  input: {
    minHeight: touchTargetMin,
    backgroundColor: colors.surfaceInset,
    borderWidth: 2,
    borderColor: colors.borderStrong,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    color: colors.text,
    fontSize: font.body,
    fontFamily: 'monospace',
  },
  presetRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
  presetChip: {
    minHeight: 38,
    paddingHorizontal: spacing.md,
    justifyContent: 'center',
    borderRadius: radius.sm,
    borderWidth: 1.5,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surfaceElevated,
  },
  presetChipActive: {
    borderColor: colors.yellow,
    backgroundColor: colors.yellowDim,
  },
  presetText: {
    fontSize: font.small,
    fontWeight: '700',
    color: colors.textSecondary,
  },
  presetTextActive: {
    color: colors.yellow,
  },
  diagTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: spacing.sm,
  },
  diagLine: {
    fontSize: font.small,
    color: colors.textMuted,
    marginTop: 4,
  },
  diagVal: {
    color: colors.text,
    fontWeight: '700',
    fontFamily: 'monospace',
  },
  diagErr: {
    color: colors.text,
    fontSize: font.small,
    marginTop: spacing.sm,
  },
  diagHint: {
    color: colors.textMuted,
    fontSize: font.micro,
    marginTop: spacing.sm,
    lineHeight: 16,
    fontFamily: 'monospace',
  },
  footer: {
    padding: spacing.lg,
    borderTopWidth: 2,
    borderTopColor: colors.border,
    backgroundColor: colors.surface,
  },
});
