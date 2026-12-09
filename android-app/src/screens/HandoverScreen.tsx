import React, { useState } from 'react';
import {
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import StatusBadge, { BadgeTone } from '../components/StatusBadge';
import TacticalButton from '../components/TacticalButton';
import TacticalCard from '../components/TacticalCard';
import { colors, font, radius, spacing, touchTargetMin } from '../theme';
import type { ProcessNoteResponse, VitalSigns } from '../types';

interface Props {
  encounter: ProcessNoteResponse | null;
  onGoCapture: () => void;
  onGoPatients: () => void;
  onGoLedger: () => void;
  onOpenPdf: () => void;
}

type VitalEval = {
  key: string;
  label: string;
  value: string;
  unit: string;
  severity: 'CRIT' | 'HIGH' | 'LOW' | 'NORM' | 'NONE';
  tone: BadgeTone;
  accent: string;
};

function evaluateVitals(v: VitalSigns): VitalEval[] {
  const cards: VitalEval[] = [];

  // Blood Pressure
  let bpSeverity: VitalEval['severity'] = 'NONE';
  let bpTone: BadgeTone = 'neutral';
  if (v.bp_systolic != null) {
    if (v.bp_systolic < 90) {
      bpSeverity = 'CRIT';
      bpTone = 'danger';
    } else if (v.bp_systolic >= 160 || (v.bp_diastolic ?? 0) >= 100) {
      bpSeverity = 'HIGH';
      bpTone = 'warning';
    } else {
      bpSeverity = 'NORM';
      bpTone = 'success';
    }
  }
  cards.push({
    key: 'bp',
    label: 'BLOOD PRESSURE',
    value: v.bp_systolic != null && v.bp_diastolic != null ? `${v.bp_systolic}/${v.bp_diastolic}` : '—',
    unit: 'mmHg',
    severity: bpSeverity,
    tone: bpTone,
    accent: colors.yellow,
  });

  // Heart Rate
  let hrSeverity: VitalEval['severity'] = 'NONE';
  let hrTone: BadgeTone = 'neutral';
  if (v.heart_rate != null) {
    if (v.heart_rate < 50 || v.heart_rate > 130) {
      hrSeverity = 'CRIT';
      hrTone = 'danger';
    } else if (v.heart_rate > 100) {
      hrSeverity = 'HIGH';
      hrTone = 'warning';
    } else if (v.heart_rate < 60) {
      hrSeverity = 'LOW';
      hrTone = 'warning';
    } else {
      hrSeverity = 'NORM';
      hrTone = 'success';
    }
  }
  cards.push({
    key: 'hr',
    label: 'HEART RATE',
    value: v.heart_rate != null ? String(v.heart_rate) : '—',
    unit: 'BPM',
    severity: hrSeverity,
    tone: hrTone,
    accent: colors.red,
  });

  // SpO2
  let spo2Severity: VitalEval['severity'] = 'NONE';
  let spo2Tone: BadgeTone = 'neutral';
  if (v.spo2 != null) {
    if (v.spo2 < 90) {
      spo2Severity = 'CRIT';
      spo2Tone = 'danger';
    } else if (v.spo2 < 94) {
      spo2Severity = 'LOW';
      spo2Tone = 'warning';
    } else {
      spo2Severity = 'NORM';
      spo2Tone = 'success';
    }
  }
  cards.push({
    key: 'spo2',
    label: 'SPO2 OXYGEN',
    value: v.spo2 != null ? `${v.spo2}%` : '—',
    unit: 'PULSE OX',
    severity: spo2Severity,
    tone: spo2Tone,
    accent: colors.green,
  });

  // Respiratory Rate
  let rrSeverity: VitalEval['severity'] = 'NONE';
  let rrTone: BadgeTone = 'neutral';
  if (v.respiratory_rate != null) {
    if (v.respiratory_rate < 10 || v.respiratory_rate > 28) {
      rrSeverity = 'CRIT';
      rrTone = 'danger';
    } else if (v.respiratory_rate > 20) {
      rrSeverity = 'HIGH';
      rrTone = 'warning';
    } else if (v.respiratory_rate < 12) {
      rrSeverity = 'LOW';
      rrTone = 'warning';
    } else {
      rrSeverity = 'NORM';
      rrTone = 'success';
    }
  }
  cards.push({
    key: 'rr',
    label: 'RESPIRATIONS',
    value: v.respiratory_rate != null ? String(v.respiratory_rate) : '—',
    unit: '/MIN',
    severity: rrSeverity,
    tone: rrTone,
    accent: colors.orange,
  });

  // GCS
  let gcsSeverity: VitalEval['severity'] = 'NONE';
  let gcsTone: BadgeTone = 'neutral';
  if (v.gcs != null) {
    if (v.gcs <= 8) {
      gcsSeverity = 'CRIT';
      gcsTone = 'danger';
    } else if (v.gcs < 15) {
      gcsSeverity = 'LOW';
      gcsTone = 'warning';
    } else {
      gcsSeverity = 'NORM';
      gcsTone = 'success';
    }
  }
  cards.push({
    key: 'gcs',
    label: 'GLASGOW GCS',
    value: v.gcs != null ? `${v.gcs}/15` : '—',
    unit: 'SCORE',
    severity: gcsSeverity,
    tone: gcsTone,
    accent: colors.purple,
  });

  // Blood Glucose
  let bglSeverity: VitalEval['severity'] = 'NONE';
  let bglTone: BadgeTone = 'neutral';
  if (v.blood_glucose != null) {
    if (v.blood_glucose < 60 || v.blood_glucose > 300) {
      bglSeverity = 'CRIT';
      bglTone = 'danger';
    } else if (v.blood_glucose < 70) {
      bglSeverity = 'LOW';
      bglTone = 'warning';
    } else if (v.blood_glucose > 180) {
      bglSeverity = 'HIGH';
      bglTone = 'warning';
    } else {
      bglSeverity = 'NORM';
      bglTone = 'success';
    }
  }
  cards.push({
    key: 'bgl',
    label: 'BLOOD GLUCOSE',
    value: v.blood_glucose != null ? String(v.blood_glucose) : '—',
    unit: 'mg/dL',
    severity: bglSeverity,
    tone: bglTone,
    accent: colors.cyan,
  });

  return cards;
}

function medStatusTone(status?: string): BadgeTone {
  switch (status) {
    case 'ADMINISTERED':
      return 'success';
    case 'NOT_ADMINISTERED':
    case 'WITHHELD':
      return 'danger';
    case 'PLANNED':
      return 'info';
    case 'UNCERTAIN':
    case 'NEEDS_REVIEW':
      return 'warning';
    default:
      return 'neutral';
  }
}

function obsStatusTone(status?: string): BadgeTone {
  if (status === 'PRESENT') return 'warning';
  if (status === 'NEGATED') return 'info';
  return 'purple';
}

const formatDisplayTime = (ts?: string | null) => {
  if (!ts) return 'On scene';
  if (!ts.includes('T')) return ts;
  try {
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return ts;
    return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  } catch {
    return ts;
  }
};

export default function HandoverScreen({
  encounter,
  onGoCapture,
  onGoPatients,
  onGoLedger,
  onOpenPdf,
}: Props) {
  const [showTranscript, setShowTranscript] = useState(false);
  const [showFhir, setShowFhir] = useState(false);

  if (!encounter) {
    return (
      <View style={styles.emptyWrap}>
        <TacticalCard accentColor={colors.yellow}>
          <StatusBadge label="NO ACTIVE RECORD" tone="warning" />
          <Text style={styles.emptyTitle}>No Clinical Handover Loaded</Text>
          <Text style={styles.emptyBody}>
            Dictate or type on-scene EMS notes in Capture, or load a sealed patient encounter from History.
          </Text>
          <View style={styles.emptyActions}>
            <TacticalButton title="Go to Capture" variant="yellow" onPress={onGoCapture} />
            <TacticalButton title="Browse Patients" variant="surface" onPress={onGoPatients} />
          </View>
        </TacticalCard>
      </View>
    );
  }

  const { clinical_data: clinical, fhir_bundle: fhir, audit_block: block, transcript, edge_metrics } = encounter;
  const pt = clinical.patient || {};
  const vitals0 = clinical.vitals && clinical.vitals.length > 0 ? clinical.vitals[0] : null;
  const vitalCards = vitals0 ? evaluateVitals(vitals0) : [];
  const observations = clinical.observations ?? [];
  const alerts = clinical.flags_or_allergies ?? [];

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      {/* TOP CRITICAL ALERTS & ALLERGIES BANNER */}
      {alerts.length > 0 ? (
        <View style={styles.alertBanner}>
          <Text style={styles.alertHeading}>CRITICAL CLINICAL ALERTS & ALLERGIES</Text>
          <View style={styles.alertChips}>
            {alerts.map((flag, idx) => (
              <View key={idx} style={styles.alertChip}>
                <Text style={styles.alertChipText}>{flag}</Text>
              </View>
            ))}
          </View>
        </View>
      ) : null}

      {/* DEMOGRAPHICS & TRANSFER STATUS */}
      <TacticalCard accentColor={colors.green}>
        <View style={styles.topMetaRow}>
          <StatusBadge label={encounter.encounter_id} tone="warning" />
          <StatusBadge label={pt.transfer_status || 'FIELD TRANSFERRED'} tone="success" />
          {block ? <StatusBadge label={`SEAL #${block.index}`} tone="info" /> : null}
        </View>

        <Text style={styles.complaintText}>
          {pt.chief_complaint || 'Acute EMS Presentation'}
        </Text>

        <View style={styles.demoGrid}>
          <View style={styles.demoCell}>
            <Text style={styles.demoLabel}>PATIENT</Text>
            <Text style={styles.demoVal}>
              {pt.age ? `${pt.age} Y/O` : 'Adult'} • {pt.gender || 'Unknown'}
            </Text>
          </View>
          <View style={styles.demoCell}>
            <Text style={styles.demoLabel}>UNIT CALLSIGN</Text>
            <Text style={styles.demoVal}>{pt.call_sign_or_unit || 'Medic 1'}</Text>
          </View>
          {clinical.record_start_time ? (
            <View style={styles.demoCell}>
              <Text style={styles.demoLabel}>RECORD START</Text>
              <Text style={styles.demoVal}>{clinical.record_start_time}</Text>
            </View>
          ) : null}
        </View>

        {edge_metrics ? (
          <View style={styles.telemetryRow}>
            {edge_metrics.asr_engine ? (
              <Text style={styles.telemetryChip}>ASR: {String(edge_metrics.asr_engine)}</Text>
            ) : null}
            <Text style={styles.telemetryChip}>
              NLP: {String(edge_metrics.text_to_json_engine || edge_metrics.slm_engine || 'field-to-record')}
            </Text>
            <Text style={styles.telemetryChip}>{Math.round(encounter.processing_time_ms || 0)} ms</Text>
          </View>
        ) : null}
      </TacticalCard>

      {/* PHYSIOLOGICAL VITAL SIGNS */}
      <View style={styles.sectionHeader}>
        <Text style={styles.sectionTitle}>PHYSIOLOGICAL VITAL SIGNS</Text>
        <Text style={styles.sectionMeta}>
          {vitals0?.timestamp ? formatDisplayTime(vitals0.timestamp) : 'ON SCENE'}
        </Text>
      </View>

      {vitalCards.length > 0 ? (
        <View style={styles.vitalsGrid}>
          {vitalCards.map(vc => (
            <View
              key={vc.key}
              style={[styles.vitalCard, { borderTopColor: vc.accent }]}>
              <View style={styles.vitalTop}>
                <Text style={styles.vitalLabel}>{vc.label}</Text>
                {vc.severity !== 'NONE' ? (
                  <StatusBadge label={vc.severity} tone={vc.tone} />
                ) : null}
              </View>
              <Text style={styles.vitalValue}>{vc.value}</Text>
              <Text style={styles.vitalUnit}>{vc.unit}</Text>
            </View>
          ))}
        </View>
      ) : (
        <TacticalCard>
          <Text style={styles.mutedLine}>No physiological vital signs recorded in transcript.</Text>
        </TacticalCard>
      )}

      {/* MEDICATIONS */}
      <View style={styles.sectionHeader}>
        <Text style={styles.sectionTitle}>
          MEDICATIONS & FLUIDS ({clinical.medications?.length || 0})
        </Text>
      </View>
      {clinical.medications && clinical.medications.length > 0 ? (
        clinical.medications.map((m, idx) => (
          <TacticalCard key={idx} accentColor={colors.cyan}>
            <View style={styles.itemHeader}>
              <Text style={styles.itemTitle}>{m.name}</Text>
              <StatusBadge label={(m.status || 'ADMINISTERED').replace(/_/g, ' ')} tone={medStatusTone(m.status)} />
            </View>
            <View style={styles.badgeRow}>
              <StatusBadge
                label={m.dose ? `${m.dose} ${m.unit || ''}`.trim() : 'Dose Unspecified'}
                tone="warning"
              />
              <StatusBadge label={m.route || 'Route Unspecified'} tone="info" />
              <StatusBadge
                label={m.relative_time_phrase || formatDisplayTime(m.timestamp)}
                tone="neutral"
              />
            </View>
            {m.reason ? (
              <Text style={styles.detailLine}>Indication: {m.reason}</Text>
            ) : null}
            {m.raw_term ? (
              <Text style={styles.verbatimLine}>Spoken: "{m.raw_term}"</Text>
            ) : null}
            {m.warnings && m.warnings.length > 0 ? (
              <View style={styles.warningRow}>
                {m.warnings.map((w, wIdx) => (
                  <StatusBadge key={wIdx} label={w} tone="danger" />
                ))}
              </View>
            ) : null}
          </TacticalCard>
        ))
      ) : (
        <TacticalCard>
          <Text style={styles.mutedLine}>No medications documented in this encounter.</Text>
        </TacticalCard>
      )}

      {/* INVASIVE PROCEDURES */}
      <View style={styles.sectionHeader}>
        <Text style={styles.sectionTitle}>
          PROCEDURES & INTERVENTIONS ({clinical.procedures?.length || 0})
        </Text>
      </View>
      {clinical.procedures && clinical.procedures.length > 0 ? (
        clinical.procedures.map((p, idx) => (
          <TacticalCard key={idx} accentColor={colors.green}>
            <View style={styles.itemHeader}>
              <Text style={styles.itemTitle}>{p.name}</Text>
              <StatusBadge
                label={p.status || (p.success === false ? 'ATTEMPTED' : 'PERFORMED')}
                tone={p.success === false ? 'danger' : 'success'}
              />
            </View>
            <Text style={styles.detailLine}>
              Site: {p.site || 'Standard anatomic site'}
            </Text>
            {p.details ? <Text style={styles.detailLine}>{p.details}</Text> : null}
            <View style={styles.badgeRow}>
              <StatusBadge
                label={p.relative_time_phrase || formatDisplayTime(p.timestamp)}
                tone="neutral"
              />
              {p.confirmation_time ? (
                <StatusBadge label={`CONFIRMED ${p.confirmation_time}`} tone="info" />
              ) : null}
            </View>
          </TacticalCard>
        ))
      ) : (
        <TacticalCard>
          <Text style={styles.mutedLine}>No invasive procedures recorded.</Text>
        </TacticalCard>
      )}

      {/* CLINICAL OBSERVATIONS (PRESENT / NEGATED / UNCERTAIN) */}
      {observations.length > 0 ? (
        <>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>
              CLINICAL OBSERVATIONS ({observations.length})
            </Text>
          </View>
          <TacticalCard accentColor={colors.purple}>
            {observations.map(obs => (
              <View key={obs.observation_id} style={styles.obsRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.obsText}>{obs.observation}</Text>
                  {obs.event_time ? (
                    <Text style={styles.obsTime}>Time: {obs.event_time}</Text>
                  ) : null}
                </View>
                <StatusBadge label={obs.status} tone={obsStatusTone(obs.status)} />
              </View>
            ))}
          </TacticalCard>
        </>
      ) : null}

      {/* OBJECTIVE NARRATIVE */}
      <TacticalCard accentColor={colors.yellow}>
        <Text style={styles.sectionTitle}>OBJECTIVE CLINICAL NARRATIVE</Text>
        <Text style={styles.narrativeText}>
          {clinical.narrative_summary || 'No clinical narrative synthesized.'}
        </Text>
      </TacticalCard>

      {/* EXPANDABLE RAW TRANSCRIPT */}
      <TacticalCard>
        <TouchableOpacity
          onPress={() => setShowTranscript(prev => !prev)}
          style={styles.collapseHeader}
          accessibilityRole="button">
          <Text style={styles.sectionTitle}>RAW TRANSCRIPT / INPUT TEXT</Text>
          <StatusBadge label={showTranscript ? 'HIDE' : 'EXPAND'} tone="neutral" />
        </TouchableOpacity>
        {showTranscript ? (
          <Text style={styles.codeBlock}>{transcript || 'No raw transcript saved.'}</Text>
        ) : null}
      </TacticalCard>

      {/* EXPANDABLE FHIR BUNDLE INSPECTOR */}
      <TacticalCard>
        <TouchableOpacity
          onPress={() => setShowFhir(prev => !prev)}
          style={styles.collapseHeader}
          accessibilityRole="button">
          <View>
            <Text style={styles.sectionTitle}>HL7 FHIR-LITE PAYLOAD</Text>
            <Text style={styles.fhirMeta}>
              {fhir ? `${fhir.id} • ${fhir.total} resources` : `bundle-${encounter.encounter_id}`}
            </Text>
          </View>
          <StatusBadge label={showFhir ? 'HIDE JSON' : 'INSPECT'} tone="info" />
        </TouchableOpacity>
        {showFhir ? (
          <Text style={styles.codeBlock}>
            {JSON.stringify(fhir ?? clinical.structured_events_json ?? clinical, null, 2)}
          </Text>
        ) : null}
      </TacticalCard>

      {/* HANDOVER ACTION BAR */}
      <View style={styles.actionBar}>
        <TacticalButton
          title="Handover PDF / Share / Print"
          variant="yellow"
          onPress={onOpenPdf}
        />
        <TacticalButton
          title="Inspect SHA-256 Audit Ledger"
          variant="surface"
          onPress={onGoLedger}
        />
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.md, paddingBottom: spacing.xl * 2 },
  emptyWrap: { flex: 1, backgroundColor: colors.background, padding: spacing.lg, justifyContent: 'center' },
  emptyTitle: { fontSize: font.title, fontWeight: '900', color: colors.text, marginTop: spacing.sm },
  emptyBody: { fontSize: font.small, color: colors.textMuted, marginTop: spacing.xs, lineHeight: 20 },
  emptyActions: { marginTop: spacing.lg, gap: spacing.sm },
  alertBanner: {
    backgroundColor: colors.redDim,
    borderWidth: 2.5,
    borderColor: colors.red,
    borderRadius: radius.md,
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  alertHeading: {
    color: colors.red,
    fontSize: font.small,
    fontWeight: '900',
    letterSpacing: 0.8,
    marginBottom: spacing.sm,
  },
  alertChips: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs },
  alertChip: {
    backgroundColor: colors.red,
    paddingHorizontal: spacing.sm,
    paddingVertical: 4,
    borderRadius: radius.sm,
  },
  alertChipText: { color: '#FFFFFF', fontSize: font.small, fontWeight: '800' },
  topMetaRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, marginBottom: spacing.sm },
  complaintText: { fontSize: font.heading, fontWeight: '900', color: colors.text, marginBottom: spacing.sm },
  demoGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.md },
  demoCell: { minWidth: '42%' },
  demoLabel: { fontSize: font.micro, fontWeight: '800', color: colors.textMuted, letterSpacing: 0.6 },
  demoVal: { fontSize: font.body, fontWeight: '800', color: colors.text, marginTop: 2 },
  telemetryRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
    marginTop: spacing.md,
    paddingTop: spacing.sm,
    borderTopWidth: 1.5,
    borderTopColor: colors.border,
  },
  telemetryChip: {
    fontSize: font.micro,
    fontFamily: 'monospace',
    fontWeight: '700',
    color: colors.cyan,
    backgroundColor: colors.surfaceInset,
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: 4,
  },
  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: spacing.sm,
    marginBottom: spacing.sm,
  },
  sectionTitle: {
    fontSize: font.small,
    fontWeight: '900',
    color: colors.textSecondary,
    letterSpacing: 0.8,
  },
  sectionMeta: { fontSize: font.micro, fontFamily: 'monospace', color: colors.textMuted },
  vitalsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginBottom: spacing.md,
  },
  vitalCard: {
    width: '48.5%',
    backgroundColor: colors.surface,
    borderWidth: 2,
    borderColor: colors.border,
    borderTopWidth: 4,
    borderRadius: radius.md,
    padding: spacing.md,
  },
  vitalTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: 4,
  },
  vitalLabel: { fontSize: 10, fontWeight: '800', color: colors.textMuted, flex: 1 },
  vitalValue: {
    fontSize: font.heading,
    fontWeight: '900',
    fontFamily: 'monospace',
    color: colors.text,
    marginTop: spacing.xs,
  },
  vitalUnit: { fontSize: font.micro, fontWeight: '700', color: colors.textDim },
  mutedLine: { fontSize: font.small, color: colors.textMuted, fontStyle: 'italic' },
  itemHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: spacing.sm,
    marginBottom: spacing.sm,
  },
  itemTitle: { flex: 1, fontSize: font.title, fontWeight: '900', color: colors.text },
  badgeRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, marginBottom: spacing.xs },
  detailLine: { fontSize: font.small, color: colors.textSecondary, marginTop: 4 },
  verbatimLine: {
    fontSize: font.small,
    fontFamily: 'monospace',
    color: colors.textMuted,
    backgroundColor: colors.surfaceInset,
    padding: spacing.sm,
    borderRadius: radius.sm,
    marginTop: spacing.xs,
  },
  warningRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, marginTop: spacing.sm },
  obsRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: spacing.xs,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  obsText: { fontSize: font.body, fontWeight: '700', color: colors.text },
  obsTime: { fontSize: font.micro, fontFamily: 'monospace', color: colors.textMuted },
  narrativeText: {
    fontSize: font.body,
    color: colors.textSecondary,
    lineHeight: 22,
    marginTop: spacing.xs,
  },
  collapseHeader: {
    minHeight: touchTargetMin,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  fhirMeta: { fontSize: font.micro, fontFamily: 'monospace', color: colors.textMuted, marginTop: 2 },
  codeBlock: {
    fontSize: font.small,
    fontFamily: 'monospace',
    color: colors.cyan,
    backgroundColor: colors.surfaceInset,
    padding: spacing.md,
    borderRadius: radius.sm,
    marginTop: spacing.sm,
    lineHeight: 19,
  },
  actionBar: { gap: spacing.sm, marginTop: spacing.sm },
});
