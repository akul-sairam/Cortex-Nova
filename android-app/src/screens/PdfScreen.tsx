import React, { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Dimensions,
  Image,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { downloadResilientPdf, DownloadedPdfResult } from '../api';
import ActionButton from '../components/ActionButton';
import ErrorBanner from '../components/ErrorBanner';
import SectionCard from '../components/SectionCard';
import StatusBadge from '../components/StatusBadge';
import {
  openExternalPdf,
  printPdf,
  renderPdfPages,
  sharePdf,
} from '../native/emsPdf';
import { colors, font, radius, spacing } from '../theme';
import type { PdfPagePreview, RootStackParamList } from '../types';

type Props = NativeStackScreenProps<RootStackParamList, 'PdfViewer'> & {
  serverUrl: string;
};

export default function PdfScreen({ route, serverUrl }: Props) {
  const {
    encounterId,
    clinicalData,
    auditBlock,
    callSign,
    fhirBundleId,
    transcript,
    serverUrl: routeServerUrl,
  } = route.params;
  const activeUrl = routeServerUrl || serverUrl;

  const [loading, setLoading] = useState(true);
  const [pdfInfo, setPdfInfo] = useState<DownloadedPdfResult | null>(null);
  const [pages, setPages] = useState<PdfPagePreview[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadAndRenderPdf = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const downloaded = await downloadResilientPdf({
        encounterId,
        clinicalData,
        auditBlock,
        callSign,
        fhirBundleId,
        transcript,
        serverUrl: activeUrl,
      });
      setPdfInfo(downloaded);
      const renderedPages = await renderPdfPages(downloaded.filePath);
      setPages(renderedPages);
    } catch (err: any) {
      setErrorMsg(err?.message ?? 'Could not retrieve or render handover PDF.');
    } finally {
      setLoading(false);
    }
  }, [encounterId, clinicalData, auditBlock, callSign, fhirBundleId, transcript, activeUrl]);

  useEffect(() => {
    loadAndRenderPdf();
  }, [loadAndRenderPdf]);

  const handleShare = async () => {
    if (!pdfInfo) return;
    try {
      await sharePdf(pdfInfo.filePath, `MedicScribe Handover ${encounterId}`);
    } catch (err: any) {
      Alert.alert('Share Failed', err?.message ?? 'Unable to open Android Share Sheet.');
    }
  };

  const handlePrint = async () => {
    if (!pdfInfo) return;
    try {
      await printPdf(pdfInfo.filePath, `MedicScribe_${encounterId}`);
    } catch (err: any) {
      Alert.alert('Print Failed', err?.message ?? 'Unable to launch Android Print Manager.');
    }
  };

  const handleOpenExternal = async () => {
    if (!pdfInfo) return;
    try {
      await openExternalPdf(pdfInfo.filePath);
    } catch (err: any) {
      Alert.alert(
        'No PDF Viewer Found',
        err?.message ?? 'Use the preview, Share, or Print options below.',
      );
    }
  };

  const previewWidth = Dimensions.get('window').width - spacing.md * 3;

  return (
    <View style={styles.container}>
      <ScrollView contentContainerStyle={styles.content}>
        <SectionCard>
          <View style={styles.metaTop}>
            <Text style={styles.encounterText}>{encounterId}</Text>
            {pdfInfo ? (
              <StatusBadge
                label={pdfInfo.method === 'get' ? 'Ledger PDF' : 'Generated PDF'}
                tone="success"
              />
            ) : null}
            {pdfInfo ? (
              <Text style={styles.sizeText}>{Math.ceil(pdfInfo.sizeBytes / 1024)} KB</Text>
            ) : null}
          </View>
          <Text style={styles.title}>Clinical Handover PDF</Text>
          {pdfInfo?.blockHash ? (
            <Text numberOfLines={1} style={styles.sealText}>
              Block #{pdfInfo.blockIndex ?? '0'} Seal: {pdfInfo.blockHash}
            </Text>
          ) : null}
        </SectionCard>

        {errorMsg ? <ErrorBanner message={errorMsg} onRetry={loadAndRenderPdf} /> : null}

        {loading ? (
          <View style={styles.loadingWrap}>
            <ActivityIndicator color={colors.primary} size="large" />
            <Text style={styles.loadingText}>Preparing PDF preview...</Text>
          </View>
        ) : pages.length > 0 ? (
          <View style={styles.pagesWrap}>
            {pages.map(p => {
              const aspectRatio = p.width > 0 && p.height > 0 ? p.width / p.height : 8.5 / 11;
              return (
                <View key={p.page} style={styles.pageCard}>
                  <View style={styles.pageHeader}>
                    <Text style={styles.pageLabel}>
                      Page {p.page} of {pages.length}
                    </Text>
                  </View>
                  <Image
                    source={{ uri: p.uri }}
                    style={[
                      styles.pageImage,
                      {
                        width: previewWidth,
                        height: previewWidth / aspectRatio,
                      },
                    ]}
                    resizeMode="contain"
                  />
                </View>
              );
            })}
          </View>
        ) : pdfInfo ? (
          <SectionCard>
            <Text style={styles.fallbackText}>
              PDF saved locally ({pdfInfo.fileName}). Use Share, Print, or Open External below.
            </Text>
          </SectionCard>
        ) : null}
      </ScrollView>

      <View style={styles.footer}>
        <View style={styles.footerRow}>
          <ActionButton
            title="Share"
            variant="primary"
            disabled={!pdfInfo || loading}
            onPress={handleShare}
            style={styles.flexOne}
          />
          <ActionButton
            title="Print"
            variant="secondary"
            disabled={!pdfInfo || loading}
            onPress={handlePrint}
            style={styles.flexOne}
          />
        </View>
        <View style={styles.footerRow}>
          <ActionButton
            title="Open External"
            variant="secondary"
            compact
            disabled={!pdfInfo || loading}
            onPress={handleOpenExternal}
            style={styles.flexOne}
          />
          <ActionButton
            title="Refresh"
            variant="secondary"
            compact
            loading={loading}
            onPress={loadAndRenderPdf}
            style={styles.flexOne}
          />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.md, paddingBottom: spacing.xl },
  metaTop: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: spacing.sm,
    marginBottom: spacing.xs,
  },
  encounterText: {
    fontSize: font.small,
    fontFamily: 'monospace',
    fontWeight: '600',
    color: colors.textSecondary,
  },
  sizeText: {
    fontSize: font.small,
    color: colors.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  title: { fontSize: font.section, fontWeight: '600', color: colors.text },
  sealText: {
    fontSize: font.caption,
    fontFamily: 'monospace',
    color: colors.successText,
    marginTop: spacing.xs,
  },
  loadingWrap: { paddingVertical: spacing.xl * 2, alignItems: 'center', gap: spacing.md },
  loadingText: { color: colors.textSecondary, fontSize: font.body },
  pagesWrap: { gap: spacing.md },
  pageCard: {
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.md,
    padding: spacing.sm,
    alignItems: 'center',
  },
  pageHeader: {
    width: '100%',
    marginBottom: spacing.xs,
  },
  pageLabel: {
    fontSize: font.caption,
    fontWeight: '600',
    color: colors.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  pageImage: {
    backgroundColor: colors.white,
  },
  fallbackText: { color: colors.textSecondary, fontSize: font.body - 1 },
  footer: {
    padding: spacing.md,
    backgroundColor: colors.surface,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    gap: spacing.sm,
  },
  footerRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  flexOne: { flex: 1 },
});
