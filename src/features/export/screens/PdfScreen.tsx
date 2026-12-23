import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { RootStackParamList } from '../../../core/types/types';
import { verifyLocalChain } from '../../clinical-note/services/api';
import { PdfExport, type PdfExportOutput } from '../../../core/native/PdfExport';
import { loadSavedPdfRef, rootEncounterId, savePdfRef } from '../../../core/storage/storage';
import { buildPdfJsonFromNote } from '../utils/pdfPayload';
import { buildHandoverQrPayload } from '../utils/qrCode';
import { sha256Hex } from '../../../core/crypto/sha256';
import Button from '../../../shared/components/Button';
import Card from '../../../shared/components/Card';
import QrCodeMatrix from '../components/QrCodeMatrix';
import StatusBadge from '../../../shared/components/StatusBadge';
import { colors, font, radius, spacing } from '../../../core/theme/theme';

type Props = NativeStackScreenProps<RootStackParamList, 'Pdf'>;
type BusyAction = 'preview' | 'save' | 'share' | 'print' | null;

export default function PdfScreen({ route }: Props) {
  const { note, transcript, verificationValid: initialVerificationValid } = route.params;
  const insets = useSafeAreaInsets();
  const [busyAction, setBusyAction] = useState<BusyAction>(null);
  const [pageSize, setPageSize] = useState<'LETTER' | 'A4'>('LETTER');
  const [includeTranscript, setIncludeTranscript] = useState(true);
  const [lastOutput, setLastOutput] = useState<PdfExportOutput | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showQr, setShowQr] = useState(true);
  const [verificationValid, setVerificationValid] = useState<boolean | null | undefined>(
    initialVerificationValid,
  );
  const cacheRef = useRef<{ key: string; output: PdfExportOutput } | null>(null);
  const rawQrPayload = useMemo(() => buildHandoverQrPayload(note), [note]);
  const [qrPayload, setQrPayload] = useState(rawQrPayload);

  useEffect(() => {
    let active = true;
    const hasHash = Boolean(note.auditHash?.trim()) && note.auditHash !== 'UNSEALED-OFFLINE';
    if (hasHash) {
      verifyLocalChain()
        .then(res => {
          if (active && res.block_count > 0) {
            setVerificationValid(res.valid);
          }
        })
        .catch(() => {});
    }
    // Silent compression under the hood so QR stays scannable offline.
    PdfExport.compressQrPayload(rawQrPayload)
      .then(compressed => {
        if (active && compressed && compressed.length < rawQrPayload.length && compressed.length <= 270) {
          setQrPayload(compressed);
        } else if (active) {
          setQrPayload(rawQrPayload);
        }
      })
      .catch(() => {
        if (active) {
          setQrPayload(rawQrPayload);
        }
      });
    return () => {
      active = false;
    };
  }, [note.auditHash, rawQrPayload]);

  const hasSeal = Boolean(note.auditHash?.trim()) && note.auditHash !== 'UNSEALED-OFFLINE';
  const isAndroid = Platform.OS === 'android';
  const watermark =
    verificationValid === false
      ? 'TAMPER DETECTED'
      : !hasSeal
      ? 'DRAFT - UNSEALED'
      : verificationValid === null
      ? 'UNVERIFIED'
      : null;

  const payloadString = useMemo(
    () =>
      JSON.stringify(
        buildPdfJsonFromNote(
          note,
          transcript,
          verificationValid,
          { includeTranscript },
        ),
      ),
    [includeTranscript, note, transcript, verificationValid],
  );
  const cacheKey = `srv14-v2|${pageSize}|${watermark ?? ''}|${payloadString}`;
  const prefix = useMemo(
    () =>
      rootEncounterId(note.encounterId || '') ||
      `Handover_${sha256Hex(note.auditHash || note.transcript || payloadString).slice(0, 12).toUpperCase()}`,
    [note.auditHash, note.encounterId, note.transcript, payloadString],
  );

  useEffect(() => {
    let active = true;
    loadSavedPdfRef(prefix)
      .then(saved => {
        if (active && saved && saved.cacheKey === cacheKey) {
          const restored: PdfExportOutput = {
            uri: saved.uri,
            filePath: saved.filePath,
            fileName: saved.fileName,
            pageCount: saved.pageCount,
            sizeBytes: saved.sizeBytes,
            durationMs: saved.durationMs,
          };
          cacheRef.current = { key: cacheKey, output: restored };
          setLastOutput(restored);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [cacheKey, prefix]);

  const persistPdfOutput = async (out: PdfExportOutput) => {
    cacheRef.current = { key: cacheKey, output: out };
    setLastOutput(out);
    await savePdfRef({
      recordId: prefix,
      cacheKey,
      fileName: out.fileName,
      filePath: out.filePath,
      uri: out.uri,
      pageCount: out.pageCount,
      sizeBytes: out.sizeBytes,
      durationMs: out.durationMs,
    }).catch(() => {});
  };

  let badgeLabel = 'Draft';
  let badgeTone: 'success' | 'warning' | 'danger' = 'warning';
  if (verificationValid === false) {
    badgeLabel = 'Integrity Issue';
    badgeTone = 'danger';
  } else if (!hasSeal) {
    badgeLabel = 'Draft';
    badgeTone = 'warning';
  } else if ((note.alerts?.length ?? 0) > 0) {
    badgeLabel = 'Alert';
    badgeTone = 'danger';
  } else {
    badgeLabel = 'Saved';
    badgeTone = 'success';
  }

  const getOrCreateCachePdf = async (): Promise<PdfExportOutput> => {
    if (cacheRef.current && cacheRef.current.key === cacheKey) {
      return cacheRef.current.output;
    }
    const saved = await loadSavedPdfRef(prefix);
    if (saved && saved.cacheKey === cacheKey) {
      const restored: PdfExportOutput = {
        uri: saved.uri,
        filePath: saved.filePath,
        fileName: saved.fileName,
        pageCount: saved.pageCount,
        sizeBytes: saved.sizeBytes,
        durationMs: saved.durationMs,
      };
      cacheRef.current = { key: cacheKey, output: restored };
      setLastOutput(restored);
      return restored;
    }
    const out = await PdfExport.exportToCache(payloadString, prefix, { pageSize, watermark });
    await persistPdfOutput(out);
    return out;
  };

  const runAction = async (action: Exclude<BusyAction, null>, work: () => Promise<void>) => {
    setBusyAction(action);
    setError(null);
    try {
      await work();
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyAction(null);
    }
  };

  const saveToDownloads = () =>
    runAction('save', async () => {
      const out = await PdfExport.exportToDownloads(payloadString, prefix, { pageSize, watermark });
      await persistPdfOutput(out);
      const isLegacyAndroid =
        Platform.OS === 'android' && typeof Platform.Version === 'number' && Platform.Version < 29;
      const destLabel = isLegacyAndroid ? 'the app Downloads folder' : 'Downloads';
      Alert.alert(
        'PDF Saved',
        `Saved ${out.fileName} (${out.pageCount} page${out.pageCount === 1 ? '' : 's'}) to ${destLabel}.`,
      );
    });

  const openViewer = () =>
    runAction('preview', async () => {
      const out = await getOrCreateCachePdf();
      await PdfExport.openPdf(out.uri || out.filePath);
    });

  const shareDocument = () =>
    runAction('share', async () => {
      const out = await getOrCreateCachePdf();
      await PdfExport.sharePdf(out.uri || out.filePath, `Handover ${prefix}`);
    });

  const printPreview = () =>
    runAction('print', async () => {
      const out = await getOrCreateCachePdf();
      await PdfExport.printPdf(out.uri || out.filePath, prefix);
    });

  const busy = busyAction !== null;

  return (
    <View style={styles.container}>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.title}>Patient Handover PDF</Text>

        {verificationValid === false ? (
          <Card style={styles.errorCard}>
            <StatusBadge label="Warning" tone="danger" />
            <Text style={styles.errorText}>Record integrity issue — contact admin</Text>
          </Card>
        ) : null}

        {!isAndroid ? (
          <Card style={styles.errorCard}>
            <StatusBadge label="Android Only" tone="warning" />
            <Text style={styles.errorText}>
              PDF export and printing are available on Android.
            </Text>
          </Card>
        ) : null}

        <Card style={styles.previewCard}>
          <View style={styles.previewHeader}>
            <Text style={styles.previewTitle} numberOfLines={2}>
              {note.title || 'Clinical Handover'}
            </Text>
            <StatusBadge label={badgeLabel} tone={badgeTone} />
          </View>
          <View style={styles.rule} />
          {note.chiefComplaint ? (
            <Text style={styles.metaLine}>Complaint: {note.chiefComplaint}</Text>
          ) : null}
          {note.unit ? <Text style={styles.metaLine}>Unit: {note.unit}</Text> : null}
          {note.clinician ? <Text style={styles.metaLine}>Paramedic: {note.clinician}</Text> : null}
          <View style={styles.previewMetrics}>
            <View style={styles.metric}>
              <Text style={styles.metricValue}>{note.entry.length}</Text>
              <Text style={styles.metricLabel}>Events</Text>
            </View>
            <View style={styles.metric}>
              <Text style={styles.metricValue}>{note.vitals?.length ?? 0}</Text>
              <Text style={styles.metricLabel}>Vitals</Text>
            </View>
            <View style={styles.metric}>
              <Text style={styles.metricValue}>{note.observations?.length ?? 0}</Text>
              <Text style={styles.metricLabel}>Obs</Text>
            </View>
            <View style={styles.metric}>
              <Text style={styles.metricValue}>{note.alerts?.length ?? 0}</Text>
              <Text style={styles.metricLabel}>Alerts</Text>
            </View>
          </View>
          <View style={styles.optionRow}>
            <TouchableOpacity
              style={[styles.optionChip, pageSize === 'LETTER' && styles.optionChipActive]}
              onPress={() => setPageSize('LETTER')}
              accessibilityRole="button"
              accessibilityLabel="Use Letter page size">
              <Text style={[styles.optionChipText, pageSize === 'LETTER' && styles.optionChipTextActive]}>
                Letter
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.optionChip, pageSize === 'A4' && styles.optionChipActive]}
              onPress={() => setPageSize('A4')}
              accessibilityRole="button"
              accessibilityLabel="Use A4 page size">
              <Text style={[styles.optionChipText, pageSize === 'A4' && styles.optionChipTextActive]}>
                A4
              </Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.optionChip, includeTranscript && styles.optionChipActive]}
              onPress={() => setIncludeTranscript(v => !v)}
              accessibilityRole="button"
              accessibilityLabel="Toggle include original speech in PDF">
              <Text style={[styles.optionChipText, includeTranscript && styles.optionChipTextActive]}>
                {includeTranscript ? 'Speech: On' : 'Speech: Off'}
              </Text>
            </TouchableOpacity>
          </View>
          <Button
            title={busyAction === 'preview' ? 'Opening…' : 'Open Preview'}
            variant="secondary"
            onPress={openViewer}
            loading={busyAction === 'preview'}
            disabled={busy || !isAndroid}
            accessibilityLabel="Open PDF preview"
          />
        </Card>

        {showQr ? (
          <Card style={styles.qrCard}>
            <View style={styles.previewHeader}>
              <Text style={styles.previewTitle}>QR Handover</Text>
              <TouchableOpacity
                style={styles.optionChip}
                onPress={() => setShowQr(false)}
                accessibilityRole="button">
                <Text style={styles.optionChipText}>Hide</Text>
              </TouchableOpacity>
            </View>
            <View style={styles.qrWrap}>
              <QrCodeMatrix value={qrPayload} size={188} />
            </View>
            <Text style={styles.previewNote}>
              Scan with the receiving hospital device to transfer allergies, meds, and vitals offline.
            </Text>
          </Card>
        ) : (
          <Button title="Show QR Handover" variant="outline" onPress={() => setShowQr(true)} />
        )}

        {lastOutput ? (
          <Card>
            <StatusBadge label="PDF Ready" tone="success" />
            <Text style={styles.metaLine}>
              {lastOutput.pageCount} page{lastOutput.pageCount === 1 ? '' : 's'} ready
            </Text>
          </Card>
        ) : null}

        {error ? (
          <Card style={styles.errorCard}>
            <StatusBadge label="Export Failed" tone="danger" />
            <Text style={styles.errorText}>{error}</Text>
          </Card>
        ) : null}
      </ScrollView>

      <View style={[styles.footer, { paddingBottom: spacing.md + insets.bottom }]}>
        <View style={styles.actions}>
          <View style={styles.actionButton}>
            <Button
              title={busyAction === 'save' ? 'Saving…' : 'Save'}
              compact
              loading={busyAction === 'save'}
              disabled={busy || !isAndroid}
              onPress={saveToDownloads}
              accessibilityLabel="Save PDF to Downloads"
            />
          </View>
          <View style={styles.actionButton}>
            <Button
              title={busyAction === 'share' ? 'Sharing…' : 'Share'}
              compact
              variant="secondary"
              loading={busyAction === 'share'}
              disabled={busy || !isAndroid}
              onPress={shareDocument}
            />
          </View>
          <View style={styles.actionButton}>
            <Button
              title={busyAction === 'print' ? 'Printing…' : 'Print'}
              compact
              variant="outline"
              loading={busyAction === 'print'}
              disabled={busy || !isAndroid}
              onPress={printPreview}
            />
          </View>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.md, paddingBottom: spacing.xl },
  title: { fontSize: font.heading, lineHeight: 34, fontWeight: '900', color: colors.text, marginBottom: spacing.sm },
  previewCard: { borderWidth: 2, borderColor: colors.border, padding: spacing.lg },
  previewHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing.sm },
  previewTitle: { flex: 1, fontSize: font.title, lineHeight: 28, color: colors.text, fontWeight: '900' },
  rule: { height: 1.5, backgroundColor: colors.border, marginVertical: spacing.md },
  metaLine: { fontSize: font.small, color: colors.textMuted, marginTop: spacing.xs },
  previewMetrics: { flexDirection: 'row', gap: spacing.sm, marginVertical: spacing.md },
  metric: { flex: 1, padding: spacing.sm, borderRadius: radius.sm, backgroundColor: colors.surfaceRaised, borderWidth: 1, borderColor: colors.border },
  metricValue: { color: colors.text, fontSize: font.title, fontWeight: '900', fontVariant: ['tabular-nums'] },
  metricLabel: { color: colors.textMuted, fontSize: 11, fontWeight: '800', marginTop: spacing.xs },
  previewNote: { color: colors.textMuted, fontSize: font.small, marginTop: spacing.sm, textAlign: 'center' },
  qrCard: { borderWidth: 1.5, borderColor: colors.primary },
  qrWrap: { marginTop: spacing.md, marginBottom: spacing.xs, alignItems: 'center' },
  optionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, marginBottom: spacing.md },
  optionChip: { paddingHorizontal: spacing.md, paddingVertical: 8, borderRadius: radius.sm, borderWidth: 1.5, borderColor: colors.border, backgroundColor: colors.surfaceRaised },
  optionChipActive: { borderColor: colors.primary, backgroundColor: colors.primary },
  optionChipText: { color: colors.textMuted, fontSize: font.small, fontWeight: '800' },
  optionChipTextActive: { color: '#FFFFFF' },
  errorCard: { borderColor: colors.danger },
  errorText: { fontSize: font.body, color: colors.danger, marginTop: spacing.sm, lineHeight: 23 },
  footer: { padding: spacing.md, backgroundColor: colors.surface, borderTopWidth: 1.5, borderTopColor: colors.border },
  actions: { flexDirection: 'row', gap: spacing.sm },
  actionButton: { flex: 1 },
});
