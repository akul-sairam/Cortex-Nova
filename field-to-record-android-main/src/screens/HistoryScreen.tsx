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
import {
  deleteHistoryItem,
  loadHistoryNote,
  replaceLocalDraftWithSynced,
} from '../storage';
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

const badges = {
  sample: { label: 'Sample', tone: 'warning' },
  verified: { label: 'Verified', tone: 'success' },
  local: { label: 'Local Seal', tone: 'success' },
  pending: { label: 'Pending Sync', tone: 'warning' },
  unverified: { label: 'Unverified', tone: 'danger' },
} as const;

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
  syncing: boolean;
  onOpenNoteCard: (item: HistoryItem) => void;
  onOpenPdfCard: (item: HistoryItem) => void;
  onSyncDraft: (item: HistoryItem) => void;
  onDeleteLocal: (item: HistoryItem) => void;
};

const HistoryRowCard = memo(function HistoryRowCardInner({
  item,
  syncing,
  onOpenNoteCard,
  onOpenPdfCard,
  onSyncDraft,
  onDeleteLocal,
}: RowProps) {
  const badge = badges[item.status] || badges.unverified;
  const hasNote = Boolean(item.note || item.hasNote);
  const isPending = item.status === 'pending';

  return (
    <Card>
      <View style={styles.rowHeader}>
        <StatusBadge label={badge.label} tone={badge.tone} />
        <Text style={styles.idText}>{item.id}</Text>
      </View>
      <Text style={styles.title}>{item.title}</Text>
      <Text style={styles.time}>{formatReadableTime(item.time)}</Text>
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
            accessibilityLabel={`Open note ${item.id}`}>
            <Text style={styles.cardBtnText}>Open Note</Text>
          </TouchableOpacity>
        ) : null}
        {hasNote && !isPending ? (
          <TouchableOpacity
            style={[styles.cardBtn, styles.cardBtnPrimary]}
            onPress={() => onOpenPdfCard(item)}
            accessibilityRole="button"
            accessibilityLabel={`Export PDF for ${item.id}`}>
            <Text style={styles.cardBtnPrimaryText}>Export PDF</Text>
          </TouchableOpacity>
        ) : null}
        {isPending ? (
          <TouchableOpacity
            style={[styles.cardBtn, styles.cardBtnPrimary]}
            disabled={syncing || !item.transcript}
            onPress={() => onSyncDraft(item)}
            accessibilityRole="button"
            accessibilityLabel={`Extract and seal draft ${item.id}`}>
            <Text style={styles.cardBtnPrimaryText}>
              {syncing ? 'Syncing...' : 'Extract & Seal'}
            </Text>
          </TouchableOpacity>
        ) : null}
      </View>
      {isPending ? (
        <View style={styles.secondaryRow}>
          {hasNote ? (
            <TouchableOpacity
              style={styles.linkBtn}
              onPress={() => onOpenPdfCard(item)}
              accessibilityRole="button"
              accessibilityLabel={`Export provisional PDF for ${item.id}`}>
              <Text style={styles.linkBtnText}>Provisional PDF</Text>
            </TouchableOpacity>
          ) : null}
          <TouchableOpacity
            style={styles.linkBtn}
            onPress={() => onDeleteLocal(item)}
            accessibilityRole="button"
            accessibilityLabel={`Delete local draft ${item.id}`}>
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
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [online, setOnline] = useState<boolean | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [verification, setVerification] = useState<LedgerVerifyResult | null>(null);
  const [filter, setFilter] = useState<'all' | 'sealed' | 'drafts' | 'unverified'>('all');

  useEffect(() => {
    const id = setTimeout(() => setDebouncedQuery(query), 150);
    return () => clearTimeout(id);
  }, [query]);

  const load = useCallback(async (isPull = false) => {
    if (isPull) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setLoadError(null);
    try {
      const res = await getHistory();
      setItems(res.items);
      setOnline(res.online);
      setVerification(res.verification);
    } catch (e: unknown) {
      setLoadError(e instanceof Error ? e.message : 'Could not load saved records.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    load(false);
  }, [load, refreshTrigger]);

  const handleOpenNoteCard = useCallback(
    async (item: HistoryItem) => {
      const resolvedNote = item.note ?? (await loadHistoryNote(item.id));
      if (!resolvedNote) {
        Alert.alert(
          'Note payload missing',
          'The saved structured payload could not be loaded locally. Pull to refresh from the edge server or tap Extract & Seal.',
        );
        return;
      }
      const itemVerificationValid =
        item.status === 'unverified'
          ? false
          : item.status === 'verified' || item.status === 'local'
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
        Alert.alert(
          'PDF unavailable',
          'The structured payload is not cached on this device.',
        );
        return;
      }
      const itemVerificationValid =
        item.status === 'unverified'
          ? false
          : item.status === 'verified' || item.status === 'local'
          ? verification?.valid ?? null
          : null;
      onOpenPdf(resolvedNote, item.transcript, itemVerificationValid);
    },
    [onOpenPdf, verification?.valid],
  );

  const handleSyncDraft = useCallback(
    async (item: HistoryItem) => {
      if (!item.transcript) {
        Alert.alert('Cannot sync', 'This draft has no transcript text.');
        return;
      }
      setSyncingId(item.id);
      try {
        const extracted = await extractNote(item.transcript, item.id);
        if (!extracted.auditHash || extracted.auditHash === 'UNSEALED-OFFLINE') {
          Alert.alert(
            'Still offline',
            'Could not reach the edge server to seal this record. It remains in Pending Sync.',
          );
          return;
        }
        const syncedItem: HistoryItem = {
          id: extracted.encounterId || item.id,
          title: extracted.title || item.title,
          time: extracted.timestamp || new Date().toISOString(),
          status: extracted.sealScope === 'local' ? 'local' : 'verified',
          transcript: item.transcript,
          audioPath: item.audioPath,
          audioSha256: item.audioSha256,
          hasNote: true,
          note: {
            ...extracted,
            audioPath: extracted.audioPath ?? item.audioPath,
            audioSha256: extracted.audioSha256 ?? item.audioSha256,
          },
        };
        await replaceLocalDraftWithSynced(item.id, syncedItem);
        onRecordsChanged();
        await load(false);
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

  const handleDeleteLocal = useCallback(
    (item: HistoryItem) => {
      Alert.alert(
        'Delete local draft?',
        `Remove "${item.title}" from this device? This cannot be undone.`,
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

  const unverifiedCount = useMemo(
    () => items.filter(item => item.status === 'unverified').length,
    [items],
  );

  const filtered = useMemo(() => {
    const q = debouncedQuery.trim().toLowerCase();
    return items.filter(item => {
      const matchesStatus =
        filter === 'all' ||
        (filter === 'sealed' && (item.status === 'verified' || item.status === 'local')) ||
        (filter === 'drafts' && item.status === 'pending') ||
        (filter === 'unverified' && item.status === 'unverified');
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
        onDeleteLocal={handleDeleteLocal}
      />
    ),
    [handleDeleteLocal, handleOpenNoteCard, handleOpenPdfCard, handleSyncDraft, syncingId],
  );

  const filterChips = useMemo(() => {
    const base: Array<[typeof filter, string]> = [
      ['all', `ALL · ${items.length}`],
      ['sealed', `SEALED · ${items.filter(i => i.status === 'verified' || i.status === 'local').length}`],
      ['drafts', `DRAFTS · ${items.filter(i => i.status === 'pending').length}`],
    ];
    if (unverifiedCount > 0) {
      base.push(['unverified', `ALERT · ${unverifiedCount}`]);
    }
    return base;
  }, [items, unverifiedCount]);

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
          onPress={() => load(false)}
          accessibilityRole="button"
          accessibilityLabel="Refresh history">
          <Text style={styles.refreshText}>REFRESH</Text>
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
            {online === false && !items.some(i => i.status === 'local') ? (
              <Card style={styles.offlineBanner}>
                <StatusBadge label="ON-DEVICE STANDALONE" tone="success" />
                <Text style={styles.offlineText}>
                  All records are stored and SHA-256 sealed directly on this phone. No laptop required.
                </Text>
              </Card>
            ) : null}
            {loadError ? (
              <Card style={{ borderColor: colors.danger }}>
                <StatusBadge label="HISTORY UNAVAILABLE" tone="danger" />
                <Text style={styles.tamperText}>{loadError}</Text>
                <TouchableOpacity
                  style={styles.retryButton}
                  onPress={() => load(false)}
                  accessibilityRole="button"
                  accessibilityLabel="Retry loading history">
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
  offlineBanner: { borderColor: colors.warning },
  offlineText: { fontSize: font.small, color: colors.textMuted, marginTop: spacing.xs, lineHeight: 19 },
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
  secondaryRow: { flexDirection: 'row', justifyContent: 'space-between', marginTop: spacing.xs },
  linkBtn: { paddingVertical: spacing.xs, paddingHorizontal: spacing.xs },
  linkBtnText: { fontSize: font.small, color: colors.primary, fontWeight: '700' },
  deleteBtnText: { fontSize: font.small, color: colors.danger, fontWeight: '700' },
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
