import React, { useMemo, useRef, useState } from 'react';
import {
  ScrollView,
  View,
  Text,
  StyleSheet,
  ActivityIndicator,
  Alert,
} from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { RootStackParamList } from '../types';
import { PdfExport, type PdfExportOutput } from '../native/PdfExport';
import { buildPdfJsonFromNote } from '../utils/pdfPayload';
import Button from '../components/Button';
import Card from '../components/Card';
import StatusBadge from '../components/StatusBadge';
import { colors, spacing, font, radius } from '../theme';

type Props = NativeStackScreenProps<RootStackParamList, 'Pdf'>;

export default function PdfScreen({ route }: Props) {
  const { note, transcript } = route.params;
  const insets = useSafeAreaInsets();
  const [loading, setLoading] = useState(false);
  const [lastOutput, setLastOutput] = useState<PdfExportOutput | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cacheRef = useRef<{ payload: string; output: PdfExportOutput } | null>(null);

  const payloadString = useMemo(
    () => JSON.stringify(buildPdfJsonFromNote(note, transcript)),
    [note, transcript],
  );
  const prefix = note.encounterId || `MedicScribe_${Date.now()}`;
  const isSealed = Boolean(note.auditHash?.trim()) && note.auditHash !== 'UNSEALED-OFFLINE';

  const getOrCreateCachePdf = async (): Promise<PdfExportOutput> => {
    if (cacheRef.current && cacheRef.current.payload === payloadString) {
      return cacheRef.current.output;
    }
    const out = await PdfExport.exportToCache(payloadString, prefix);
    cacheRef.current = { payload: payloadString, output: out };
    setLastOutput(out);
    return out;
  };

  const saveToDownloads = async () => {
    setLoading(true);
    setError(null);
    try {
      const out = await PdfExport.exportToDownloads(payloadString, prefix);
      setLastOutput(out);
      Alert.alert(
        'PDF Saved',
        `Saved ${out.fileName} (${out.pageCount} page${out.pageCount === 1 ? '' : 's'}) to Downloads.`,
      );
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  const openViewer = async () => {
    setLoading(true);
    setError(null);
    try {
      const out = await getOrCreateCachePdf();
      await PdfExport.openPdf(out.uri || out.filePath);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  const shareDocument = async () => {
    setLoading(true);
    setError(null);
    try {
      const out = await getOrCreateCachePdf();
      await PdfExport.sharePdf(out.uri || out.filePath, `Handover ${prefix}`);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  const printPreview = async () => {
    setLoading(true);
    setError(null);
    try {
      const out = await getOrCreateCachePdf();
      await PdfExport.printPdf(out.filePath, prefix);
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  return (
    <View style={styles.container}>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={styles.kicker}>DOCUMENT EXPORT</Text>
        <Text style={styles.title}>Clinical handover</Text>
        <Card style={styles.previewCard}>
          <View style={styles.previewHeader}>
            <View>
              <Text style={styles.previewEyebrow}>FIELD TO RECORD</Text>
              <Text style={styles.previewTitle}>PATIENT HANDOVER</Text>
            </View>
            <StatusBadge label={isSealed ? 'SEALED' : 'DRAFT'} tone={isSealed ? 'success' : 'warning'} />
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
              <Text style={styles.metricValue}>{note.alerts?.length ?? 0}</Text>
              <Text style={styles.metricLabel}>ALERTS</Text>
            </View>
          </View>
          <Button
            title={loading ? 'PREPARING PREVIEW…' : 'OPEN PDF PREVIEW'}
            variant="secondary"
            onPress={openViewer}
            loading={loading}
            accessibilityLabel="Open PDF in the device viewer"
          />
          <Text style={styles.previewNote}>
            Opens the generated document in your device’s PDF viewer.
          </Text>
        </Card>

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
        {loading ? (
          <ActivityIndicator color={colors.primary} size="large" />
        ) : (
          <View style={styles.actions}>
            <View style={styles.actionButton}>
              <Button title="SAVE" compact onPress={saveToDownloads} accessibilityLabel="Save PDF to Downloads" />
            </View>
            <View style={styles.actionButton}>
              <Button title="SHARE" compact variant="secondary" onPress={shareDocument} />
            </View>
            <View style={styles.actionButton}>
              <Button title="PRINT" compact variant="outline" onPress={printPreview} />
            </View>
          </View>
        )}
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
  metricLabel: { color: colors.textMuted, fontSize: 11, fontWeight: '800', marginTop: spacing.xs, letterSpacing: 0.4 },
  previewNote: { color: colors.textMuted, fontSize: font.small, marginTop: spacing.sm, textAlign: 'center' },
  uriText: { fontSize: 12, fontFamily: 'monospace', color: colors.textMuted, marginTop: spacing.sm },
  errorCard: { borderColor: colors.danger },
  errorText: { fontSize: font.body, color: colors.danger, marginTop: spacing.sm, lineHeight: 23 },
  footer: { padding: spacing.md, backgroundColor: colors.surface, borderTopWidth: 1.5, borderTopColor: colors.border, gap: spacing.sm },
  footerTitle: { color: colors.textMuted, fontSize: font.small, fontWeight: '900', letterSpacing: 0.6 },
  actions: { flexDirection: 'row', gap: spacing.sm },
  actionButton: { flex: 1 },
});
