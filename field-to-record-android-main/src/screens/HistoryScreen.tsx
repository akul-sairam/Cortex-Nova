import React, { memo, useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  View,
  Text,
  TextInput,
  TouchableOpacity,
  StyleSheet,
  Alert,
} from 'react-native';
import { getHistory, extractNote } from '../api';
import { loadHistoryNote, replaceLocalDraftWithSynced } from '../storage';
import type { ClinicalNote, HistoryItem, LedgerVerifyResult } from '../types';
import Card from '../components/Card';
import StatusBadge from '../components/StatusBadge';
import { colors, spacing, font, radius } from '../theme';

type Props = {
  refreshTrigger: number;
  onOpenNote: (transcript: string, savedNote?: ClinicalNote) => void;
  onOpenPdf: (note: ClinicalNote, transcript?: string) => void;
  onRecordsChanged: () => void;
};

const badges = {
  sample: { label: 'Sample', tone: 'warning' },
  verified: { label: 'Verified', tone: 'success' },
  pending: { label: 'Pending Sync', tone: 'warning' },
  unverified: { label: 'Unverified', tone: 'danger' },
} as const;

type RowProps = {
  item: HistoryItem;
  syncing: boolean;
  onOpenNoteCard: (item: HistoryItem) => void;
  onOpenPdfCard: (item: HistoryItem) => void;
  onSyncDraft: (item: HistoryItem) => void;
};

const HistoryRowCard = memo(function HistoryRowCardInner({
  item,
  syncing,
  onOpenNoteCard,
  onOpenPdfCard,
  onSyncDraft,
}: RowProps) {
  const badge = badges[item.status] || badges.unverified;
  const hasNote = Boolean(item.note || item.hasNote);

  return (
    <Card>
      <View style={styles.rowHeader}>
        <StatusBadge label={badge.label} tone={badge.tone} />
        <Text style={styles.idText}>{item.id}</Text>
      </View>
      <Text style={styles.title}>{item.title}</Text>
      <Text style={styles.time}>{item.time}</Text>
      {item.transcript ? (
        <Text style={styles.snippet} numberOfLines={2}>
          {item.transcript}
        </Text>
      ) : null}

      <View style={styles.actionsRow}>
        {hasNote ? (
          <>
            <TouchableOpacity
              style={styles.cardBtn}
              onPress={() => onOpenNoteCard(item)}
              accessibilityRole="button"
              accessibilityLabel={`Open note ${item.id}`}>
              <Text style={styles.cardBtnText}>Open Note</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.cardBtn, styles.cardBtnPrimary]}
              onPress={() => onOpenPdfCard(item)}
              accessibilityRole="button"
              accessibilityLabel={`Export PDF for ${item.id}`}>
              <Text style={styles.cardBtnPrimaryText}>Export PDF</Text>
            </TouchableOpacity>
          </>
        ) : (
          <TouchableOpacity
            style={[styles.cardBtn, styles.cardBtnPrimary]}
            disabled={syncing}
            onPress={() => onSyncDraft(item)}>
            <Text style={styles.cardBtnPrimaryText}>
              {syncing ? 'Syncing...' : 'Extract & Seal'}
            </Text>
          </TouchableOpacity>
        )}
      </View>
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
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [verification, setVerification] = useState<LedgerVerifyResult | null>(null);
  const [filter, setFilter] = useState<'all' | 'sealed' | 'drafts'>('all');

  useEffect(() => {
    const id = setTimeout(() => setDebouncedQuery(query), 150);
    return () => clearTimeout(id);
  }, [query]);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const res = await getHistory();
      setItems(res.items);
      setVerification(res.verification);
    } catch (e: unknown) {
      setLoadError(e instanceof Error ? e.message : 'Could not load saved records.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load, refreshTrigger]);

  const handleOpenNoteCard = useCallback(
    async (item: HistoryItem) => {
      const resolvedNote = item.note ?? (await loadHistoryNote(item.id));
      onOpenNote(item.transcript || '', resolvedNote ?? undefined);
    },
    [onOpenNote],
  );

  const handleOpenPdfCard = useCallback(
    async (item: HistoryItem) => {
      const resolvedNote = item.note ?? (await loadHistoryNote(item.id));
      if (!resolvedNote) {
        onOpenNote(item.transcript || '');
        return;
      }
      onOpenPdf(resolvedNote, item.transcript);
    },
    [onOpenNote, onOpenPdf],
  );

  const handleSyncDraft = useCallback(
    async (item: HistoryItem) => {
      if (!item.transcript) {
        return;
      }
      setSyncingId(item.id);
      try {
        const extracted = await extractNote(item.transcript);
        const syncedItem: HistoryItem = {
          id: extracted.encounterId || `ENC-${Date.now()}`,
          title: extracted.title || item.title,
          time: extracted.timestamp || new Date().toISOString(),
          status: 'verified',
          transcript: item.transcript,
          hasNote: true,
          note: extracted,
        };
        await replaceLocalDraftWithSynced(item.id, syncedItem);
        onRecordsChanged();
        await load();
      } catch (e: unknown) {
        Alert.alert(
          'Sync failed',
          e instanceof Error ? e.message : 'Edge backend unavailable.',
        );
      } finally {
        setSyncingId(null);
      }
    },
    [load, onRecordsChanged],
  );

  const filtered = useMemo(() => {
    const q = debouncedQuery.trim().toLowerCase();
    return items.filter(item => {
      const matchesStatus =
        filter === 'all' ||
        (filter === 'sealed' && item.status === 'verified') ||
        (filter === 'drafts' && item.status === 'pending');
      const matchesQuery =
        !q ||
        item.id.toLowerCase().includes(q) ||
        item.title.toLowerCase().includes(q) ||
        (item.transcript || '').toLowerCase().includes(q);
      return matchesStatus && matchesQuery;
    });
  }, [debouncedQuery, filter, items]);

  const renderHistoryItem = useCallback(
    ({ item }: { item: HistoryItem }) => (
      <HistoryRowCard
        item={item}
        syncing={syncingId === item.id}
        onOpenNoteCard={handleOpenNoteCard}
        onOpenPdfCard={handleOpenPdfCard}
        onSyncDraft={handleSyncDraft}
      />
    ),
    [handleOpenNoteCard, handleOpenPdfCard, handleSyncDraft, syncingId],
  );

  return (
    <View style={styles.container}>
      <View style={styles.heading}>
        <Text style={styles.screenTitle}>HISTORY</Text>
        <Text style={styles.headingHint}>Saved encounters and offline drafts</Text>
      </View>
      <View style={styles.searchBarRow}>
        <TextInput
          style={styles.searchInput}
          value={query}
          onChangeText={setQuery}
          placeholder="Search ID, medication, or dictation..."
          placeholderTextColor={colors.textMuted}
          accessibilityLabel="Search history"
        />
        {query.length > 0 ? (
          <TouchableOpacity
            style={styles.clearBtn}
            onPress={() => setQuery('')}
            accessibilityRole="button"
            accessibilityLabel="Clear search">
            <Text style={styles.clearText}>CLEAR</Text>
          </TouchableOpacity>
        ) : null}
        <TouchableOpacity
          style={styles.refreshBtn}
          onPress={load}
          accessibilityRole="button"
          accessibilityLabel="Refresh history">
          <Text style={styles.refreshText}>REFRESH</Text>
        </TouchableOpacity>
      </View>
      <View style={styles.filters}>
        {([
          ['all', `ALL  ·  ${items.length}`],
          ['sealed', `SEALED  ·  ${items.filter(item => item.status === 'verified').length}`],
          ['drafts', `DRAFTS  ·  ${items.filter(item => item.status === 'pending').length}`],
        ] as const).map(([key, label]) => {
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
        ListHeaderComponent={
          <View>
            {loadError ? (
              <Card style={{ borderColor: colors.danger }}>
                <StatusBadge label="HISTORY UNAVAILABLE" tone="danger" />
                <Text style={styles.tamperText}>{loadError}</Text>
                <TouchableOpacity style={styles.retryButton} onPress={load} accessibilityRole="button">
                  <Text style={styles.refreshText}>TRY AGAIN</Text>
                </TouchableOpacity>
              </Card>
            ) : null}
            {verification && !verification.valid ? (
              <Card style={{ borderColor: colors.danger, backgroundColor: colors.dangerBg }}>
                <StatusBadge label="LEDGER INTEGRITY ALERT" tone="danger" />
                <Text style={styles.tamperText}>
                  {verification.reason || 'Audit chain mismatch detected in edge ledger.'}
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
                ? 'Loading records…'
                : loadError
                  ? 'Try refreshing when your connection is available.'
                  : query || filter !== 'all'
                    ? 'No records match this search or filter.'
                    : 'No records yet. Start a dictation from Record.'}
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
  headingHint: { fontSize: font.small, color: colors.textMuted, marginTop: spacing.xs },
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
  tamperText: { fontSize: font.body, fontWeight: '700', color: colors.danger, marginTop: spacing.sm },
  refreshText: { fontSize: 12, fontWeight: '900', color: colors.primary },
  filters: { flexDirection: 'row', gap: spacing.sm, paddingHorizontal: spacing.md, paddingBottom: spacing.sm },
  filterChip: { flex: 1, minHeight: 44, paddingHorizontal: spacing.xs, borderRadius: radius.round, borderWidth: 1.5, borderColor: colors.border, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.surface },
  filterChipSelected: { borderColor: colors.primary, backgroundColor: colors.surfaceRaised },
  filterText: { fontSize: 11, fontWeight: '800', color: colors.textMuted, textAlign: 'center' },
  filterTextSelected: { color: colors.primary },
  retryButton: { minHeight: 48, justifyContent: 'center', marginTop: spacing.xs },
  list: { flex: 1 },
  content: { padding: spacing.md, paddingTop: spacing.sm, paddingBottom: spacing.xl },
  rowHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  idText: { fontSize: 12, fontFamily: 'monospace', color: colors.textMuted },
  title: { fontSize: font.title, lineHeight: 28, fontWeight: '900', color: colors.text, marginTop: spacing.sm },
  time: { fontSize: font.small, color: colors.textMuted, marginTop: spacing.xs },
  snippet: { fontSize: font.small, color: colors.text, marginTop: spacing.sm, lineHeight: 19 },
  emptyState: { alignItems: 'center', gap: spacing.md, marginTop: spacing.xl, padding: spacing.md },
  empty: { textAlign: 'center', color: colors.textMuted, fontSize: font.body, lineHeight: 24 },
  actionsRow: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.md },
  cardBtn: {
    flex: 1,
    minHeight: 52,
    paddingVertical: 10,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardBtnPrimary: { backgroundColor: colors.primary },
  cardBtnText: { color: colors.primary, fontWeight: '700', fontSize: font.small },
  cardBtnPrimaryText: { color: '#FFFFFF', fontWeight: '800', fontSize: font.small },
});
