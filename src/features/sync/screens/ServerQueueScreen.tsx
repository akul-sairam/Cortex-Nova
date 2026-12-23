import React, { useEffect, useState } from 'react';
import { FlatList, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import type { ServerQueueItem, ServerQueueState } from '../services/serverQueue';
import Button from '../../../shared/components/Button';
import Card from '../../../shared/components/Card';
import StatusBadge from '../../../shared/components/StatusBadge';
import { colors, font, radius, spacing } from '../../../core/theme/theme';

type Props = {
  queueState: ServerQueueState;
  serverEndpoint: string;
  isOnline: boolean | null;
  syncing: boolean;
  onSyncNow: () => void;
  onSaveEndpoint: (url: string) => void;
};

type QueueViewTab = 'pending' | 'sent';

function formatTime(iso: string | null): string {
  if (!iso) {
    return 'Never';
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return iso;
  }
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export default function ServerQueueScreen({
  queueState,
  serverEndpoint,
  isOnline,
  syncing,
  onSyncNow,
  onSaveEndpoint,
}: Props) {
  const { pending, sent, sentCount, lastSyncedAt } = queueState;
  const knownOnline = isOnline === true;
  const hasEndpoint = serverEndpoint.trim().length > 0;
  const pendingCount = pending.length;
  const [endpointDraft, setEndpointDraft] = useState(serverEndpoint);
  const [viewTab, setViewTab] = useState<QueueViewTab>('pending');

  useEffect(() => {
    setEndpointDraft(serverEndpoint);
  }, [serverEndpoint]);

  const badgeLabel = syncing
    ? 'SYNCING QUEUE…'
    : knownOnline
    ? 'ONLINE · AUTO-SYNC READY'
    : 'OFFLINE · WAITING FOR INTERNET';

  const badgeTone = knownOnline ? 'success' : 'danger';

  const listData = viewTab === 'pending' ? pending : sent;

  const renderItem = ({ item }: { item: ServerQueueItem }) => {
    const isSent = item.status === 'sent';
    return (
      <Card style={isSent ? styles.itemCardSent : styles.itemCard}>
        <View style={styles.itemHeader}>
          <Text style={styles.itemTitle} numberOfLines={2}>
            {item.title}
          </Text>
          <StatusBadge
            label={
              isSent
                ? 'SENT'
                : syncing
                ? 'SYNCING…'
                : !hasEndpoint
                ? 'PENDING'
                : knownOnline
                ? 'READY'
                : 'WAITING'
            }
            tone={
              isSent || syncing || (hasEndpoint && knownOnline)
                ? 'success'
                : 'warning'
            }
          />
        </View>
        <Text style={styles.itemId} numberOfLines={1}>
          ID: {item.id}
        </Text>
        <Text style={styles.itemMeta}>
          Queued: {formatTime(item.queuedAt)}
        </Text>
        {isSent && item.sentAt ? (
          <Text style={styles.itemSentMeta}>
            Sent: {formatTime(item.sentAt)}
          </Text>
        ) : null}
        {!isSent && item.attempts > 0 ? (
          <Text style={styles.itemMeta}>
            Attempts: {item.attempts}
            {item.lastAttemptAt ? ` · Last try ${formatTime(item.lastAttemptAt)}` : ''}
          </Text>
        ) : null}
        {!isSent && item.lastError ? (
          <Text style={styles.itemError}>Last error: {item.lastError}</Text>
        ) : null}
        <Text style={styles.itemHint}>
          {isSent
            ? 'Server confirmed this JSON record was saved.'
            : !hasEndpoint
            ? 'Saved locally as Pending across restarts. Will sync once a server endpoint is configured.'
            : knownOnline
            ? 'Moves to Sent only after the server confirms save.'
            : 'No internet connection — will retry with the same ID when online.'}
        </Text>
      </Card>
    );
  };

  return (
    <View style={styles.container}>
      <FlatList
        data={listData}
        keyExtractor={item => `${item.status}-${item.id}`}
        renderItem={renderItem}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.content}
        ListHeaderComponent={
          <View style={styles.headerBlock}>
            <Text style={styles.title}>SERVER QUEUE</Text>
            <Text style={styles.subtitle}>
              Every generated JSON record is sent to both PDF/History and this queue with the same stable ID. Confirmed uploads move to Sent.
            </Text>

            <Card
              style={
                !hasEndpoint
                  ? styles.statusCardPending
                  : knownOnline
                  ? styles.statusCardOnline
                  : styles.statusCardOffline
              }>
              <View style={styles.statusRow}>
                <StatusBadge label={badgeLabel} tone={badgeTone} />
              </View>
              <Text style={styles.syncMeta}>
                {hasEndpoint
                  ? `Endpoint: ${serverEndpoint}`
                  : 'Server not created yet — records stay Pending locally across restarts.'}
              </Text>
              <Text style={styles.syncMeta}>
                Last confirmed sync: {formatTime(lastSyncedAt)}
              </Text>
            </Card>

            <Card style={styles.endpointCard}>
              <Text style={styles.endpointLabel}>SERVER ENDPOINT (OPTIONAL)</Text>
              <TextInput
                style={styles.endpointInput}
                value={endpointDraft}
                onChangeText={setEndpointDraft}
                placeholder="https://your-server.example/api/records"
                placeholderTextColor={colors.textMuted}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                accessibilityLabel="Server sync endpoint URL"
              />
              <View style={styles.endpointActions}>
                <View style={styles.endpointBtn}>
                  <Button
                    title="SAVE URL"
                    compact
                    onPress={() => onSaveEndpoint(endpointDraft)}
                    disabled={endpointDraft.trim() === serverEndpoint}
                  />
                </View>
                {hasEndpoint ? (
                  <View style={styles.endpointBtn}>
                    <Button
                      title="CLEAR"
                      variant="outline"
                      compact
                      onPress={() => {
                        setEndpointDraft('');
                        onSaveEndpoint('');
                      }}
                    />
                  </View>
                ) : null}
              </View>
            </Card>

            <View style={styles.kpiRow}>
              <TouchableOpacity
                style={styles.kpiTouch}
                activeOpacity={0.8}
                accessibilityRole="tab"
                accessibilityState={{ selected: viewTab === 'pending' }}
                onPress={() => setViewTab('pending')}>
                <Card
                  style={
                    viewTab === 'pending'
                      ? styles.kpiCardPendingActive
                      : pendingCount > 0
                      ? styles.kpiCardPending
                      : styles.kpiCardNeutral
                  }>
                  <Text style={styles.kpiLabel}>PENDING</Text>
                  <Text
                    style={[
                      styles.kpiValue,
                      pendingCount > 0 && styles.kpiValuePending,
                    ]}>
                    {pendingCount}
                  </Text>
                  <Text style={styles.kpiHint}>Tap to view</Text>
                </Card>
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.kpiTouch}
                activeOpacity={0.8}
                accessibilityRole="tab"
                accessibilityState={{ selected: viewTab === 'sent' }}
                onPress={() => setViewTab('sent')}>
                <Card
                  style={
                    viewTab === 'sent'
                      ? styles.kpiCardSentActive
                      : styles.kpiCardSent
                  }>
                  <Text style={styles.kpiLabel}>SENT</Text>
                  <Text style={[styles.kpiValue, styles.kpiValueSent]}>
                    {sentCount}
                  </Text>
                  <Text style={styles.kpiHint}>Tap to view</Text>
                </Card>
              </TouchableOpacity>
            </View>

            {viewTab === 'pending' && pendingCount > 0 ? (
              <Button
                title={
                  syncing
                    ? 'SYNCING…'
                    : knownOnline
                    ? 'SYNC NOW'
                    : 'WAITING FOR INTERNET'
                }
                loading={syncing}
                disabled={!knownOnline || syncing}
                onPress={onSyncNow}
              />
            ) : null}

            <View style={styles.filterRow}>
              <TouchableOpacity
                style={[styles.filterChip, viewTab === 'pending' && styles.filterChipActive]}
                onPress={() => setViewTab('pending')}
                accessibilityRole="button">
                <Text
                  style={[
                    styles.filterChipText,
                    viewTab === 'pending' && styles.filterChipTextActive,
                  ]}>
                  PENDING ({pendingCount})
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.filterChip, viewTab === 'sent' && styles.filterChipActive]}
                onPress={() => setViewTab('sent')}
                accessibilityRole="button">
                <Text
                  style={[
                    styles.filterChipText,
                    viewTab === 'sent' && styles.filterChipTextActive,
                  ]}>
                  SENT ({sent.length})
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        }
        ListEmptyComponent={
          viewTab === 'pending' ? (
            <Card style={styles.emptyCard}>
              <StatusBadge label="ALL CONFIRMED" tone="success" />
              <Text style={styles.emptyTitle}>No pending records</Text>
              <Text style={styles.emptyBody}>
                Converted handover JSON records appear here with a stable ID and stay Pending until the server confirms they are saved.
              </Text>
            </Card>
          ) : (
            <Card style={styles.emptyCardNeutral}>
              <StatusBadge label="NO UPLOADS YET" tone="warning" />
              <Text style={styles.emptyTitle}>No sent records yet</Text>
              <Text style={styles.emptyBody}>
                Once a server endpoint is configured and confirms a record was saved, it moves here with its upload timestamp.
              </Text>
            </Card>
          )
        }
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.md, paddingBottom: spacing.xl, gap: spacing.sm },
  headerBlock: { gap: spacing.sm, marginBottom: spacing.xs },
  title: {
    fontSize: font.heading,
    lineHeight: 32,
    fontWeight: '900',
    color: colors.text,
    letterSpacing: 0.3,
  },
  subtitle: {
    fontSize: font.small,
    color: colors.textMuted,
    lineHeight: 19,
  },
  statusCardOnline: { borderColor: colors.success, marginBottom: 0 },
  statusCardPending: { borderColor: colors.warning, marginBottom: 0 },
  statusCardOffline: { borderColor: colors.danger, backgroundColor: colors.dangerBg, marginBottom: 0 },
  statusRow: { flexDirection: 'row', alignItems: 'center' },
  syncMeta: {
    fontSize: font.small,
    color: colors.textMuted,
    marginTop: spacing.xs,
    fontVariant: ['tabular-nums'],
  },
  endpointCard: { marginBottom: 0, gap: spacing.xs },
  endpointLabel: {
    fontSize: 11,
    fontWeight: '900',
    color: colors.textMuted,
    letterSpacing: 0.6,
  },
  endpointInput: {
    minHeight: 46,
    borderWidth: 1.5,
    borderColor: colors.border,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.sm,
    fontSize: font.small,
    color: colors.text,
    backgroundColor: colors.background,
  },
  endpointActions: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.xs },
  endpointBtn: { flex: 1 },
  kpiRow: { flexDirection: 'row', gap: spacing.sm },
  kpiTouch: { flex: 1 },
  kpiCardNeutral: { marginBottom: 0, alignItems: 'center', gap: 2 },
  kpiCardPending: {
    marginBottom: 0,
    alignItems: 'center',
    gap: 2,
    borderColor: colors.warning,
    backgroundColor: colors.warningBg,
  },
  kpiCardPendingActive: {
    marginBottom: 0,
    alignItems: 'center',
    gap: 2,
    borderWidth: 2,
    borderColor: colors.warning,
    backgroundColor: colors.warningBg,
  },
  kpiCardSent: {
    marginBottom: 0,
    alignItems: 'center',
    gap: 2,
    borderColor: colors.success,
    backgroundColor: colors.successBg,
  },
  kpiCardSentActive: {
    marginBottom: 0,
    alignItems: 'center',
    gap: 2,
    borderWidth: 2,
    borderColor: colors.success,
    backgroundColor: colors.successBg,
  },
  kpiLabel: {
    fontSize: 11,
    fontWeight: '900',
    color: colors.textMuted,
    letterSpacing: 0.6,
  },
  kpiValue: {
    fontSize: 32,
    lineHeight: 38,
    fontWeight: '900',
    color: colors.text,
    fontVariant: ['tabular-nums'],
  },
  kpiValuePending: { color: colors.warning },
  kpiValueSent: { color: colors.success },
  kpiHint: { fontSize: 11, color: colors.textMuted, fontWeight: '700' },
  filterRow: { flexDirection: 'row', gap: spacing.sm, marginTop: spacing.xs },
  filterChip: {
    flex: 1,
    minHeight: 40,
    borderRadius: radius.sm,
    borderWidth: 1.5,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  filterChipActive: {
    borderColor: colors.primary,
    backgroundColor: colors.surfaceRaised,
  },
  filterChipText: {
    fontSize: 12,
    fontWeight: '800',
    color: colors.textMuted,
    letterSpacing: 0.4,
  },
  filterChipTextActive: {
    color: colors.text,
  },
  itemCard: {
    marginBottom: spacing.sm,
    borderLeftWidth: 4,
    borderLeftColor: colors.warning,
    gap: spacing.xs,
  },
  itemCardSent: {
    marginBottom: spacing.sm,
    borderLeftWidth: 4,
    borderLeftColor: colors.success,
    gap: spacing.xs,
  },
  itemHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: spacing.sm,
  },
  itemTitle: {
    flex: 1,
    fontSize: font.body,
    fontWeight: '800',
    color: colors.text,
    lineHeight: 22,
  },
  itemId: {
    fontSize: 12,
    fontFamily: 'monospace',
    color: colors.primary,
    fontWeight: '700',
  },
  itemMeta: {
    fontSize: font.small,
    color: colors.textMuted,
    fontVariant: ['tabular-nums'],
  },
  itemSentMeta: {
    fontSize: font.small,
    color: colors.success,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  itemError: {
    fontSize: 12,
    color: colors.danger,
    fontWeight: '700',
  },
  itemHint: {
    fontSize: 12,
    color: colors.textMuted,
    lineHeight: 17,
  },
  emptyCard: {
    alignItems: 'flex-start',
    gap: spacing.xs,
    borderColor: colors.success,
    borderRadius: radius.md,
  },
  emptyCardNeutral: {
    alignItems: 'flex-start',
    gap: spacing.xs,
    borderColor: colors.border,
    borderRadius: radius.md,
  },
  emptyTitle: {
    fontSize: font.title,
    fontWeight: '900',
    color: colors.text,
    marginTop: spacing.xs,
  },
  emptyBody: {
    fontSize: font.small,
    color: colors.textMuted,
    lineHeight: 19,
  },
});
