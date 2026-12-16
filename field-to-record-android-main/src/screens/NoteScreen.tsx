import React, { useCallback, useEffect, useState } from 'react';
import { ScrollView, View, Text, StyleSheet, Alert } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { ClinicalNote, RootStackParamList } from '../types';
import { extractNote } from '../api';
import { saveHistoryItem } from '../storage';
import Button from '../components/Button';
import Card from '../components/Card';
import ErrorState from '../components/ErrorState';
import StatusBadge from '../components/StatusBadge';
import { colors, spacing, font } from '../theme';

type Props = NativeStackScreenProps<RootStackParamList, 'Note'>;

const summarize = (n: ClinicalNote) => {
  if (n.title) {
    return n.title;
  }
  const items = n.entry.map(e =>
    e.resource === 'MedicationAdministration'
      ? `${e.drug} ${e.dosage.value ?? ''} ${e.dosage.unit} ${e.dosage.route}`.trim()
      : e.name,
  );
  return items.length > 0 ? items.join(' + ') : 'Clinical note';
};

export default function NoteScreen({ navigation, route }: Props) {
  const { transcript, savedNote } = route.params;
  const insets = useSafeAreaInsets();
  const [note, setNote] = useState<ClinicalNote | null>(savedNote ?? null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    if (savedNote) {
      setNote(savedNote);
      setError(null);
      return;
    }
    setNote(null);
    setError(null);
    extractNote(transcript)
      .then(async n => {
        setNote(n);
        await saveHistoryItem({
          id: n.encounterId || `ENC-${Date.now()}`,
          title: summarize(n),
          time: n.timestamp || new Date().toISOString(),
          status: 'verified',
          transcript: n.transcript || transcript,
          note: n,
        });
      })
      .catch(e => setError(e?.message ?? 'Could not reach the backend.'));
  }, [savedNote, transcript]);

  useEffect(() => {
    load();
  }, [load]);

  const handleSaveDraft = async () => {
    await saveHistoryItem({
      id: `DRAFT-${Date.now()}`,
      title: transcript.length > 64 ? `${transcript.slice(0, 61)}...` : transcript,
      time: new Date().toISOString(),
      status: 'pending',
      transcript,
    });
    Alert.alert('Saved locally', 'Transcript queued offline for extraction when server reconnects.');
    navigation.popToTop();
  };

  if (error) {
    return (
      <View style={styles.container}>
        <ScrollView contentContainerStyle={styles.content}>
          <ErrorState message={error} onRetry={load} />
          <View style={styles.gap} />
          <Button title="Save offline draft" variant="outline" onPress={handleSaveDraft} />
        </ScrollView>
      </View>
    );
  }

  if (!note) {
    return (
      <View style={styles.center}>
        <Text style={styles.muted}>Extracting structured JSON...</Text>
      </View>
    );
  }

  const isSealed = Boolean(note.auditHash?.trim()) && note.auditHash !== 'UNSEALED-OFFLINE';

  return (
    <View style={styles.container}>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.label}>
          {note.encounterId || 'Encounter'} {note.unit ? `• ${note.unit}` : ''}
        </Text>

        {note.alerts && note.alerts.length > 0 ? (
          <Card style={{ borderColor: colors.danger, backgroundColor: colors.dangerBg }}>
            <StatusBadge label="Critical Alerts / Allergies" tone="danger" />
            {note.alerts.map((alertText, idx) => (
              <Text key={idx} style={styles.alertLine}>
                ! {alertText}
              </Text>
            ))}
          </Card>
        ) : null}

        {note.vitals && note.vitals.length > 0 ? (
          <Card>
            <StatusBadge label="Vital Signs" tone={note.vitals.some(v => v.abnormal) ? 'warning' : 'success'} />
            <View style={styles.vitalsGrid}>
              {note.vitals.map((v, idx) => (
                <View
                  key={idx}
                  style={[styles.vitalTile, v.abnormal && styles.vitalTileAbnormal]}>
                  <Text style={styles.vitalLabel}>{v.label}</Text>
                  <Text style={[styles.vitalValue, v.abnormal && styles.vitalValueAbnormal]}>
                    {v.value} {v.unit}
                  </Text>
                </View>
              ))}
            </View>
          </Card>
        ) : null}

        {note.warnings && note.warnings.length > 0 ? (
          <Card style={{ borderColor: colors.warning }}>
            <StatusBadge label="Review Flags" tone="warning" />
            {note.warnings.map((w, idx) => (
              <Text key={idx} style={styles.warningLine}>
                • {w}
              </Text>
            ))}
          </Card>
        ) : null}

        {note.entry.length === 0 ? (
          <Card>
            <StatusBadge label="No Events Extracted" tone="warning" />
            <Text style={styles.line}>
              No medication or procedure events were matched. Source dictation is preserved for review and PDF export.
            </Text>
          </Card>
        ) : (
          note.entry.map((e, i) => (
            <Card key={i}>
              {e.resource === 'MedicationAdministration' ? (
                <>
                  <StatusBadge label={e.status || 'Medication'} tone="warning" />
                  <Text style={styles.title}>{e.drug}</Text>
                  <Text style={styles.line}>
                    Dose:{' '}
                    {e.dosage.value !== null && e.dosage.value !== undefined
                      ? `${e.dosage.value} ${e.dosage.unit}`
                      : 'Unspecified'}{' '}
                    ({e.dosage.route})
                  </Text>
                  {e.reason ? <Text style={styles.muted}>Reason: {e.reason}</Text> : null}
                  <Text style={styles.muted}>Time: {e.effectiveTime}</Text>
                </>
              ) : (
                <>
                  <StatusBadge label={e.status || 'Procedure'} tone="success" />
                  <Text style={styles.title}>{e.name}</Text>
                  <Text style={styles.muted}>Time: {e.performedTime}</Text>
                  {e.confirmationTime ? (
                    <Text style={styles.muted}>Confirmed: {e.confirmationTime}</Text>
                  ) : null}
                </>
              )}
            </Card>
          ))
        )}

        {note.observations && note.observations.length > 0 ? (
          <Card>
            <StatusBadge label="Clinical Observations" tone="success" />
            {note.observations.map((obs, idx) => (
              <View key={idx} style={styles.obsRow}>
                <Text style={styles.obsTitle}>
                  {obs.observation} — {obs.status}
                </Text>
                <Text style={styles.muted}>{obs.sourceText}</Text>
              </View>
            ))}
          </Card>
        ) : null}

        {note.historicalContext && note.historicalContext.length > 0 ? (
          <Card>
            <StatusBadge label="Past History & Home Meds" tone="warning" />
            {note.historicalContext.map((item, idx) => (
              <Text key={idx} style={styles.warningLine}>
                • {item}
              </Text>
            ))}
          </Card>
        ) : null}

        <Card>
          <StatusBadge label="Source Dictation" tone="warning" />
          <Text style={styles.line}>{note.transcript || transcript}</Text>
        </Card>

        <Card>
          <StatusBadge
            label={isSealed ? 'Audit Chain: Sealed (SHA-256)' : 'Unsealed Offline Draft'}
            tone={isSealed ? 'success' : 'warning'}
          />
          <Text style={styles.hashLabel}>SHA-256 Block Hash</Text>
          <Text style={styles.hash}>{note.auditHash || 'UNSEALED-OFFLINE'}</Text>
        </Card>
      </ScrollView>

      <View style={[styles.footer, { paddingBottom: spacing.lg + insets.bottom }]}>
        <Button
          title="Export PDF"
          onPress={() => navigation.navigate('Pdf', { note, transcript })}
        />
        <View style={styles.gap} />
        <Button title="Done" variant="outline" onPress={() => navigation.popToTop()} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.background },
  content: { padding: spacing.lg },
  label: {
    fontSize: font.small,
    color: colors.textMuted,
    textTransform: 'uppercase',
    fontWeight: '700',
    marginBottom: spacing.sm,
  },
  title: { fontSize: font.title, fontWeight: '700', color: colors.text, marginTop: spacing.sm, marginBottom: spacing.xs },
  line: { fontSize: font.body, color: colors.text, marginTop: spacing.xs, marginBottom: spacing.xs },
  alertLine: { fontSize: font.body, fontWeight: '700', color: colors.danger, marginTop: spacing.xs },
  vitalsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.sm },
  vitalTile: {
    minWidth: '46%',
    flexGrow: 1,
    padding: spacing.sm,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.background,
  },
  vitalTileAbnormal: { borderColor: colors.danger, backgroundColor: colors.dangerBg },
  vitalLabel: { fontSize: 12, fontWeight: '700', color: colors.textMuted },
  vitalValue: { fontSize: font.body, fontWeight: '800', color: colors.text, fontVariant: ['tabular-nums'], marginTop: 2 },
  vitalValueAbnormal: { color: colors.danger },
  warningLine: { fontSize: font.small, color: colors.text, marginTop: spacing.xs },
  obsRow: { marginTop: spacing.sm },
  obsTitle: { fontSize: font.body, fontWeight: '700', color: colors.text },
  muted: { fontSize: font.body, color: colors.textMuted },
  hashLabel: { fontSize: font.small, color: colors.textMuted, marginTop: spacing.sm },
  hash: { fontSize: font.small, fontFamily: 'monospace', color: colors.text, marginTop: spacing.xs },
  footer: { padding: spacing.lg, backgroundColor: colors.surface, borderTopWidth: 1, borderTopColor: colors.border },
  gap: { height: spacing.sm },
});
