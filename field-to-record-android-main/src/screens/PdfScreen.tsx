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
import type { RootStackParamList } from '../types';
import { verifyLocalChain } from '../api';
import { PdfExport, type PdfExportOutput } from '../native/PdfExport';
import { loadSavedPdfRef, rootEncounterId, savePdfRef } from '../storage';
import { buildFhirR4Bundle } from '../utils/fhirExport';
import { buildPdfJsonFromNote } from '../utils/pdfPayload';
import { buildHandoverQrPayload } from '../utils/qrCode';
import { sha256Hex } from '../utils/sha256';
import Button from '../components/Button';
import Card from '../components/Card';
import QrCodeMatrix from '../components/QrCodeMatrix';
import StatusBadge from '../components/StatusBadge';
import { colors, font, radius, spacing } from '../theme';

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
  const [qrCompressed, setQrCompressed] = useState(false);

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
    // Use native zlib Deflater (0 KB APK bloat) when compression fits inside QR capacity.
    PdfExport.compressQrPayload(rawQrPayload)
      .then(compressed => {
        if (active && compressed && compressed.length < rawQrPayload.length && compressed.length <= 270) {
          setQrPayload(compressed);
          setQrCompressed(true);
        } else if (active) {
          setQrPayload(rawQrPayload);
          setQrCompressed(false);
        }
      })
      .catch(() => {
        if (active) {
          setQrPayload(rawQrPayload);
          setQrCompressed(false);
        }
      });
    return () => {
      active = false;
    };
  }, [note.auditHash, rawQrPayload]);

  const hasSeal = Boolean(note.auditHash?.trim()) && note.auditHash !== 'UNSEALED-OFFLINE';
  const isLocalSeal = hasSeal && note.sealScope === 'local';
  const isAndroid = Platform.OS === 'android';
  const watermark =
    verificationValid === false
      ? 'TAMPER DETECTED'
      : !hasSeal
      ? 'DRAFT - UNSEALED'
      : verificationValid === null
      ? 'UNVERIFIED'
      : isLocalSeal
      ? 'LOCAL SEAL'
      : null;

  const payloadString = useMemo(
    () =>
      JSON.stringify(
        buildPdfJsonFromNote(
          note,
          includeTranscript ? transcript : undefined,
          verificationValid,
        ),
      ),
    [includeTranscript, note, transcript, verificationValid],
  );
  const cacheKey = `${pageSize}|${watermark ?? ''}|${payloadString}`;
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

  let badgeLabel = 'DRAFT';
  let badgeTone: 'success' | 'warning' | 'danger' = 'warning';
  if (verificationValid === false) {
    badgeLabel = 'TAMPER DETECTED';
    badgeTone = 'danger';
  } else if (!hasSeal) {
    badgeLabel = 'DRAFT';
    badgeTone = 'warning';
  } else if (verificationValid === null) {
    badgeLabel = 'UNVERIFIED';
    badgeTone = 'warning';
  } else if ((note.alerts?.length ?? 0) > 0) {
    badgeLabel = isLocalSeal ? 'LOCAL · ALERT' : 'ALERT';
    badgeTone = 'danger';
  } else if (isLocalSeal) {
    badgeLabel = 'LOCAL SEAL';
    badgeTone = 'success';
  } else {
    badgeLabel = 'SEALED';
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
      const destLabel = isLegacyAndroid
        ? 'the app Downloads folder (Android 9 or lower)'
        : 'Downloads';
      Alert.alert(
        'PDF Saved',
        `Saved ${out.fileName} (${out.pageCount} page${out.pageCount === 1 ? '' : 's'}) to ${destLabel}.`,
      );
    });

  const exportJsonShare = () =>
    runAction('share', async () => {
      await PdfExport.shareTextContent(
        JSON.stringify(note, null, 2),
        `${prefix}.json`,
        'application/json',
      );
    });

  const exportFhirShare = () =>
    runAction('share', async () => {
      await PdfExport.shareTextContent(
        JSON.stringify(buildFhirR4Bundle(note), null, 2),
        `${prefix}.fhir.json`,
        'application/fhir+json',
      );
    });

  const exportTextShare = () =>
    runAction('share', async () => {
      const lines = [
        `HANDOVER: ${note.title || 'Clinical Handover Record'}`,
        `Encounter: ${note.encounterId || 'Not assigned'}`,
        `Unit: ${note.unit || ''} | Clinician: ${note.clinician || ''}`,
        `Status: ${badgeLabel}`,
        '',
        'EVENTS:',
        ...note.entry.map(e =>
          e.resource === 'MedicationAdministration'
            ? `- MED: ${e.drug} ${e.dosage.value ?? ''} ${e.dosage.unit} ${e.dosage.route} (${e.status || 'UNKNOWN'}) @ ${e.effectiveTime}`
            : `- PROC: ${e.name} (${e.status || 'NEEDS_REVIEW'}) @ ${e.performedTime}`,
        ),
      ];
      if (includeTranscript && (transcript || note.transcript)) {
        lines.push('', 'TRANSCRIPT:', transcript || note.transcript || '');
      }
      await PdfExport.shareTextContent(lines.join('\n'), `${prefix}.txt`, 'text/plain');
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
        <Text style={styles.kicker}>DOCUMENT EXPORT</Text>
        <Text style={styles.title}>Clinical handover</Text>
        {!isAndroid ? (
          <Card style={styles.errorCard}>
            <StatusBadge label="ANDROID ONLY" tone="warning" />
            <Text style={styles.errorText}>
              Native PDF generation and printing are currently available on Android only.
            </Text>
          </Card>
        ) : null}
        <Card style={styles.previewCard}>
          <View style={styles.previewHeader}>
            <View>
              <Text style={styles.previewEyebrow}>CORTEX NOVA</Text>
              <Text style={styles.previewTitle}>PATIENT HANDOVER</Text>
            </View>
            <StatusBadge label={badgeLabel} tone={badgeTone} />
          </View>
          <View style={styles.rule} />
          <Text style={styles.documentTitle}>{note.title || 'Clinical Handover Record'}</Text>
          <Text style={styles.metaLine}>Encounter  ·  {note.encounterId || 'Not assigned'}</Text>
          {note.unit ? <Text style={styles.metaLine}>Unit  ·  {note.unit}</Text> : null}
          {note.clinician ? <Text style={styles.metaLine}>Clinician  ·  {note.clinician}</Text> : null}
          <View style={styles.previewMetrics}>
            <View style={styles.metric}>
              <Text style={styles.metricValue}>{note.entry.length}</Text>
              <Text style={styles.metricLabel}>EVENTS</Text>
            </View>
            <View style={styles.metric}>
              <Text style={styles.metricValue}>{note.vitals?.length ?? 0}</Text>
              <Text style={styles.metricLabel}>VITALS</Text>
            </View>
            <View style={styles.metric}>
              <Text style={styles.metricValue}>{note.observations?.length ?? 0}</Text>
              <Text style={styles.metricLabel}>OBS</Text>
            </View>
            <View style={styles.metric}>
              <Text style={styles.metricValue}>{note.alerts?.length ?? 0}</Text>
              <Text style={styles.metricLabel}>ALERTS</Text>
            </View>
          </View>
          <View style={styles.optionRow}>
            <TouchableOpacity
              style={[styles.optionChip, pageSize === 'LETTER' && styles.optionChipActive]}
              onPress={() => setPageSize('LETTER')}
              accessibilityRole="button"
              accessibilityLabel="Use Letter page size">
              <Text style={[styles.optionChipText, pageSize === 'LETTER' && styles.optionChipTextActive]}>
                LETTER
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
              accessibilityLabel="Toggle include transcript in export">
              <Text style={[styles.optionChipText, includeTranscript && styles.optionChipTextActive]}>
                {includeTranscript ? 'TRANSCRIPT: ON' : 'TRANSCRIPT: OFF'}
              </Text>
            </TouchableOpacity>
          </View>
          <View style={styles.optionRow}>
            <TouchableOpacity
              style={styles.optionChip}
              disabled={busy || !isAndroid}
              onPress={exportJsonShare}
              accessibilityRole="button"
              accessibilityLabel="Export handover as JSON">
              <Text style={styles.optionChipText}>EXPORT JSON</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.optionChip}
              disabled={busy || !isAndroid}
              onPress={exportFhirShare}
              accessibilityRole="button"
              accessibilityLabel="Export handover as FHIR R4 Bundle">
              <Text style={styles.optionChipText}>EXPORT FHIR</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={styles.optionChip}
              disabled={busy || !isAndroid}
              onPress={exportTextShare}
              accessibilityRole="button"
              accessibilityLabel="Export handover as plain text">
              <Text style={styles.optionChipText}>EXPORT TXT</Text>
            </TouchableOpacity>
          </View>
          <Button
            title={busyAction === 'preview' ? 'PREPARING PREVIEW…' : 'OPEN PDF PREVIEW'}
            variant="secondary"
            onPress={openViewer}
            loading={busyAction === 'preview'}
            disabled={busy || !isAndroid}
            accessibilityLabel="Open PDF in the device viewer"
          />
          <Text style={styles.previewNote}>
            Opens the generated document in your device’s PDF viewer.
          </Text>
        </Card>

        {showQr ? (
          <Card style={styles.qrCard}>
            <View style={styles.previewHeader}>
              <View>
                <Text style={styles.previewEyebrow}>ZERO-NETWORK TRANSFER</Text>
                <Text style={styles.previewTitle}>OFFLINE QR HANDOVER</Text>
              </View>
              <TouchableOpacity
                style={styles.optionChip}
                onPress={() => setShowQr(false)}
                accessibilityRole="button">
                <Text style={styles.optionChipText}>HIDE</Text>
              </TouchableOpacity>
            </View>
            <View style={styles.qrWrap}>
              <QrCodeMatrix value={qrPayload} size={188} />
            </View>
            <Text style={styles.previewNote}>
              {qrCompressed
                ? `zlib-compressed (${qrPayload.length} chars) · `
                : `Compact JSON (${qrPayload.length} chars) · `}
              Scan offline to transfer encounter ID, allergies, meds, vitals & SHA-256 seal.
            </Text>
          </Card>
        ) : (
          <Button title="SHOW OFFLINE QR HANDOVER" variant="outline" onPress={() => setShowQr(true)} />
        )}

        {lastOutput ? (
          <Card>
            <StatusBadge label="PDF READY" tone="success" />
            <Text style={styles.metaLine}>File  ·  {lastOutput.fileName}</Text>
            <Text style={styles.metaLine}>Pages  ·  {lastOutput.pageCount}</Text>
            <Text style={styles.metaLine}>
              Size  ·  {(lastOutput.sizeBytes / 1024).toFixed(1)} KB
            </Text>
            <Text style={styles.uriText}>{lastOutput.filePath || lastOutput.uri}</Text>
          </Card>
        ) : null}

        {error ? (
          <Card style={styles.errorCard}>
            <StatusBadge label="EXPORT FAILED" tone="danger" />
            <Text style={styles.errorText}>{error}</Text>
          </Card>
        ) : null}
      </ScrollView>

      <View style={[styles.footer, { paddingBottom: spacing.md + insets.bottom }]}>
        <Text style={styles.footerTitle}>SAVE OR SHARE</Text>
        <View style={styles.actions}>
          <View style={styles.actionButton}>
            <Button
              title={busyAction === 'save' ? 'SAVING…' : 'SAVE'}
              compact
              loading={busyAction === 'save'}
              disabled={busy || !isAndroid}
              onPress={saveToDownloads}
              accessibilityLabel="Save PDF to Downloads"
            />
          </View>
          <View style={styles.actionButton}>
            <Button
              title={busyAction === 'share' ? 'SHARING…' : 'SHARE'}
              compact
              variant="secondary"
              loading={busyAction === 'share'}
              disabled={busy || !isAndroid}
              onPress={shareDocument}
            />
          </View>
          <View style={styles.actionButton}>
            <Button
              title={busyAction === 'print' ? 'PRINTING…' : 'PRINT'}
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
  kicker: { fontSize: font.small, color: colors.primary, fontWeight: '900', letterSpacing: 0.8 },
  title: { fontSize: font.heading, lineHeight: 34, fontWeight: '900', color: colors.text, marginVertical: spacing.sm },
  previewCard: { borderWidth: 2, borderColor: colors.border, padding: spacing.lg },
  previewHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: spacing.sm },
  previewEyebrow: { fontSize: 12, color: colors.textMuted, fontWeight: '900', letterSpacing: 0.8 },
  previewTitle: { fontSize: font.title, lineHeight: 28, color: colors.text, fontWeight: '900', marginTop: spacing.xs },
  rule: { height: 2, backgroundColor: colors.border, marginVertical: spacing.md },
  documentTitle: { fontSize: font.body, color: colors.text, fontWeight: '800', lineHeight: 23, marginBottom: spacing.xs },
  metaLine: { fontSize: font.small, color: colors.textMuted, marginTop: spacing.xs },
  previewMetrics: { flexDirection: 'row', gap: spacing.sm, marginVertical: spacing.md },
  metric: { flex: 1, padding: spacing.sm, borderRadius: radius.sm, backgroundColor: colors.surfaceRaised, borderWidth: 1, borderColor: colors.border },
  metricValue: { color: colors.text, fontSize: font.title, fontWeight: '900', fontVariant: ['tabular-nums'] },
  metricLabel: { color: colors.textMuted, fontSize: 10, fontWeight: '800', marginTop: spacing.xs, letterSpacing: 0.3 },
  previewNote: { color: colors.textMuted, fontSize: font.small, marginTop: spacing.sm, textAlign: 'center' },
  qrCard: { borderWidth: 1.5, borderColor: colors.primary },
  qrWrap: { marginTop: spacing.md, marginBottom: spacing.xs, alignItems: 'center' },
  optionRow: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, marginBottom: spacing.sm },
  optionChip: { paddingHorizontal: spacing.sm, paddingVertical: 6, borderRadius: radius.sm, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surfaceRaised },
  optionChipActive: { borderColor: colors.primary, backgroundColor: colors.primary },
  optionChipText: { color: colors.textMuted, fontSize: 11, fontWeight: '800' },
  optionChipTextActive: { color: '#FFFFFF' },
  uriText: { fontSize: 12, fontFamily: 'monospace', color: colors.textMuted, marginTop: spacing.sm },
  errorCard: { borderColor: colors.danger },
  errorText: { fontSize: font.body, color: colors.danger, marginTop: spacing.sm, lineHeight: 23 },
  footer: { padding: spacing.md, backgroundColor: colors.surface, borderTopWidth: 1.5, borderTopColor: colors.border, gap: spacing.sm },
  footerTitle: { color: colors.textMuted, fontSize: font.small, fontWeight: '900', letterSpacing: 0.6 },
  actions: { flexDirection: 'row', gap: spacing.sm },
  actionButton: { flex: 1 },
});
