import React, { useState } from 'react';
import {
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { downloadResilientPdf } from '../api';
import ActionButton from '../components/ActionButton';
import SectionCard from '../components/SectionCard';
import StatusBadge, { BadgeTone } from '../components/StatusBadge';
import { printPdf, sharePdf } from '../native/emsPdf';
import { colors, font, radius, spacing, touchTargetMin } from '../theme';
import type { ProcessNoteResponse, VitalSigns } from '../types';

interface Props {
  encounter: ProcessNoteResponse | null;
  serverUrl: string;
  onGoRecord: () => void;
  onGoPatients: () => void;
  onOpenPdf: () => void;
}

type VitalDisplay = {
  key: string;
  label: string;
  value: string;
  unit: string;
  flag: 'CRIT' | 'HIGH' | 'LOW' | 'Normal' | null;
  level: 'danger' | 'warning' | 'normal' | 'none';
};

function evaluateVitals(v: VitalSigns): VitalDisplay[] {
  const rows: VitalDisplay[] = [];

  // Blood Pressure
  let bpFlag: VitalDisplay['flag'] = null;
  let bpLevel: VitalDisplay['level'] = 'none';
  if (v.bp_systolic != null) {
    if (v.bp_systolic < 90) {
      bpFlag = 'CRIT';
      bpLevel = 'danger';
    } else if (v.bp_systolic >= 160 || (v.bp_diastolic ?? 0) >= 100) {
      bpFlag = 'HIGH';
      bpLevel = 'warning';
    } else {
      bpFlag = 'Normal';
      bpLevel = 'normal';
    }
  }
  rows.push({
    key: 'bp',
    label: 'BP',
    value: v.bp_systolic != null && v.bp_diastolic != null ? `${v.bp_systolic}/${v.bp_diastolic}` : '—',
    unit: 'mmHg',
    flag: bpFlag,
    level: bpLevel,
  });

  // Heart Rate
  let hrFlag: VitalDisplay['flag'] = null;
  let hrLevel: VitalDisplay['level'] = 'none';
  if (v.heart_rate != null) {
    if (v.heart_rate < 50 || v.heart_rate > 130) {
      hrFlag = 'CRIT';
      hrLevel = 'danger';
    } else if (v.heart_rate > 100) {
      hrFlag = 'HIGH';
      hrLevel = 'warning';
    } else if (v.heart_rate < 60) {
      hrFlag = 'LOW';
      hrLevel = 'warning';
    } else {
      hrFlag = 'Normal';
      hrLevel = 'normal';
    }
  }
  rows.push({
    key: 'hr',
    label: 'HR',
    value: v.heart_rate != null ? String(v.heart_rate) : '—',
    unit: 'bpm',
    flag: hrFlag,
    level: hrLevel,
  });

  // SpO2
  let spo2Flag: VitalDisplay['flag'] = null;
  let spo2Level: VitalDisplay['level'] = 'none';
  if (v.spo2 != null) {
    if (v.spo2 < 90) {
      spo2Flag = 'CRIT';
      spo2Level = 'danger';
    } else if (v.spo2 < 94) {
      spo2Flag = 'LOW';
      spo2Level = 'warning';
    } else {
      spo2Flag = 'Normal';
      spo2Level = 'normal';
    }
  }
  rows.push({
    key: 'spo2',
    label: 'SpO2',
    value: v.spo2 != null ? `${v.spo2}%` : '—',
    unit: 'Pulse Ox',
    flag: spo2Flag,
    level: spo2Level,
  });

  // Respiratory Rate
  let rrFlag: VitalDisplay['flag'] = null;
  let rrLevel: VitalDisplay['level'] = 'none';
  if (v.respiratory_rate != null) {
    if (v.respiratory_rate < 10 || v.respiratory_rate > 28) {
      rrFlag = 'CRIT';
      rrLevel = 'danger';
    } else if (v.respiratory_rate > 20) {
      rrFlag = 'HIGH';
      rrLevel = 'warning';
    } else if (v.respiratory_rate < 12) {
      rrFlag = 'LOW';
      rrLevel = 'warning';
    } else {
      rrFlag = 'Normal';
      rrLevel = 'normal';
    }
  }
  rows.push({
    key: 'rr',
    label: 'RR',
    value: v.respiratory_rate != null ? String(v.respiratory_rate) : '—',
    unit: '/min',
    flag: rrFlag,
    level: rrLevel,
  });

  // GCS
  let gcsFlag: VitalDisplay['flag'] = null;
  let gcsLevel: VitalDisplay['level'] = 'none';
  if (v.gcs != null) {
    if (v.gcs <= 8) {
      gcsFlag = 'CRIT';
      gcsLevel = 'danger';
    } else if (v.gcs < 15) {
      gcsFlag = 'LOW';
      gcsLevel = 'warning';
    } else {
      gcsFlag = 'Normal';
      gcsLevel = 'normal';
    }
  }
  rows.push({
    key: 'gcs',
    label: 'GCS',
    value: v.gcs != null ? `${v.gcs}/15` : '—',
    unit: 'Score',
    flag: gcsFlag,
    level: gcsLevel,
  });

  // Blood Glucose
  let bglFlag: VitalDisplay['flag'] = null;
  let bglLevel: VitalDisplay['level'] = 'none';
  if (v.blood_glucose != null) {
    if (v.blood_glucose < 60 || v.blood_glucose > 300) {
      bglFlag = 'CRIT';
      bglLevel = 'danger';
    } else if (v.blood_glucose < 70) {
      bglFlag = 'LOW';
      bglLevel = 'warning';
    } else if (v.blood_glucose > 180) {
      bglFlag = 'HIGH';
      bglLevel = 'warning';
    } else {
      bglFlag = 'Normal';
      bglLevel = 'normal';
    }
  }
  rows.push({
    key: 'bgl',
    label: 'Glucose',
    value: v.blood_glucose != null ? String(v.blood_glucose) : '—',
    unit: 'mg/dL',
    flag: bglFlag,
    level: bglLevel,
  });

  return rows;
}

function formatMedStatus(status?: string): { text: string; tone: BadgeTone } {
  switch (status) {
    case 'NOT_ADMINISTERED':
      return { text: 'Not Administered', tone: 'danger' };
    case 'WITHHELD':
      return { text: 'Withheld', tone: 'danger' };
    case 'PLANNED':
      return { text: 'Planned', tone: 'primary' };
    case 'UNCERTAIN':
    case 'NEEDS_REVIEW':
      return { text: 'Needs Review', tone: 'warning' };
    case 'ADMINISTERED':
    default:
      return { text: 'Administered', tone: 'success' };
  }
}

function formatObsStatus(status?: string): { text: string; tone: BadgeTone } {
  if (status === 'NEGATED') return { text: 'Negated', tone: 'neutral' };
  if (status === 'UNCERTAIN') return { text: 'Uncertain', tone: 'warning' };
  return { text: 'Present', tone: 'primary' };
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
  serverUrl,
  onGoRecord,
  onGoPatients,
  onOpenPdf,
}: Props) {
  const [showTranscript, setShowTranscript] = useState(false);
  const [showFhir, setShowFhir] = useState(false);
  const [quickBusy, setQuickBusy] = useState<'share' | 'print' | null>(null);

  if (!encounter) {
    return (
      <View style={styles.emptyWrap}>
        <SectionCard>
          <Text style={styles.emptyTitle}>No Handover Record Loaded</Text>
          <Text style={styles.emptyBody}>
            Record dictation or process notes in the Record tab, or select an existing encounter from Patients.
          </Text>
          <View style={styles.emptyActions}>
            <ActionButton title="Go to Record" variant="primary" onPress={onGoRecord} />
            <ActionButton title="Browse Patients" variant="secondary" onPress={onGoPatients} />
          </View>
        </SectionCard>
      </View>
    );
  }

  const { clinical_data: clinical, fhir_bundle: fhir, transcript } = encounter;
  const pt = clinical.patient || {};
  const vitals0 = clinical.vitals && clinical.vitals.length > 0 ? clinical.vitals[0] : null;
  const vitalCards = vitals0 ? evaluateVitals(vitals0) : [];
  const observations = clinical.observations ?? [];
  const alerts = clinical.flags_or_allergies ?? [];
  const medications = clinical.medications ?? [];
  const procedures = clinical.procedures ?? [];
  const fhirBundleId = fhir?.id || `bundle-${encounter.encounter_id}`;

  const handleQuickPdfAction = async (mode: 'share' | 'print') => {
    if (quickBusy) return;
    setQuickBusy(mode);
    try {
      const pdf = await downloadResilientPdf({
        encounterId: encounter.encounter_id,
        clinicalData: clinical,
        auditBlock: encounter.audit_block,
        callSign: pt.call_sign_or_unit || 'Medic 1',
        fhirBundleId,
        transcript,
        serverUrl,
      });
      if (mode === 'share') {
        await sharePdf(pdf.filePath, `MedicScribe Handover ${encounter.encounter_id}`);
      } else {
        await printPdf(pdf.filePath, `MedicScribe_${encounter.encounter_id}`);
      }
    } catch (err: any) {
      Alert.alert(
        mode === 'share' ? 'Share Failed' : 'Print Failed',
        err?.message ?? 'Could not retrieve or prepare handover PDF.',
      );
    } finally {
      setQuickBusy(null);
    }
  };

  return (
    <ScrollView style={styles.container} contentContainerStyle={styles.content}>
      {alerts.length > 0 ? (
        <View style={styles.alertBanner}>
          <Text style={styles.alertTitle}>Allergies & Critical Alerts</Text>
          <View style={styles.alertList}>
            {alerts.map((flag, idx) => (
              <Text key={idx} style={styles.alertItem}>
                • {flag}
              </Text>
            ))}
          </View>
        </View>
      ) : null}

      <SectionCard>
        <Text style={styles.complaintText}>
          {pt.chief_complaint || 'Acute EMS Presentation'}
        </Text>

        <View style={styles.metaGrid}>
          <View style={styles.metaCell}>
            <Text style={styles.metaLabel}>Age / Sex</Text>
            <Text style={styles.metaVal}>
              {pt.age ? `${pt.age} y/o` : 'Adult'} · {pt.gender || 'Unknown'}
            </Text>
          </View>
          <View style={styles.metaCell}>
            <Text style={styles.metaLabel}>Unit</Text>
            <Text style={styles.metaVal}>{pt.call_sign_or_unit || 'Medic 1'}</Text>
          </View>
          <View style={styles.metaCell}>
            <Text style={styles.metaLabel}>Encounter ID</Text>
            <Text style={[styles.metaVal, styles.monoText]}>{encounter.encounter_id}</Text>
          </View>
          <View style={styles.metaCell}>
            <Text style={styles.metaLabel}>Transfer Status</Text>
            <Text style={styles.metaVal}>{pt.transfer_status || 'Field Transferred'}</Text>
          </View>
        </View>

        {clinical.record_start_time ? (
          <Text style={styles.recordStart}>Record Start: {clinical.record_start_time}</Text>
        ) : null}

        <View style={styles.pdfActions}>
          <ActionButton
            title="Download PDF"
            variant="primary"
            compact
            onPress={onOpenPdf}
            style={styles.pdfPrimaryBtn}
          />
          <ActionButton
            title="Print"
            variant="secondary"
            compact
            loading={quickBusy === 'print'}
            disabled={quickBusy !== null}
            onPress={() => handleQuickPdfAction('print')}
            style={styles.pdfSecondaryBtn}
          />
          <ActionButton
            title="Share"
            variant="secondary"
            compact
            loading={quickBusy === 'share'}
            disabled={quickBusy !== null}
            onPress={() => handleQuickPdfAction('share')}
            style={styles.pdfSecondaryBtn}
          />
        </View>
      </SectionCard>

      <View style={styles.sectionHeader}>
        <Text style={styles.sectionTitle}>Vitals</Text>
        <Text style={styles.sectionTime}>
          {vitals0?.timestamp ? formatDisplayTime(vitals0.timestamp) : 'On scene'}
        </Text>
      </View>

      {vitalCards.length > 0 ? (
        <View style={styles.vitalsGrid}>
          {vitalCards.map(vc => {
            const valStyle =
              vc.level === 'danger'
                ? styles.vitalValueDanger
                : vc.level === 'warning'
                ? styles.vitalValueWarning
                : null;
            const flagStyle =
              vc.level === 'danger'
                ? styles.flagDanger
                : vc.level === 'warning'
                ? styles.flagWarning
                : styles.flagNormal;
            return (
              <View
                key={vc.key}
                style={[
                  styles.vitalCard,
                  vc.level === 'danger' && styles.vitalCardDanger,
                  vc.level === 'warning' && styles.vitalCardWarning,
                ]}>
                <View style={styles.vitalTopRow}>
                  <Text style={styles.vitalLabel}>{vc.label}</Text>
                  {vc.flag && vc.level !== 'none' ? (
                    <Text style={[styles.vitalFlag, flagStyle]}>{vc.flag}</Text>
                  ) : null}
                </View>
                <Text style={[styles.vitalValue, valStyle]}>{vc.value}</Text>
                <Text style={styles.vitalUnit}>{vc.unit}</Text>
              </View>
            );
          })}
        </View>
      ) : (
        <SectionCard>
          <Text style={styles.emptyLine}>No vital signs documented.</Text>
        </SectionCard>
      )}

      <View style={styles.sectionHeader}>
        <Text style={styles.sectionTitle}>Medications ({medications.length})</Text>
      </View>
      <SectionCard style={styles.listCard}>
        {medications.length > 0 ? (
          medications.map((m, idx) => {
            const st = formatMedStatus(m.status);
            return (
              <View
                key={idx}
                style={[styles.rowItem, idx === medications.length - 1 && styles.rowLast]}>
                <View style={styles.rowTop}>
                  <Text style={styles.rowTitle}>{m.name}</Text>
                  <StatusBadge label={st.text} tone={st.tone} />
                </View>
                <Text style={styles.rowDetail}>
                  {m.dose ? `${m.dose} ${m.unit || ''}`.trim() : 'Dose unspecified'} ·{' '}
                  {m.route || 'Route unspecified'} ·{' '}
                  <Text style={styles.tabular}>
                    {m.relative_time_phrase || formatDisplayTime(m.timestamp)}
                  </Text>
                </Text>
                {m.reason ? <Text style={styles.rowNote}>Indication: {m.reason}</Text> : null}
                {m.warnings && m.warnings.length > 0 ? (
                  <Text style={styles.rowWarning}>{m.warnings.join(' · ')}</Text>
                ) : null}
              </View>
            );
          })
        ) : (
          <View style={styles.rowItemLastPad}>
            <Text style={styles.emptyLine}>No medications documented.</Text>
          </View>
        )}
      </SectionCard>

      <View style={styles.sectionHeader}>
        <Text style={styles.sectionTitle}>Procedures ({procedures.length})</Text>
      </View>
      <SectionCard style={styles.listCard}>
        {procedures.length > 0 ? (
          procedures.map((p, idx) => {
            const procLabel =
              p.status || (p.success === false ? 'Attempted' : 'Successful');
            const procTone: BadgeTone = p.success === false ? 'warning' : 'success';
            return (
              <View
                key={idx}
                style={[styles.rowItem, idx === procedures.length - 1 && styles.rowLast]}>
                <View style={styles.rowTop}>
                  <Text style={styles.rowTitle}>{p.name}</Text>
                  <StatusBadge label={procLabel} tone={procTone} />
                </View>
                <Text style={styles.rowDetail}>
                  Site: {p.site || 'Standard site'} ·{' '}
                  <Text style={styles.tabular}>
                    {p.relative_time_phrase || formatDisplayTime(p.timestamp)}
                  </Text>
                </Text>
                {p.details ? <Text style={styles.rowNote}>{p.details}</Text> : null}
                {p.confirmation_time ? (
                  <Text style={styles.rowNote}>Confirmed: {p.confirmation_time}</Text>
                ) : null}
              </View>
            );
          })
        ) : (
          <View style={styles.rowItemLastPad}>
            <Text style={styles.emptyLine}>No procedures documented.</Text>
          </View>
        )}
      </SectionCard>

      {observations.length > 0 ? (
        <>
          <View style={styles.sectionHeader}>
            <Text style={styles.sectionTitle}>Clinical Observations ({observations.length})</Text>
          </View>
          <SectionCard style={styles.listCard}>
            {observations.map((obs, idx) => {
              const st = formatObsStatus(obs.status);
              return (
                <View
                  key={obs.observation_id}
                  style={[styles.obsRow, idx === observations.length - 1 && styles.rowLast]}>
                  <View style={styles.obsMain}>
                    <Text style={styles.obsText}>{obs.observation}</Text>
                    {obs.event_time ? (
                      <Text style={styles.rowNote}>Time: {obs.event_time}</Text>
                    ) : null}
                  </View>
                  <StatusBadge label={st.text} tone={st.tone} />
                </View>
              );
            })}
          </SectionCard>
        </>
      ) : null}

      <View style={styles.sectionHeader}>
        <Text style={styles.sectionTitle}>Clinical Narrative</Text>
      </View>
      <SectionCard>
        <Text style={styles.narrativeText}>
          {clinical.narrative_summary || 'No clinical narrative documented.'}
        </Text>
      </SectionCard>

      <SectionCard style={styles.listCard}>
        <TouchableOpacity
          onPress={() => setShowTranscript(prev => !prev)}
          style={styles.collapseHeader}
          accessibilityRole="button">
          <Text style={styles.collapseTitle}>Raw Transcript</Text>
          <Text style={styles.collapseToggle}>{showTranscript ? 'Hide' : 'Show'}</Text>
        </TouchableOpacity>
        {showTranscript ? (
          <Text style={styles.codeBlock}>{transcript || 'No raw transcript available.'}</Text>
        ) : null}

        <View style={styles.divider} />

        <TouchableOpacity
          onPress={() => setShowFhir(prev => !prev)}
          style={styles.collapseHeader}
          accessibilityRole="button">
          <View style={styles.collapseMain}>
            <Text style={styles.collapseTitle}>FHIR Bundle</Text>
            <Text style={styles.fhirId}>{fhirBundleId}</Text>
          </View>
          <Text style={styles.collapseToggle}>{showFhir ? 'Hide' : 'Show JSON'}</Text>
        </TouchableOpacity>
        {showFhir ? (
          <Text style={styles.codeBlock}>
            {JSON.stringify(fhir ?? clinical.structured_events_json ?? clinical, null, 2)}
          </Text>
        ) : null}
      </SectionCard>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.md, paddingBottom: spacing.xl * 2 },
  emptyWrap: {
    flex: 1,
    backgroundColor: colors.background,
    padding: spacing.md,
    justifyContent: 'center',
  },
  emptyTitle: { fontSize: font.section, fontWeight: '600', color: colors.text },
  emptyBody: {
    fontSize: font.body,
    color: colors.textSecondary,
    marginTop: spacing.sm,
    lineHeight: 22,
  },
  emptyActions: { marginTop: spacing.md, gap: spacing.sm },
  alertBanner: {
    backgroundColor: colors.dangerSurface,
    borderWidth: 1,
    borderColor: colors.danger,
    borderRadius: radius.md,
    padding: spacing.md,
    marginBottom: spacing.md,
  },
  alertTitle: {
    color: colors.dangerText,
    fontSize: font.body,
    fontWeight: '700',
    marginBottom: spacing.xs,
  },
  alertList: { gap: 4 },
  alertItem: {
    color: colors.text,
    fontSize: font.body,
    fontWeight: '600',
  },
  complaintText: {
    fontSize: font.heading,
    fontWeight: '700',
    color: colors.text,
    marginBottom: spacing.md,
  },
  metaGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.md,
  },
  metaCell: { width: '46%' },
  metaLabel: { fontSize: font.caption, color: colors.textSecondary },
  metaVal: { fontSize: font.body, fontWeight: '600', color: colors.text, marginTop: 2 },
  monoText: { fontFamily: 'monospace', fontSize: font.small },
  recordStart: {
    marginTop: spacing.sm,
    fontSize: font.small,
    color: colors.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  pdfActions: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginTop: spacing.md,
    paddingTop: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  pdfPrimaryBtn: { flex: 1.4 },
  pdfSecondaryBtn: { flex: 1 },
  sectionHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: spacing.sm,
    marginBottom: spacing.sm,
  },
  sectionTitle: {
    fontSize: font.section,
    fontWeight: '600',
    color: colors.text,
  },
  sectionTime: {
    fontSize: font.small,
    fontFamily: 'monospace',
    color: colors.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  vitalsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginBottom: spacing.md,
  },
  vitalCard: {
    width: '48.6%',
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: spacing.md,
  },
  vitalCardDanger: {
    borderColor: colors.danger,
  },
  vitalCardWarning: {
    borderColor: colors.warning,
  },
  vitalTopRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  vitalLabel: {
    fontSize: font.small,
    fontWeight: '600',
    color: colors.textSecondary,
  },
  vitalFlag: {
    fontSize: font.caption,
    fontWeight: '700',
  },
  flagDanger: { color: colors.dangerText },
  flagWarning: { color: colors.warningText },
  flagNormal: { color: colors.successText },
  vitalValue: {
    fontSize: font.vital,
    fontWeight: '700',
    color: colors.text,
    marginTop: spacing.xs,
    fontVariant: ['tabular-nums'],
  },
  vitalValueDanger: { color: colors.dangerText },
  vitalValueWarning: { color: colors.warningText },
  vitalUnit: {
    fontSize: font.caption,
    color: colors.textMuted,
    marginTop: 2,
  },
  listCard: {
    padding: 0,
  },
  rowItem: {
    padding: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  rowItemLastPad: {
    padding: spacing.md,
  },
  rowLast: {
    borderBottomWidth: 0,
  },
  rowTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: spacing.sm,
  },
  rowTitle: {
    flex: 1,
    fontSize: font.body + 1,
    fontWeight: '600',
    color: colors.text,
  },
  rowDetail: {
    fontSize: font.body - 1,
    color: colors.textSecondary,
    marginTop: 4,
  },
  tabular: {
    fontVariant: ['tabular-nums'],
  },
  rowNote: {
    fontSize: font.small,
    color: colors.textSecondary,
    marginTop: 4,
  },
  rowWarning: {
    fontSize: font.small,
    color: colors.warningText,
    marginTop: 4,
  },
  obsRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: spacing.md,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    gap: spacing.sm,
  },
  obsMain: { flex: 1 },
  obsText: {
    fontSize: font.body,
    fontWeight: '500',
    color: colors.text,
  },
  emptyLine: {
    fontSize: font.body - 1,
    color: colors.textSecondary,
  },
  narrativeText: {
    fontSize: font.body,
    color: colors.text,
    lineHeight: 22,
  },
  divider: {
    height: 1,
    backgroundColor: colors.border,
  },
  collapseHeader: {
    minHeight: touchTargetMin,
    paddingHorizontal: spacing.md,
    paddingVertical: 12,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: spacing.sm,
  },
  collapseMain: { flex: 1 },
  collapseTitle: {
    fontSize: font.body,
    fontWeight: '600',
    color: colors.text,
  },
  fhirId: {
    fontSize: font.caption,
    fontFamily: 'monospace',
    color: colors.textSecondary,
    marginTop: 2,
  },
  collapseToggle: {
    fontSize: font.small,
    fontWeight: '600',
    color: colors.primary,
  },
  codeBlock: {
    fontSize: font.small,
    fontFamily: 'monospace',
    color: colors.textSecondary,
    backgroundColor: colors.surfaceInset,
    padding: spacing.md,
    lineHeight: 20,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
});
