import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  TouchableOpacity,
  View,
  Text,
  StyleSheet,
} from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { ClinicalNote, RootStackParamList } from '../types';
import { extractNote } from '../api';
import { saveHistoryItem } from '../storage';
import Button from '../components/Button';
import Card from '../components/Card';
import ErrorState from '../components/ErrorState';
import StatusBadge from '../components/StatusBadge';
import { colors, spacing, font, radius } from '../theme';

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

const eventTone = (status?: string): 'success' | 'warning' => {
  const value = status?.toLowerCase() || '';
  return /administered|completed|performed|given/.test(value) ? 'success' : 'warning';
};

export default function NoteScreen({ navigation, route }: Props) {
  const { transcript, savedNote } = route.params;
  const insets = useSafeAreaInsets();
  const [note, setNote] = useState<ClinicalNote | null>(savedNote ?? null);
  const [error, setError] = useState<string | null>(null);
  const [showTranscript, setShowTranscript] = useState(false);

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
          status: n.auditHash === 'UNSEALED-OFFLINE' ? 'pending' : 'verified',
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
    try {
      await saveHistoryItem({
        id: `DRAFT-${Date.now()}`,
        title: transcript.length > 64 ? `${transcript.slice(0, 61)}...` : transcript,
        time: new Date().toISOString(),
        status: 'pending',
        transcript,
      });
      Alert.alert('Saved locally', 'Transcript queued offline for extraction when the server reconnects.');
      navigation.popToTop();
    } catch (e) {
      Alert.alert('Could not save draft', String(e));
    }
  };

  if (error) {
    return (
      <View style={styles.container}>
        <ScrollView contentContainerStyle={styles.content}>
          <ErrorState message={error} onRetry={load} />
          <Button title="SAVE OFFLINE DRAFT" variant="outline" onPress={handleSaveDraft} />
        </ScrollView>
      </View>
    );
  }

  if (!note) {
    return (
      <View style={styles.center}>
        <ActivityIndicator color={colors.primary} size="large" />
        <Text style={styles.loadingText}>Extracting structured handover…</Text>
      </View>
    );
  }

  const isSealed = Boolean(note.auditHash?.trim()) && note.auditHash !== 'UNSEALED-OFFLINE';
  const sourceTranscript = note.transcript || transcript;
  const shortHash = note.auditHash
    ? `${note.auditHash.slice(0, 20)}${note.auditHash.length > 32 ? `…${note.auditHash.slice(-10)}` : ''}`
    : 'UNSEALED-OFFLINE';

  return (
    <View style={styles.container}>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.kicker}>STRUCTURED HANDOVER</Text>
        <Text style={styles.title}>{summarize(note)}</Text>

        <Card style={styles.identityCard}>
          <View style={styles.identityRow}>
            <Text style={styles.identityLabel}>INCIDENT</Text>
            <Text style={styles.identityValue}>{note.encounterId || 'Not assigned'}</Text>
          </View>
          {note.unit ? (
            <View style={styles.identityRow}>
              <Text style={styles.identityLabel}>UNIT</Text>
              <Text style={styles.identityValue}>{note.unit}</Text>
            </View>
          ) : null}
          {note.clinician ? (
            <View style={styles.identityRow}>
              <Text style={styles.identityLabel}>CLINICIAN</Text>
              <Text style={styles.identityValue}>{note.clinician}</Text>
            </View>
          ) : null}
          {note.timestamp ? (
            <View style={styles.identityRow}>
              <Text style={styles.identityLabel}>TIME</Text>
              <Text style={styles.identityValue}>{note.timestamp}</Text>
            </View>
          ) : null}
        </Card>

        {note.alerts && note.alerts.length > 0 ? (
          <Card style={styles.alertCard}>
            <StatusBadge label="CRITICAL ALERTS / ALLERGIES" tone="danger" />
            {note.alerts.map((alertText, idx) => (
              <Text key={idx} style={styles.alertLine}>! {alertText}</Text>
            ))}
          </Card>
        ) : null}

        {note.vitals && note.vitals.length > 0 ? (
          <Card>
            <View style={styles.sectionHeader}>
              <Text style={styles.sectionTitle}>VITAL SIGNS</Text>
              <StatusBadge
                label={note.vitals.some(v => v.abnormal) ? 'REVIEW' : 'RECORDED'}
                tone={note.vitals.some(v => v.abnormal) ? 'warning' : 'success'}
              />
            </View>
            <View style={styles.vitalsGrid}>
              {note.vitals.map((v, idx) => (
                <View key={idx} style={[styles.vitalTile, v.abnormal && styles.vitalTileAbnormal]}>
                  <Text style={styles.vitalLabel}>{v.label}</Text>
                  <Text style={[styles.vitalValue, v.abnormal && styles.vitalValueAbnormal]}>
                    {v.value} {v.unit}
                  </Text>
                  {v.abnormal ? <Text style={styles.abnormalFlag}>OUT OF RANGE</Text> : null}
                </View>
              ))}
            </View>
          </Card>
        ) : null}

        {note.warnings && note.warnings.length > 0 ? (
          <Card style={styles.warningCard}>
            <StatusBadge label="REVIEW FLAGS" tone="warning" />
            {note.warnings.map((warning, idx) => (
              <Text key={idx} style={styles.bodyLine}>• {warning}</Text>
            ))}
          </Card>
        ) : null}

        <Text style={styles.sectionTitle}>MEDICATIONS & PROCEDURES</Text>
        {note.entry.length === 0 ? (
          <Card>
            <StatusBadge label="NO EVENTS EXTRACTED" tone="warning" />
            <Text style={styles.bodyLine}>
              No medication or procedure events were matched. Source dictation is preserved for review and PDF export.
            </Text>
          </Card>
        ) : (
          note.entry.map((entry, index) => (
            <Card key={index}>
              {entry.resource === 'MedicationAdministration' ? (
                <>
                  <StatusBadge label={entry.status || 'MEDICATION'} tone={eventTone(entry.status)} />
                  <Text style={styles.eventTitle}>{entry.drug}</Text>
                  <View style={styles.eventDetails}>
                    <Text style={styles.detailLabel}>DOSE</Text>
                    <Text style={styles.detailValue}>
                      {entry.dosage.value !== null && entry.dosage.value !== undefined
                        ? `${entry.dosage.value} ${entry.dosage.unit}`
                        : 'Unspecified'}
                    </Text>
                  </View>
                  <View style={styles.eventDetails}>
                    <Text style={styles.detailLabel}>ROUTE</Text>
                    <Text style={styles.detailValue}>{entry.dosage.route || 'Unspecified'}</Text>
                  </View>
                  {entry.reason ? <Text style={styles.bodyLine}>Reason: {entry.reason}</Text> : null}
                  <Text style={styles.bodyLine}>Time: {entry.effectiveTime}</Text>
                </>
              ) : (
                <>
                  <StatusBadge label={entry.status || 'PROCEDURE'} tone={eventTone(entry.status)} />
                  <Text style={styles.eventTitle}>{entry.name}</Text>
                  {entry.details ? <Text style={styles.bodyLine}>{entry.details}</Text> : null}
                  <Text style={styles.bodyLine}>Time: {entry.performedTime}</Text>
                  {entry.confirmationTime ? (
                    <Text style={styles.bodyLine}>Confirmed: {entry.confirmationTime}</Text>
                  ) : null}
                </>
              )}
            </Card>
          ))
        )}

        {note.observations && note.observations.length > 0 ? (
          <Card>
            <Text style={styles.sectionTitle}>CLINICAL OBSERVATIONS</Text>
            {note.observations.map((observation, idx) => (
              <View key={idx} style={styles.observation}>
                <Text style={styles.eventTitle}>
                  {observation.observation} — {observation.status}
                </Text>
                <Text style={styles.bodyLine}>{observation.sourceText}</Text>
              </View>
            ))}
          </Card>
        ) : null}

        {note.historicalContext && note.historicalContext.length > 0 ? (
          <Card>
            <Text style={styles.sectionTitle}>HISTORY & HOME MEDICATIONS</Text>
            {note.historicalContext.map((item, idx) => (
              <Text key={idx} style={styles.bodyLine}>• {item}</Text>
            ))}
          </Card>
        ) : null}

        <Card>
          <TouchableOpacity
            style={styles.expandRow}
            onPress={() => setShowTranscript(value => !value)}
            accessibilityRole="button"
            accessibilityState={{ expanded: showTranscript }}
            accessibilityLabel={showTranscript ? 'Hide source dictation' : 'Show source dictation'}>
            <Text style={styles.sectionTitle}>SOURCE DICTATION</Text>
            <Text style={styles.expandLabel}>{showTranscript ? 'HIDE −' : 'SHOW +'}</Text>
          </TouchableOpacity>
          {showTranscript ? <Text style={styles.bodyLine}>{sourceTranscript}</Text> : null}
        </Card>

        <Card style={styles.auditCard}>
          <StatusBadge
            label={isSealed ? 'AUDIT CHAIN SEALED · SHA-256' : 'UNSEALED OFFLINE DRAFT'}
            tone={isSealed ? 'success' : 'warning'}
          />
          <Text style={styles.hashLabel}>INTEGRITY HASH</Text>
          <Text style={styles.hash} accessibilityLabel={note.auditHash || 'Unsealed offline draft'}>
            {shortHash}
          </Text>
        </Card>
      </ScrollView>

      <View style={[styles.footer, { paddingBottom: spacing.md + insets.bottom }]}>
        <Button
          title="EXPORT HANDOVER PDF"
          onPress={() => navigation.navigate('Pdf', { note, transcript })}
        />
        <Button title="DONE" variant="outline" onPress={() => navigation.popToTop()} />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.background, gap: spacing.md },
  content: { padding: spacing.md, paddingBottom: spacing.xl },
  kicker: { fontSize: font.small, color: colors.primary, fontWeight: '900', letterSpacing: 0.8 },
  title: { fontSize: font.heading, lineHeight: 34, fontWeight: '900', color: colors.text, marginVertical: spacing.sm },
  loadingText: { color: colors.textMuted, fontSize: font.body },
  identityCard: { borderLeftWidth: 4, borderLeftColor: colors.primary },
  identityRow: { flexDirection: 'row', justifyContent: 'space-between', gap: spacing.sm, paddingVertical: spacing.xs },
  identityLabel: { color: colors.textMuted, fontSize: font.small, fontWeight: '800', letterSpacing: 0.5 },
  identityValue: { color: colors.text, fontSize: font.small, fontWeight: '700', textAlign: 'right', flexShrink: 1 },
  alertCard: { borderColor: colors.danger, backgroundColor: colors.dangerBg },
  alertLine: { fontSize: font.body, fontWeight: '800', color: colors.danger, marginTop: spacing.sm, lineHeight: 23 },
  sectionHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing.sm },
  sectionTitle: { fontSize: font.title, lineHeight: 28, fontWeight: '900', color: colors.text },
  vitalsGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm, marginTop: spacing.md },
  vitalTile: {
    width: '48%',
    minHeight: 84,
    flexGrow: 1,
    padding: spacing.md,
    borderRadius: radius.sm,
    borderWidth: 1.5,
    borderColor: colors.border,
    backgroundColor: colors.surfaceRaised,
  },
  vitalTileAbnormal: { borderColor: colors.danger, backgroundColor: colors.dangerBg },
  vitalLabel: { fontSize: font.small, fontWeight: '800', color: colors.textMuted },
  vitalValue: { fontSize: font.title, lineHeight: 28, fontWeight: '900', color: colors.text, fontVariant: ['tabular-nums'], marginTop: spacing.xs },
  vitalValueAbnormal: { color: colors.danger },
  abnormalFlag: { color: colors.danger, fontSize: 11, fontWeight: '900', marginTop: spacing.xs },
  warningCard: { borderColor: colors.warning },
  bodyLine: { fontSize: font.body, color: colors.text, marginTop: spacing.sm, lineHeight: 24 },
  eventTitle: { fontSize: font.title, lineHeight: 28, fontWeight: '900', color: colors.text, marginTop: spacing.sm },
  eventDetails: { flexDirection: 'row', alignItems: 'center', gap: spacing.md, marginTop: spacing.sm },
  detailLabel: { minWidth: 64, color: colors.textMuted, fontSize: font.small, fontWeight: '800' },
  detailValue: { color: colors.text, fontSize: font.body, fontWeight: '800' },
  observation: { paddingTop: spacing.sm, marginTop: spacing.sm, borderTopWidth: 1, borderTopColor: colors.border },
  expandRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing.sm, minHeight: 42 },
  expandLabel: { fontSize: font.small, color: colors.primary, fontWeight: '900' },
  auditCard: { borderColor: colors.success },
  hashLabel: { fontSize: font.small, color: colors.textMuted, marginTop: spacing.md, fontWeight: '800' },
  hash: { fontSize: font.small, fontFamily: 'monospace', color: colors.text, marginTop: spacing.xs },
  footer: { padding: spacing.md, backgroundColor: colors.surface, borderTopWidth: 1.5, borderTopColor: colors.border, gap: spacing.sm },
});
