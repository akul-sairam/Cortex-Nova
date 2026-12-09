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
import ErrorBanner from '../components/ErrorBanner';
import StatusBadge from '../components/StatusBadge';
import TacticalButton from '../components/TacticalButton';
import TacticalCard from '../components/TacticalCard';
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
          setErrorMsg(err?.message ?? 'Could not retrieve patient history.');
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
      if (filterMode === 'alerts' && (item.alerts_count || item.clinical_data?.flags_or_allergies?.length || 0) === 0) {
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
      {/* TRIAGE SEARCH & FILTER BAR */}
      <View style={styles.searchBarWrap}>
        <View style={styles.searchRow}>
          <TextInput
            value={searchQuery}
            onChangeText={setSearchQuery}
            placeholder="Search Encounter ID, Complaint, Unit, Meds..."
            placeholderTextColor={colors.textDim}
            style={styles.searchInput}
          />
          {searchQuery ? (
            <TouchableOpacity
              onPress={() => setSearchQuery('')}
              style={styles.clearBtn}
              accessibilityRole="button">
              <Text style={styles.clearText}>CLR</Text>
            </TouchableOpacity>
          ) : null}
        </View>

        <View style={styles.filterRow}>
          {(
            [
              { key: 'all', label: `ALL (${items.length})` },
              { key: 'alerts', label: 'ALERTS' },
              { key: 'meds', label: 'WITH MEDS' },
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
          {offlineFallback ? <StatusBadge label="OFFLINE CACHE" tone="warning" /> : null}
        </View>
      </View>

      {errorMsg ? (
        <View style={{ paddingHorizontal: spacing.md, paddingTop: spacing.sm }}>
          <ErrorBanner message={errorMsg} onRetry={() => loadHistory(false)} />
        </View>
      ) : null}

      {loading && items.length === 0 ? (
        <View style={styles.center}>
          <ActivityIndicator color={colors.green} size="large" />
          <Text style={styles.loadingText}>Loading edge patient records...</Text>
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
              tintColor={colors.green}
            />
          }
          ListEmptyComponent={
            <TacticalCard>
              <Text style={styles.emptyTitle}>
                {searchQuery ? 'No Matching Encounters' : 'No Patient History Recorded Yet'}
              </Text>
              <Text style={styles.emptyBody}>
                {searchQuery
                  ? 'Clear your triage search filter to see all shift records.'
                  : 'Dictate or process a clinical note in Capture to seal your first encounter.'}
              </Text>
            </TacticalCard>
          }
          renderItem={({ item }) => (
            <TacticalCard accentColor={colors.green}>
              <TouchableOpacity
                activeOpacity={0.85}
                onPress={() => onSelectPatient(item)}>
                <View style={styles.cardTop}>
                  <StatusBadge label={item.encounter_id} tone="warning" />
                  <StatusBadge label={item.patient?.call_sign_or_unit || 'Medic'} tone="info" />
                  <Text style={styles.timeText}>{formatTs(item.timestamp)}</Text>
                </View>

                <Text style={styles.patientHead}>
                  {item.patient?.age ? `${item.patient.age} Y/O` : 'Adult'} • {item.patient?.gender || 'Unknown'}
                </Text>

                {item.patient?.chief_complaint ? (
                  <StatusBadge
                    label={item.patient.chief_complaint}
                    tone="danger"
                    style={{ marginTop: spacing.xs }}
                  />
                ) : null}

                {item.vitals_summary ? (
                  <Text style={styles.vitalsPill}>{item.vitals_summary}</Text>
                ) : null}

                <Text style={styles.countsLine}>
                  {item.medications_count} Med(s) • {item.procedures_count} Procedure(s) • Block #{item.block_index}
                </Text>

                {item.narrative_summary ? (
                  <Text numberOfLines={2} style={styles.narrativePreview}>
                    {item.narrative_summary}
                  </Text>
                ) : null}
              </TouchableOpacity>

              <View style={styles.cardActions}>
                <TacticalButton
                  title="Open Handover"
                  variant="surface"
                  compact
                  onPress={() => onSelectPatient(item)}
                  style={{ flex: 1 }}
                />
                <TacticalButton
                  title="Handover PDF"
                  variant="green"
                  compact
                  onPress={() => onDownloadPatientPdf(item)}
                  style={{ flex: 1 }}
                />
              </View>
            </TacticalCard>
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
    borderBottomWidth: 2,
    borderBottomColor: colors.border,
  },
  searchRow: { flexDirection: 'row', gap: spacing.xs, alignItems: 'center' },
  searchInput: {
    flex: 1,
    minHeight: touchTargetMin,
    backgroundColor: colors.surfaceInset,
    borderWidth: 2,
    borderColor: colors.borderStrong,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    color: colors.text,
    fontSize: font.small,
    fontFamily: 'monospace',
  },
  clearBtn: {
    minWidth: touchTargetMin,
    minHeight: touchTargetMin,
    backgroundColor: colors.surfaceElevated,
    borderWidth: 1.5,
    borderColor: colors.borderStrong,
    borderRadius: radius.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  clearText: { color: colors.yellow, fontSize: font.micro, fontWeight: '900' },
  filterRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
    marginTop: spacing.sm,
    alignItems: 'center',
  },
  filterChip: {
    minHeight: 36,
    paddingHorizontal: spacing.md,
    borderRadius: radius.sm,
    borderWidth: 1.5,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surfaceInset,
    justifyContent: 'center',
  },
  filterChipActive: {
    borderColor: colors.green,
    backgroundColor: colors.greenDim,
  },
  filterText: { fontSize: font.micro, fontWeight: '800', color: colors.textMuted },
  filterTextActive: { color: colors.green },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.sm },
  loadingText: { color: colors.textMuted, fontSize: font.small, fontFamily: 'monospace' },
  listContent: { padding: spacing.md, paddingBottom: spacing.xl * 2 },
  emptyTitle: { fontSize: font.title, fontWeight: '900', color: colors.text },
  emptyBody: { fontSize: font.small, color: colors.textMuted, marginTop: spacing.xs },
  cardTop: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: spacing.xs },
  timeText: {
    marginLeft: 'auto',
    fontSize: font.micro,
    fontFamily: 'monospace',
    color: colors.textMuted,
  },
  patientHead: { fontSize: font.title, fontWeight: '900', color: colors.text, marginTop: spacing.sm },
  vitalsPill: {
    marginTop: spacing.sm,
    fontSize: font.small,
    fontFamily: 'monospace',
    fontWeight: '800',
    color: colors.cyan,
    backgroundColor: colors.surfaceInset,
    paddingHorizontal: spacing.sm,
    paddingVertical: 5,
    borderRadius: radius.sm,
    alignSelf: 'flex-start',
  },
  countsLine: {
    marginTop: spacing.xs,
    fontSize: font.small,
    fontWeight: '700',
    color: colors.textSecondary,
  },
  narrativePreview: {
    marginTop: spacing.xs,
    fontSize: font.small,
    color: colors.textMuted,
    fontStyle: 'italic',
  },
  cardActions: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.md },
});
