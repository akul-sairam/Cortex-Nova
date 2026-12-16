import React, { useMemo, useRef, useState } from 'react';
import { ScrollView, View, Text, StyleSheet, ActivityIndicator, Alert } from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { RootStackParamList } from '../types';
import { PdfExport, type PdfExportOutput } from '../native/PdfExport';
import { buildPdfJsonFromNote } from '../utils/pdfPayload';
import Button from '../components/Button';
import Card from '../components/Card';
import StatusBadge from '../components/StatusBadge';
import { colors, spacing, font } from '../theme';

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
        <Card>
          <StatusBadge label="On-Device Native Renderer Ready" tone="success" />
          <Text style={styles.title}>Clinical Handover PDF</Text>
          <Text style={styles.body}>
            Renders {note.encounterId || 'encounter'} locally via Android native PdfDocument (PdfExport) with cryptographic SHA-256 seal intact — works 100% offline.
          </Text>
        </Card>

        {lastOutput ? (
          <Card>
            <StatusBadge label="Generated" tone="success" />
            <Text style={styles.metaLine}>File: {lastOutput.fileName}</Text>
            <Text style={styles.metaLine}>Pages: {lastOutput.pageCount}</Text>
            <Text style={styles.metaLine}>
              Size: {(lastOutput.sizeBytes / 1024).toFixed(1)} KB ({lastOutput.durationMs.toFixed(0)} ms)
            </Text>
            <Text style={styles.uriText}>
              {lastOutput.filePath || lastOutput.uri}
            </Text>
          </Card>
        ) : null}

        {error ? (
          <Card style={{ borderColor: colors.danger }}>
            <StatusBadge label="Export Notice" tone="danger" />
            <Text style={styles.errorText}>{error}</Text>
          </Card>
        ) : null}
      </ScrollView>

      <View style={[styles.footer, { paddingBottom: spacing.lg + insets.bottom }]}>
        {loading ? (
          <ActivityIndicator color={colors.primary} size="large" />
        ) : (
          <>
            <Button title="Save PDF to Downloads" onPress={saveToDownloads} />
            <View style={styles.gap} />
            <Button title="Print / System Preview" variant="outline" onPress={printPreview} />
            <View style={styles.gap} />
            <View style={styles.rowBtns}>
              <View style={styles.halfBtn}>
                <Button title="Open App" variant="outline" onPress={openViewer} />
              </View>
              <View style={styles.halfBtn}>
                <Button title="Share PDF" variant="outline" onPress={shareDocument} />
              </View>
            </View>
          </>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.lg },
  title: { fontSize: font.title, fontWeight: '700', color: colors.text, marginTop: spacing.sm },
  body: { fontSize: font.body, color: colors.textMuted, marginTop: spacing.sm, lineHeight: 22 },
  metaLine: { fontSize: font.body, color: colors.text, marginTop: spacing.xs },
  uriText: { fontSize: font.small, fontFamily: 'monospace', color: colors.textMuted, marginTop: spacing.sm },
  errorText: { fontSize: font.body, color: colors.danger, marginTop: spacing.sm },
  footer: {
    padding: spacing.lg,
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  gap: { height: spacing.sm },
  rowBtns: { flexDirection: 'row', gap: spacing.sm },
  halfBtn: { flex: 1 },
});
