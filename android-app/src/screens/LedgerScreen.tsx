import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  RefreshControl,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { fetchLedger, verifyLedgerChain } from '../api';
import ActionButton from '../components/ActionButton';
import ErrorBanner from '../components/ErrorBanner';
import SectionCard from '../components/SectionCard';
import StatusBadge from '../components/StatusBadge';
import { colors, font, radius, spacing } from '../theme';
import type { AuditBlock, LedgerVerificationResult } from '../types';

interface Props {
  serverUrl: string;
  refreshSignal: number;
}

const shortHash = (h?: string) => {
  if (!h) return '—';
  if (h.length <= 20) return h;
  return `${h.slice(0, 12)}...${h.slice(-8)}`;
};

export default function LedgerScreen({ serverUrl, refreshSignal }: Props) {
  const [blocks, setBlocks] = useState<AuditBlock[]>([]);
  const [verification, setVerification] = useState<LedgerVerificationResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [verifying, setVerifying] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [expandedIndex, setExpandedIndex] = useState<number | null>(null);

  const loadLedgerData = useCallback(
    async (verifyToo = true) => {
      setLoading(true);
      setErrorMsg(null);
      try {
        const [history, ver] = await Promise.all([
          fetchLedger(50, serverUrl),
          verifyToo ? verifyLedgerChain(serverUrl) : Promise.resolve(null),
        ]);
        setBlocks(Array.isArray(history) ? history : []);
        if (ver) {
          setVerification(ver);
        }
      } catch (err: any) {
        setErrorMsg(err?.message ?? 'Failed to reach backend — check Server Settings.');
      } finally {
        setLoading(false);
      }
    },
    [serverUrl],
  );

  const handleVerifyOnly = async () => {
    setVerifying(true);
    setErrorMsg(null);
    try {
      const ver = await verifyLedgerChain(serverUrl);
      setVerification(ver);
    } catch (err: any) {
      setErrorMsg(err?.message ?? 'Chain integrity check failed.');
    } finally {
      setVerifying(false);
    }
  };

  useEffect(() => {
    loadLedgerData(true);
  }, [loadLedgerData, refreshSignal]);

  return (
    <View style={styles.container}>
      <View style={styles.topControls}>
        <ActionButton
          title="Verify Chain Integrity"
          variant="primary"
          loading={verifying}
          onPress={handleVerifyOnly}
        />

        {verification ? (
          <View
            style={[
              styles.verifyBanner,
              verification.is_valid ? styles.verifyOk : styles.verifyTampered,
            ]}>
            <View style={styles.verifyTop}>
              <StatusBadge
                label={verification.is_valid ? 'Chain Valid' : 'Tamper Detected'}
                tone={verification.is_valid ? 'success' : 'danger'}
              />
              <Text style={styles.verifyCount}>{verification.total_blocks} blocks</Text>
            </View>
            <Text style={styles.verifyMsg}>{verification.message}</Text>
            {verification.broken_block_index != null ? (
              <Text style={styles.tamperWarn}>
                Broken Block Index: #{verification.broken_block_index}
              </Text>
            ) : null}
            <Text numberOfLines={1} style={styles.tipHash}>
              Tip Hash: {verification.latest_block_hash}
            </Text>
          </View>
        ) : null}
      </View>

      {errorMsg ? (
        <View style={styles.errorWrap}>
          <ErrorBanner message={errorMsg} onRetry={() => loadLedgerData(true)} />
        </View>
      ) : null}

      {loading && blocks.length === 0 ? (
        <View style={styles.center}>
          <ActivityIndicator color={colors.primary} size="large" />
          <Text style={styles.loadingText}>Loading audit ledger...</Text>
        </View>
      ) : (
        <FlatList
          data={blocks}
          keyExtractor={item => `${item.index}-${item.block_hash}`}
          contentContainerStyle={styles.listContent}
          refreshControl={
            <RefreshControl
              refreshing={loading}
              onRefresh={() => loadLedgerData(true)}
              tintColor={colors.primary}
            />
          }
          renderItem={({ item }) => {
            const expanded = expandedIndex === item.index;
            return (
              <SectionCard style={styles.blockCard}>
                <TouchableOpacity
                  activeOpacity={0.75}
                  onPress={() => setExpandedIndex(expanded ? null : item.index)}
                  style={styles.blockBtn}>
                  <View style={styles.blockTop}>
                    <Text style={styles.blockNum}>Block #{item.index}</Text>
                    <Text style={styles.encounterId}>{item.encounter_id}</Text>
                  </View>
                  <Text style={styles.blockTs}>{item.timestamp}</Text>
                  <View style={styles.hashPreviewRow}>
                    <Text style={styles.hashPreview}>{shortHash(item.block_hash)}</Text>
                    <Text style={styles.expandHint}>
                      {expanded ? 'Hide hashes' : 'Show full hash'}
                    </Text>
                  </View>

                  {expanded ? (
                    <View style={styles.fullHashes}>
                      <Text style={styles.hashLabel}>Block Hash</Text>
                      <Text selectable style={styles.hashVal}>
                        {item.block_hash}
                      </Text>
                      <Text style={styles.hashLabel}>Payload Hash</Text>
                      <Text selectable style={styles.hashVal}>
                        {item.payload_hash}
                      </Text>
                      <Text style={styles.hashLabel}>Previous Hash</Text>
                      <Text selectable style={styles.hashValDim}>
                        {item.prev_hash}
                      </Text>
                    </View>
                  ) : null}
                </TouchableOpacity>
              </SectionCard>
            );
          }}
        />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  topControls: {
    padding: spacing.md,
    backgroundColor: colors.surface,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
    gap: spacing.sm,
  },
  verifyBanner: {
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
  },
  verifyOk: {
    backgroundColor: colors.successSurface,
    borderColor: colors.success,
  },
  verifyTampered: {
    backgroundColor: colors.dangerSurface,
    borderColor: colors.danger,
  },
  verifyTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.xs,
  },
  verifyCount: {
    fontSize: font.small,
    fontWeight: '600',
    color: colors.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  verifyMsg: {
    fontSize: font.body - 1,
    fontWeight: '500',
    color: colors.text,
  },
  tamperWarn: {
    fontSize: font.small,
    fontWeight: '600',
    color: colors.dangerText,
    marginTop: 4,
  },
  tipHash: {
    fontSize: font.caption,
    fontFamily: 'monospace',
    color: colors.textSecondary,
    marginTop: 6,
  },
  errorWrap: { paddingHorizontal: spacing.md, paddingTop: spacing.md },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.sm },
  loadingText: { color: colors.textSecondary, fontSize: font.body },
  listContent: { padding: spacing.md, paddingBottom: spacing.xl * 2 },
  blockCard: { padding: 0 },
  blockBtn: { padding: spacing.md },
  blockTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: spacing.sm,
  },
  blockNum: {
    fontSize: font.body,
    fontWeight: '700',
    color: colors.text,
    fontVariant: ['tabular-nums'],
  },
  encounterId: {
    fontSize: font.small,
    fontFamily: 'monospace',
    fontWeight: '600',
    color: colors.text,
  },
  blockTs: {
    fontSize: font.caption,
    fontFamily: 'monospace',
    color: colors.textSecondary,
    marginTop: 4,
    fontVariant: ['tabular-nums'],
  },
  hashPreviewRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: spacing.sm,
  },
  hashPreview: {
    fontSize: font.small,
    fontFamily: 'monospace',
    color: colors.textSecondary,
  },
  expandHint: {
    fontSize: font.caption,
    fontWeight: '600',
    color: colors.primary,
  },
  fullHashes: {
    marginTop: spacing.sm,
    paddingTop: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  hashLabel: {
    fontSize: font.caption,
    fontWeight: '600',
    color: colors.textSecondary,
    marginTop: 6,
  },
  hashVal: {
    fontSize: font.caption,
    fontFamily: 'monospace',
    color: colors.text,
    marginTop: 2,
  },
  hashValDim: {
    fontSize: font.caption,
    fontFamily: 'monospace',
    color: colors.textMuted,
    marginTop: 2,
  },
});
