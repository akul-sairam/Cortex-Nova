import React, { memo, useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { extractNote, getHistory } from '../api';
import { dispatchGeneratedJson } from '../jsonPipeline';
import { loadServerQueueState, subscribeServerQueue } from '../serverQueue';
import { deleteHistoryItem, loadHistoryNote, rootEncounterId } from '../storage';
import type { ClinicalNote, HistoryItem, LedgerVerifyResult } from '../types';
import Card from '../components/Card';
import StatusBadge from '../components/StatusBadge';
import { colors, font, radius, spacing } from '../theme';

type Props = {
  refreshTrigger: number;
  onOpenNote: (
    transcript: string,
    savedNote?: ClinicalNote,
    draftId?: string,
    verificationValid?: boolean | null,
  ) => void;
  onOpenPdf: (
    note: ClinicalNote,
    transcript?: string,
    verificationValid?: boolean | null,
  ) => void;
  onRecordsChanged: () => void;
};

function formatReadableTime(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return iso;
  }
  return parsed.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

type RowProps = {
  item: HistoryItem;
  isSynced: boolean;
  syncing: boolean;
  onOpenNoteCard: (item: HistoryItem) => void;
  onOpenPdfCard: (item: HistoryItem) => void;
  onSyncDraft: (item: HistoryItem) => void;
  onDeleteLocal: (item: HistoryItem) => void;
};

const HistoryRowCard = memo(function HistoryRowCardInner({
  item,
  isSynced,
  syncing,
  onOpenNoteCard,
  onOpenPdfCard,
  onSyncDraft,
  onDeleteLocal,
}: RowProps) {
  const hasNote = Boolean(item.note || item.hasNote);
  const isPendingDraft = item.status === 'pending';
  const isIntegrityIssue = item.status === 'unverified';
  const badge = isIntegrityIssue
    ? { label: 'Issue', tone: 'danger' as const }
    : isSynced
    ? { label: 'Synced', tone: 'success' as const }
    : { label: 'Pending', tone: 'warning' as const };

  return (
    <Card style={isIntegrityIssue ? styles.issueCard : undefined}>
      <View style={styles.rowHeader}>
        <StatusBadge label={badge.label} tone={badge.tone} />
        <Text style={styles.time}>{formatReadableTime(item.time)}</Text>
      </View>
      <Text style={styles.title}>{item.title}</Text>
      {isIntegrityIssue ? (
        <Text style={styles.tamperText}>Record integrity issue — contact admin</Text>
      ) : null}
      {item.transcript ? (
        <Text style={styles.snippet} numberOfLines={2}>
          {item.transcript}
        </Text>
      ) : null}

      <View style={styles.actionsRow}>
        {hasNote ? (
          <TouchableOpacity
            style={styles.cardBtn}
            onPress={() => onOpenNoteCard(item)}
            accessibilityRole="button"
            accessibilityLabel={`Open patient ${item.title}`}>
            <Text style={styles.cardBtnText}>Open</Text>
          </TouchableOpacity>
        ) : null}
        {hasNote && !isPendingDraft ? (
          <TouchableOpacity
            style={[styles.cardBtn, styles.cardBtnPrimary]}
            onPress={() => onOpenPdfCard(item)}
            accessibilityRole="button"
            accessibilityLabel={`Export PDF for ${item.title}`}>
            <Text style={styles.cardBtnPrimaryText}>PDF</Text>
          </TouchableOpacity>
        ) : null}
        {isPendingDraft ? (
          <TouchableOpacity
            style={[styles.cardBtn, styles.cardBtnPrimary]}
            disabled={syncing || !item.transcript}
            onPress={() => onSyncDraft(item)}
            accessibilityRole="button"
            accessibilityLabel={`Process draft ${item.title}`}>
            <Text style={styles.cardBtnPrimaryText}>
              {syncing ? 'Processing…' : 'Process'}
            </Text>
          </TouchableOpacity>
        ) : null}
      </View>
      {isPendingDraft ? (
        <View style={styles.secondaryRow}>
          <TouchableOpacity
            style={styles.linkBtn}
            onPress={() => onDeleteLocal(item)}
            accessibilityRole="button"
            accessibilityLabel={`Delete draft ${item.title}`}>
            <Text style={styles.deleteBtnText}>Delete Draft</Text>
          </TouchableOpacity>
        </View>
      ) : null}
    </Card>
  );
});

export default function HistoryScreen({
  refreshTrigger,
  onOpenNote,
  onOpenPdf,
  onRecordsChanged,
}: Props) {
  const [items, setItems] = useState<HistoryItem[]>([]);
  const [sentIds, setSentIds] = useState<Set<string>>(() => new Set());
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [verification, setVerification] = useState<LedgerVerifyResult | null>(null);
  const [filter, setFilter] = useState<'all' | 'synced' | 'pending'>('all');

  useEffect(() => {
    const id = setTimeout(() => setDebouncedQuery(query), 150);
    return () => clearTimeout(id);
  }, [query]);

  useEffect(() => {
    const applyQueue = (sent: Array<{ id: string }>) => {
      setSentIds(new Set(sent.map(s => rootEncounterId(s.id))));
    };
    loadServerQueueState()
      .then(state => applyQueue(state.sent))
      .catch(() => {});
    return subscribeServerQueue(state => applyQueue(state.sent));
  }, []);

  const load = useCallback(async (isPull = false) => {
    if (isPull) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setLoadError(null);
    try {
      const [res, queue] = await Promise.all([getHistory(), loadServerQueueState()]);
      setItems(res.items);
      setVerification(res.verification);
      setSentIds(new Set(queue.sent.map(s => rootEncounterId(s.id))));
    } catch (e: unknown) {
      setLoadError(e instanceof Error ? e.message : 'Could not load saved patients.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    load(false);
  }, [load, refreshTrigger]);

  const isItemSynced = useCallback(
    (item: HistoryItem) => item.status === 'local' && sentIds.has(rootEncounterId(item.id)),
    [sentIds],
  );

  const handleOpenNoteCard = useCallback(
    async (item: HistoryItem) => {
      const resolvedNote = item.note ?? (await loadHistoryNote(item.id));
      if (!resolvedNote) {
        Alert.alert(
          'Note unavailable',
          'This saved note could not be opened. Tap Process to rebuild it from the transcript.',
        );
        return;
      }
      const itemVerificationValid =
        item.status === 'unverified'
          ? false
          : item.status === 'local'
          ? verification?.valid ?? null
          : null;
      onOpenNote(
        item.transcript || resolvedNote.transcript || '',
        resolvedNote,
        item.status === 'pending' ? item.id : undefined,
        itemVerificationValid,
      );
    },
    [onOpenNote, verification?.valid],
  );

  const handleOpenPdfCard = useCallback(
    async (item: HistoryItem) => {
      const resolvedNote = item.note ?? (await loadHistoryNote(item.id));
      if (!resolvedNote) {
        Alert.alert('PDF unavailable', 'Open the patient record first to recreate this PDF.');
        return;
      }
      const itemVerificationValid =
        item.status === 'unverified'
          ? false
          : item.status === 'local'
          ? verification?.valid ?? null
          : null;
      onOpenPdf(resolvedNote, item.transcript, itemVerificationValid);
    },
    [onOpenPdf, verification?.valid],
  );

  const handleSyncDraft = useCallback(
    async (item: HistoryItem) => {
      if (!item.transcript) {
        Alert.alert('Cannot process', 'This draft has no text.');
        return;
      }
      setSyncingId(item.id);
      try {
        const extracted = await extractNote(item.transcript, item.id);
        await dispatchGeneratedJson({
          note: extracted,
          title: extracted.title || item.title,
          transcript: item.transcript,
          status: 'local',
          previousId: item.id,
          audioPath: item.audioPath,
          audioSha256: item.audioSha256,
        });
        onRecordsChanged();
        await load(false);
      } catch (e: unknown) {
        Alert.alert(
          'Could not process',
          e instanceof Error ? e.message : 'Please try again.',
        );
      } finally {
        setSyncingId(null);
      }
    },
    [load, onRecordsChanged],
  );

  const handleDeleteLocal = useCallback(
    (item: HistoryItem) => {
      Alert.alert(
        'Delete draft?',
        `Remove "${item.title}" from this phone?`,
        [
          { text: 'Cancel', style: 'cancel' },
          {
            text: 'Delete',
            style: 'destructive',
            onPress: async () => {
              try {
                await deleteHistoryItem(item.id);
                onRecordsChanged();
                await load(false);
              } catch (e: unknown) {
                Alert.alert('Delete failed', e instanceof Error ? e.message : String(e));
              }
            },
          },
        ],
      );
    },
    [load, onRecordsChanged],
  );

  const filtered = useMemo(() => {
    const q = debouncedQuery.trim().toLowerCase();
    return items.filter(item => {
      const synced = isItemSynced(item);
      const matchesStatus =
        filter === 'all' ||
        (filter === 'synced' && synced) ||
        (filter === 'pending' && !synced);
      const matchesQuery =
        !q ||
        item.title.toLowerCase().includes(q) ||
        (item.transcript || '').toLowerCase().includes(q);
      return matchesStatus && matchesQuery;
    });
  }, [debouncedQuery, filter, isItemSynced, items]);

  const syncedCount = useMemo(
    () => items.filter(i => isItemSynced(i)).length,
    [isItemSynced, items],
  );
  const pendingCount = items.length - syncedCount;

  const renderHistoryItem = useCallback(
    ({ item }: { item: HistoryItem }) => (
      <HistoryRowCard
        item={item}
        isSynced={isItemSynced(item)}
        syncing={syncingId === item.id}
        onOpenNoteCard={handleOpenNoteCard}
        onOpenPdfCard={handleOpenPdfCard}
        onSyncDraft={handleSyncDraft}
        onDeleteLocal={handleDeleteLocal}
      />
    ),
    [handleDeleteLocal, handleOpenNoteCard, handleOpenPdfCard, handleSyncDraft, isItemSynced, syncingId],
  );

  const filterChips: Array<[typeof filter, string]> = [
    ['all', `All · ${items.length}`],
    ['synced', `Synced · ${syncedCount}`],
    ['pending', `Pending · ${pendingCount}`],
  ];

  return (
    <View style={styles.container}>
      <View style={styles.heading}>
        <Text style={styles.screenTitle}>Patients</Text>
      </View>
      <View style={styles.searchBarRow}>
        <TextInput
          style={styles.searchInput}
          value={query}
          onChangeText={setQuery}
          placeholder="Search complaint, patient, or medication..."
          placeholderTextColor={colors.textMuted}
          accessibilityLabel="Search patients"
        />
        {query.length > 0 ? (
          <TouchableOpacity
            style={styles.clearBtn}
            onPress={() => setQuery('')}
            accessibilityRole="button"
            accessibilityLabel="Clear search">
            <Text style={styles.clearText}>Clear</Text>
          </TouchableOpacity>
        ) : null}
        <TouchableOpacity
          style={styles.refreshBtn}
          onPress={() => load(false)}
          accessibilityRole="button"
          accessibilityLabel="Refresh patients">
          <Text style={styles.refreshText}>Refresh</Text>
        </TouchableOpacity>
      </View>
      <View style={styles.filters}>
        {filterChips.map(([key, label]) => {
          const selected = filter === key;
          return (
            <TouchableOpacity
              key={key}
              style={[styles.filterChip, selected && styles.filterChipSelected]}
              onPress={() => setFilter(key)}
              activeOpacity={0.78}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              accessibilityLabel={label}>
              <Text style={[styles.filterText, selected && styles.filterTextSelected]}>{label}</Text>
            </TouchableOpacity>
          );
        })}
      </View>

      <FlatList
        style={styles.list}
        contentContainerStyle={styles.content}
        data={filtered}
        keyExtractor={item => item.id}
        initialNumToRender={8}
        maxToRenderPerBatch={6}
        windowSize={5}
        removeClippedSubviews
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={() => load(true)}
            tintColor={colors.primary}
          />
        }
        ListHeaderComponent={
          <View>
            {loadError ? (
              <Card style={styles.issueCard}>
                <StatusBadge label="Problem" tone="danger" />
                <Text style={styles.tamperText}>{loadError}</Text>
                <TouchableOpacity
                  style={styles.retryButton}
                  onPress={() => load(false)}
                  accessibilityRole="button"
                  accessibilityLabel="Retry loading patients">
                  <Text style={styles.refreshText}>Try Again</Text>
                </TouchableOpacity>
              </Card>
            ) : null}
            {verification && !verification.valid ? (
              <Card style={styles.issueBanner}>
                <StatusBadge label="Warning" tone="danger" />
                <Text style={styles.tamperText}>
                  Record integrity issue — contact admin
                </Text>
              </Card>
            ) : null}
          </View>
        }
        ListEmptyComponent={
          <View style={styles.emptyState}>
            {loading ? <ActivityIndicator color={colors.primary} size="large" /> : null}
            <Text style={styles.empty}>
              {loading
                ? 'Loading patients…'
                : loadError
                ? 'Tap Refresh to try again.'
                : query || filter !== 'all'
                ? 'No matching patients.'
                : 'No patients yet. Tap Record to start.'}
            </Text>
          </View>
        }
        renderItem={renderHistoryItem}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  heading: { paddingHorizontal: spacing.md, paddingTop: spacing.md },
  screenTitle: { fontSize: font.heading, lineHeight: 34, fontWeight: '900', color: colors.text },
  searchBarRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
    paddingBottom: spacing.sm,
  },
  searchInput: {
    flex: 1,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    minHeight: 52,
    paddingVertical: spacing.sm,
    fontSize: font.small,
    color: colors.text,
  },
  refreshBtn: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    minHeight: 52,
    justifyContent: 'center',
  },
  clearBtn: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.sm,
    minHeight: 52,
    justifyContent: 'center',
  },
  clearText: { fontSize: 12, fontWeight: '800', color: colors.textMuted },
  issueCard: { borderColor: colors.danger },
  issueBanner: { borderColor: colors.danger, backgroundColor: colors.dangerBg },
  tamperText: { fontSize: font.body, fontWeight: '700', color: colors.danger, marginTop: spacing.sm },
  refreshText: { fontSize: 12, fontWeight: '900', color: colors.primary },
  filters: { flexDirection: 'row', gap: spacing.sm, paddingHorizontal: spacing.md, paddingBottom: spacing.sm },
  filterChip: {
    flex: 1,
    minHeight: 46,
    paddingHorizontal: spacing.xs,
    borderRadius: radius.round,
    borderWidth: 1.5,
    borderColor: colors.border,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surface,
  },
  filterChipSelected: { borderColor: colors.primary, backgroundColor: colors.surfaceRaised },
  filterText: { fontSize: 12, fontWeight: '800', color: colors.textMuted, textAlign: 'center' },
  filterTextSelected: { color: colors.primary },
  retryButton: { minHeight: 48, justifyContent: 'center', marginTop: spacing.xs },
  list: { flex: 1 },
  content: { padding: spacing.md, paddingTop: spacing.sm, paddingBottom: spacing.xl },
  rowHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing.sm },
  title: { fontSize: font.title, lineHeight: 28, fontWeight: '900', color: colors.text, marginTop: spacing.sm },
  time: { fontSize: font.small, color: colors.textMuted },
  snippet: { fontSize: font.small, color: colors.textMuted, marginTop: spacing.xs, lineHeight: 19 },
  emptyState: { alignItems: 'center', gap: spacing.md, marginTop: spacing.xl, padding: spacing.md },
  empty: { textAlign: 'center', color: colors.textMuted, fontSize: font.body, lineHeight: 24 },
  actionsRow: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.md },
  secondaryRow: { flexDirection: 'row', justifyContent: 'flex-end', marginTop: spacing.xs },
  linkBtn: { paddingVertical: spacing.xs, paddingHorizontal: spacing.xs },
  deleteBtnText: { fontSize: font.small, color: colors.danger, fontWeight: '700' },
  cardBtn: {
    flex: 1,
    minHeight: 54,
    paddingVertical: 10,
    borderRadius: radius.sm,
    borderWidth: 1.5,
    borderColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardBtnPrimary: { backgroundColor: colors.primary },
  cardBtnText: { color: colors.primary, fontWeight: '800', fontSize: font.body },
  cardBtnPrimaryText: { color: '#FFFFFF', fontWeight: '800', fontSize: font.body },
});
