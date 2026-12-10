import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { fetchPatientHistory } from '../api';
import ActionButton from '../components/ActionButton';
import ErrorBanner from '../components/ErrorBanner';
import SectionCard from '../components/SectionCard';
import StatusBadge from '../components/StatusBadge';
import { loadCachedHistory, saveCachedHistory } from '../storage';
import { colors, font, radius, spacing, touchTargetMin } from '../theme';
import type { PatientHistorySummary } from '../types';

interface Props {
  serverUrl: string;
  refreshSignal: number;
  onSelectPatient: (item: PatientHistorySummary) => void;
  onDownloadPatientPdf: (item: PatientHistorySummary) => void;
}

type FilterMode = 'all' | 'alerts' | 'meds';

const formatTs = (ts: string) => {
  try {
    const d = new Date(ts);
    if (Number.isNaN(d.getTime())) return ts;
    return d.toLocaleString([], {
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return ts;
  }
};

export default function HistoryScreen({
  serverUrl,
  refreshSignal,
  onSelectPatient,
  onDownloadPatientPdf,
}: Props) {
  const [items, setItems] = useState<PatientHistorySummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [offlineFallback, setOfflineFallback] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState<FilterMode>('all');

  const loadHistory = useCallback(
    async (isRefresh = false) => {
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setErrorMsg(null);

      try {
        const list = await fetchPatientHistory(100, serverUrl);
        const safeList = Array.isArray(list) ? list : [];
        setItems(safeList);
        setOfflineFallback(false);
        await saveCachedHistory(safeList);
      } catch (err: any) {
        const cached = await loadCachedHistory();
        if (cached.length > 0) {
          setItems(cached);
          setOfflineFallback(true);
        } else {
          setErrorMsg(err?.message ?? 'Failed to reach backend — check Server Settings.');
        }
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [serverUrl],
  );

  useEffect(() => {
    loadHistory(false);
  }, [loadHistory, refreshSignal]);

  const filtered = useMemo(() => {
    return items.filter(item => {
      if (
        filterMode === 'alerts' &&
        (item.alerts_count || item.clinical_data?.flags_or_allergies?.length || 0) === 0
      ) {
        return false;
      }
      if (filterMode === 'meds' && item.medications_count === 0) {
        return false;
      }
      if (!searchQuery.trim()) {
        return true;
      }
      const q = searchQuery.toLowerCase();
      const haystack = [
        item.encounter_id,
        item.patient?.chief_complaint,
        item.patient?.call_sign_or_unit,
        item.patient?.gender,
        String(item.patient?.age ?? ''),
        item.narrative_summary,
        item.vitals_summary,
        ...(item.medications ?? []),
        ...(item.procedures ?? []),
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [items, searchQuery, filterMode]);

  return (
    <View style={styles.container}>
      <View style={styles.searchBarWrap}>
        <View style={styles.searchRow}>
          <TextInput
            value={searchQuery}
            onChangeText={setSearchQuery}
            placeholder="Search ID, complaint, unit, or symptom"
            placeholderTextColor={colors.textMuted}
            style={styles.searchInput}
          />
          {searchQuery ? (
            <TouchableOpacity
              onPress={() => setSearchQuery('')}
              style={styles.clearBtn}
              accessibilityRole="button">
              <Text style={styles.clearText}>Clear</Text>
            </TouchableOpacity>
          ) : null}
        </View>

        <View style={styles.filterRow}>
          {(
            [
              { key: 'all', label: `All (${items.length})` },
              { key: 'alerts', label: 'Alerts' },
              { key: 'meds', label: 'Medications' },
            ] as const
          ).map(chip => (
            <TouchableOpacity
              key={chip.key}
              onPress={() => setFilterMode(chip.key)}
              style={[styles.filterChip, filterMode === chip.key && styles.filterChipActive]}>
              <Text
                style={[styles.filterText, filterMode === chip.key && styles.filterTextActive]}>
                {chip.label}
              </Text>
            </TouchableOpacity>
          ))}
          {offlineFallback ? <StatusBadge label="Cached (Offline)" tone="warning" /> : null}
        </View>
      </View>

      {errorMsg ? (
        <View style={styles.errorWrap}>
          <ErrorBanner message={errorMsg} onRetry={() => loadHistory(false)} />
        </View>
      ) : null}

      {loading && items.length === 0 ? (
        <View style={styles.center}>
          <ActivityIndicator color={colors.primary} size="large" />
          <Text style={styles.loadingText}>Loading patient records...</Text>
        </View>
      ) : (
        <FlatList
          data={filtered}
          keyExtractor={item => `${item.encounter_id}-${item.block_index}`}
          contentContainerStyle={styles.listContent}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => loadHistory(true)}
              tintColor={colors.primary}
            />
          }
          ListEmptyComponent={
            <SectionCard>
              <Text style={styles.emptyTitle}>
                {searchQuery ? 'No matching encounters' : 'No patients recorded yet'}
              </Text>
              <Text style={styles.emptyBody}>
                {searchQuery
                  ? 'Clear the search filter to show all shift records.'
                  : 'Record or type clinical notes in Record to create the first handover.'}
              </Text>
            </SectionCard>
          }
          renderItem={({ item }) => (
            <SectionCard>
              <TouchableOpacity activeOpacity={0.75} onPress={() => onSelectPatient(item)}>
                <View style={styles.cardTop}>
                  <Text style={styles.encounterText}>{item.encounter_id}</Text>
                  <Text style={styles.timeText}>{formatTs(item.timestamp)}</Text>
                </View>

                <Text style={styles.complaintText}>
                  {item.patient?.chief_complaint || 'Acute EMS Presentation'}
                </Text>

                <Text style={styles.metaText}>
                  {item.patient?.age ? `${item.patient.age} y/o` : 'Adult'} ·{' '}
                  {item.patient?.gender || 'Unknown'} · {item.patient?.call_sign_or_unit || 'Medic'}
                </Text>

                {item.vitals_summary ? (
                  <Text style={styles.vitalsLine}>{item.vitals_summary}</Text>
                ) : null}

                <Text style={styles.countsLine}>
                  {item.medications_count} Meds · {item.procedures_count} Procedures · Block #
                  {item.block_index}
                </Text>
              </TouchableOpacity>

              <View style={styles.cardActions}>
                <ActionButton
                  title="Open"
                  variant="secondary"
                  compact
                  onPress={() => onSelectPatient(item)}
                  style={styles.flexOne}
                />
                <ActionButton
                  title="PDF"
                  variant="primary"
                  compact
                  onPress={() => onDownloadPatientPdf(item)}
                  style={styles.flexOne}
                />
              </View>
            </SectionCard>
          )}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  searchBarWrap: {
    padding: spacing.md,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  searchRow: { flexDirection: 'row', gap: spacing.sm, alignItems: 'center' },
  searchInput: {
    flex: 1,
    minHeight: touchTargetMin,
    backgroundColor: colors.surfaceInset,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: 12,
    color: colors.text,
    fontSize: font.body,
  },
  clearBtn: {
    minWidth: touchTargetMin,
    minHeight: touchTargetMin,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  clearText: { color: colors.textSecondary, fontSize: font.small, fontWeight: '600' },
  filterRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginTop: spacing.sm,
    alignItems: 'center',
  },
  filterChip: {
    minHeight: 36,
    paddingHorizontal: 12,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surfaceInset,
    justifyContent: 'center',
  },
  filterChipActive: {
    borderColor: colors.primary,
    backgroundColor: colors.primarySurface,
  },
  filterText: { fontSize: font.small, fontWeight: '500', color: colors.textSecondary },
  filterTextActive: { color: colors.text, fontWeight: '600' },
  errorWrap: { paddingHorizontal: spacing.md, paddingTop: spacing.md },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.sm },
  loadingText: { color: colors.textSecondary, fontSize: font.body },
  listContent: { padding: spacing.md, paddingBottom: spacing.xl * 2 },
  emptyTitle: { fontSize: font.section, fontWeight: '600', color: colors.text },
  emptyBody: { fontSize: font.body - 1, color: colors.textSecondary, marginTop: spacing.xs },
  cardTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: spacing.sm,
  },
  encounterText: {
    fontSize: font.small,
    fontFamily: 'monospace',
    fontWeight: '600',
    color: colors.textSecondary,
  },
  timeText: {
    fontSize: font.caption,
    fontFamily: 'monospace',
    color: colors.textMuted,
    fontVariant: ['tabular-nums'],
  },
  complaintText: {
    fontSize: 16,
    fontWeight: '600',
    color: colors.text,
    marginTop: spacing.xs,
  },
  metaText: {
    fontSize: font.body - 1,
    color: colors.textSecondary,
    marginTop: 2,
  },
  vitalsLine: {
    marginTop: spacing.sm,
    fontSize: font.small,
    color: colors.text,
    fontVariant: ['tabular-nums'],
  },
  countsLine: {
    marginTop: spacing.xs,
    fontSize: font.small,
    color: colors.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  cardActions: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.md },
  flexOne: { flex: 1 },
});
