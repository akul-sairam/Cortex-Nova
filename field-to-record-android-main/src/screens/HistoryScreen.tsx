import React, { memo, useCallback, useEffect, useMemo, useState } from 'react';
import {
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
              onPress={() => onOpenNoteCard(item)}>
              <Text style={styles.cardBtnText}>Open Note</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.cardBtn, styles.cardBtnPrimary]}
              onPress={() => onOpenPdfCard(item)}>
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
  const [syncingId, setSyncingId] = useState<string | null>(null);
  const [verification, setVerification] = useState<LedgerVerifyResult | null>(null);

  useEffect(() => {
    const id = setTimeout(() => setDebouncedQuery(query), 150);
    return () => clearTimeout(id);
  }, [query]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getHistory();
      setItems(res.items);
      setVerification(res.verification);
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
    if (!q) {
      return items;
    }
    return items.filter(
      item =>
        item.id.toLowerCase().includes(q) ||
        item.title.toLowerCase().includes(q) ||
        (item.transcript || '').toLowerCase().includes(q),
    );
  }, [debouncedQuery, items]);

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
      <View style={styles.searchBarRow}>
        <TextInput
          style={styles.searchInput}
          value={query}
          onChangeText={setQuery}
          placeholder="Search ID, medication, or dictation..."
          placeholderTextColor={colors.textMuted}
        />
        {query.length > 0 ? (
          <TouchableOpacity style={styles.clearBtn} onPress={() => setQuery('')}>
            <Text style={styles.clearText}>Clear</Text>
          </TouchableOpacity>
        ) : null}
        <TouchableOpacity style={styles.refreshBtn} onPress={load}>
          <Text style={styles.refreshText}>Refresh</Text>
        </TouchableOpacity>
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
          verification && !verification.valid ? (
            <Card style={{ borderColor: colors.danger, backgroundColor: colors.dangerBg }}>
              <StatusBadge label="Ledger Integrity Alert" tone="danger" />
              <Text style={styles.tamperText}>
                {verification.reason || 'Audit chain mismatch detected in edge ledger.'}
              </Text>
            </Card>
          ) : undefined
        }
        ListEmptyComponent={
          <Text style={styles.empty}>
            {loading
              ? 'Loading records...'
              : 'No records yet. Use REC (MIC or TEXT) to create one.'}
          </Text>
        }
        renderItem={renderHistoryItem}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  searchBarRow: {
    flexDirection: 'row',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
  },
  searchInput: {
    flex: 1,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    fontSize: font.small,
    color: colors.text,
  },
  refreshBtn: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    minHeight: 48,
    justifyContent: 'center',
  },
  clearBtn: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.sm,
    minHeight: 48,
    justifyContent: 'center',
  },
  clearText: { fontSize: font.small, fontWeight: '600', color: colors.textMuted },
  tamperText: { fontSize: font.small, fontWeight: '700', color: colors.danger, marginTop: spacing.xs },
  refreshText: { fontSize: font.small, fontWeight: '700', color: colors.primary },
  list: { flex: 1 },
  content: { padding: spacing.lg, paddingTop: spacing.sm },
  rowHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  idText: { fontSize: 12, fontFamily: 'monospace', color: colors.textMuted },
  title: { fontSize: font.title, fontWeight: '700', color: colors.text, marginTop: spacing.sm },
  time: { fontSize: font.small, color: colors.textMuted, marginTop: spacing.xs },
  snippet: { fontSize: font.small, color: colors.text, marginTop: spacing.sm, lineHeight: 19 },
  empty: { textAlign: 'center', color: colors.textMuted, marginTop: spacing.xl, fontSize: font.body },
  actionsRow: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.md },
  cardBtn: {
    flex: 1,
    minHeight: 46,
    paddingVertical: 10,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  cardBtnPrimary: { backgroundColor: colors.primary },
  cardBtnText: { color: colors.primary, fontWeight: '700', fontSize: font.small },
  cardBtnPrimaryText: { color: '#FFFFFF', fontWeight: '700', fontSize: font.small },
});
