import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { fetchLedger, verifyLedgerChain } from '../api';
import ErrorBanner from '../components/ErrorBanner';
import StatusBadge from '../components/StatusBadge';
import TacticalButton from '../components/TacticalButton';
import TacticalCard from '../components/TacticalCard';
import { colors, font, radius, spacing } from '../theme';
import type { AuditBlock, LedgerVerificationResult } from '../types';

interface Props {
  serverUrl: string;
  refreshSignal: number;
}

export default function LedgerScreen({ serverUrl, refreshSignal }: Props) {
  const [blocks, setBlocks] = useState<AuditBlock[]>([]);
  const [verification, setVerification] = useState<LedgerVerificationResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [verifying, setVerifying] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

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
        setErrorMsg(err?.message ?? 'Could not fetch cryptographic audit ledger.');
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
      setErrorMsg(err?.message ?? 'Chain integrity verification failed.');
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
        <TacticalButton
          title="Verify Chain Integrity (Genesis -> Tip)"
          variant="yellow"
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
                label={verification.is_valid ? 'VERIFIED • UNBROKEN' : 'TAMPER DETECTED'}
                tone={verification.is_valid ? 'success' : 'danger'}
              />
              <Text style={styles.verifyCount}>
                {verification.total_blocks} BLOCKS
              </Text>
            </View>
            <Text style={styles.verifyMsg}>{verification.message}</Text>
            {verification.broken_block_index != null ? (
              <Text style={styles.tamperWarn}>
                BROKEN BLOCK INDEX: #{verification.broken_block_index}
              </Text>
            ) : null}
            <Text numberOfLines={1} style={styles.tipHash}>
              TIP HASH: {verification.latest_block_hash}
            </Text>
          </View>
        ) : null}
      </View>

      {errorMsg ? (
        <View style={{ paddingHorizontal: spacing.md, paddingTop: spacing.sm }}>
          <ErrorBanner message={errorMsg} onRetry={() => loadLedgerData(true)} />
        </View>
      ) : null}

      {loading && blocks.length === 0 ? (
        <View style={styles.center}>
          <ActivityIndicator color={colors.yellow} size="large" />
          <Text style={styles.loadingText}>Reading SHA-256 SQLite chain...</Text>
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
              tintColor={colors.yellow}
            />
          }
          renderItem={({ item }) => (
            <TacticalCard accentColor={item.index === 0 ? colors.purple : colors.cyan}>
              <View style={styles.blockTop}>
                <StatusBadge
                  label={`BLOCK #${item.index}`}
                  tone={item.index === 0 ? 'purple' : 'info'}
                />
                <StatusBadge label={item.encounter_id} tone="warning" />
              </View>
              <Text style={styles.blockTs}>{item.timestamp}</Text>
              <Text style={styles.hashLabel}>BLOCK SHA-256</Text>
              <Text selectable style={styles.hashVal}>{item.block_hash}</Text>
              <Text style={styles.hashLabel}>PAYLOAD SHA-256</Text>
              <Text selectable style={styles.hashVal}>{item.payload_hash}</Text>
              <Text style={styles.hashLabel}>PREVIOUS BLOCK SHA-256</Text>
              <Text selectable style={styles.hashValDim}>{item.prev_hash}</Text>
            </TacticalCard>
          )}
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
    borderBottomWidth: 2,
    borderBottomColor: colors.border,
    gap: spacing.sm,
  },
  verifyBanner: {
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 2,
  },
  verifyOk: {
    backgroundColor: colors.greenDim,
    borderColor: colors.green,
  },
  verifyTampered: {
    backgroundColor: colors.redDim,
    borderColor: colors.red,
  },
  verifyTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: spacing.xs,
  },
  verifyCount: {
    fontSize: font.small,
    fontWeight: '900',
    fontFamily: 'monospace',
    color: colors.text,
  },
  verifyMsg: {
    fontSize: font.small,
    fontWeight: '700',
    color: colors.text,
  },
  tamperWarn: {
    fontSize: font.small,
    fontWeight: '900',
    color: colors.red,
    marginTop: 4,
  },
  tipHash: {
    fontSize: font.micro,
    fontFamily: 'monospace',
    color: colors.textMuted,
    marginTop: 6,
  },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', gap: spacing.sm },
  loadingText: { color: colors.textMuted, fontSize: font.small, fontFamily: 'monospace' },
  listContent: { padding: spacing.md, paddingBottom: spacing.xl * 2 },
  blockTop: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, marginBottom: spacing.xs },
  blockTs: {
    fontSize: font.micro,
    fontFamily: 'monospace',
    color: colors.textMuted,
    marginBottom: spacing.sm,
  },
  hashLabel: {
    fontSize: 9,
    fontWeight: '900',
    color: colors.textMuted,
    letterSpacing: 0.7,
    marginTop: 4,
  },
  hashVal: {
    fontSize: 11,
    fontFamily: 'monospace',
    color: colors.cyan,
  },
  hashValDim: {
    fontSize: 11,
    fontFamily: 'monospace',
    color: colors.textDim,
  },
});
