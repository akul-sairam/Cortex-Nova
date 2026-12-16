import React, { useCallback, useEffect, useState } from 'react';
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
import { replaceLocalDraftWithSynced } from '../storage';
import type { ClinicalNote, HistoryItem } from '../types';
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

export default function HistoryScreen({
  refreshTrigger,
  onOpenNote,
  onOpenPdf,
  onRecordsChanged,
}: Props) {
  const [items, setItems] = useState<HistoryItem[]>([]);
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);
  const [syncingId, setSyncingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getHistory();
      setItems(res.items);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load, refreshTrigger]);

  const handleSyncDraft = async (item: HistoryItem) => {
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
  };

  const filtered = items.filter(item => {
    const q = query.trim().toLowerCase();
    if (!q) {
      return true;
    }
    return (
      item.id.toLowerCase().includes(q) ||
      item.title.toLowerCase().includes(q) ||
      (item.transcript || '').toLowerCase().includes(q)
    );
  });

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
        <TouchableOpacity style={styles.refreshBtn} onPress={load}>
          <Text style={styles.refreshText}>Refresh</Text>
        </TouchableOpacity>
      </View>

      <FlatList
        style={styles.list}
        contentContainerStyle={styles.content}
        data={filtered}
        keyExtractor={item => item.id}
        ListEmptyComponent={
          <Text style={styles.empty}>
            {loading
              ? 'Loading records...'
              : 'No records yet. Use REC (MIC or TEXT) to create one.'}
          </Text>
        }
        renderItem={({ item }) => {
          const badge = badges[item.status] || badges.unverified;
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
                {item.note ? (
                  <>
                    <TouchableOpacity
                      style={styles.cardBtn}
                      onPress={() => onOpenNote(item.transcript || '', item.note)}>
                      <Text style={styles.cardBtnText}>Open Note</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      style={[styles.cardBtn, styles.cardBtnPrimary]}
                      onPress={() => onOpenPdf(item.note!, item.transcript)}>
                      <Text style={styles.cardBtnPrimaryText}>Export PDF</Text>
                    </TouchableOpacity>
                  </>
                ) : (
                  <TouchableOpacity
                    style={[styles.cardBtn, styles.cardBtnPrimary]}
                    disabled={syncingId === item.id}
                    onPress={() => handleSyncDraft(item)}>
                    <Text style={styles.cardBtnPrimaryText}>
                      {syncingId === item.id ? 'Syncing...' : 'Extract & Seal'}
                    </Text>
                  </TouchableOpacity>
                )}
              </View>
            </Card>
          );
        }}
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
    justifyContent: 'center',
  },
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
    paddingVertical: 10,
    borderRadius: radius.sm,
    borderWidth: 1,
    borderColor: colors.primary,
    alignItems: 'center',
  },
  cardBtnPrimary: { backgroundColor: colors.primary },
  cardBtnText: { color: colors.primary, fontWeight: '700', fontSize: font.small },
  cardBtnPrimaryText: { color: '#FFFFFF', fontWeight: '700', fontSize: font.small },
});
