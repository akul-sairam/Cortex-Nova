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
import ErrorBanner from '../components/ErrorBanner';
import StatusBadge from '../components/StatusBadge';
import TacticalButton from '../components/TacticalButton';
import TacticalCard from '../components/TacticalCard';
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
  }, [encounterId, clinicalData, auditBlock, callSign, activeUrl]);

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
        'External PDF Viewer Unavailable',
        err?.message ?? 'No standalone PDF app installed. Use the built-in preview, Share, or Print below.',
      );
    }
  };

  const previewWidth = Dimensions.get('window').width - spacing.md * 4;

  return (
    <View style={styles.container}>
      <ScrollView contentContainerStyle={styles.content}>
        <TacticalCard accentColor={colors.yellow}>
          <View style={styles.metaTop}>
            <StatusBadge label={encounterId} tone="warning" />
            {pdfInfo ? (
              <StatusBadge
                label={pdfInfo.method === 'get' ? 'DIRECT GET PDF' : 'GENERATED FALLBACK'}
                tone="success"
              />
            ) : null}
            {pdfInfo ? (
              <StatusBadge label={`${Math.ceil(pdfInfo.sizeBytes / 1024)} KB`} tone="info" />
            ) : null}
          </View>
          <Text style={styles.title}>Tamper-Evident Clinical Handover PDF</Text>
          {pdfInfo?.blockHash ? (
            <Text numberOfLines={1} style={styles.sealText}>
              SHA-256 SEAL (#{pdfInfo.blockIndex ?? '0'}): {pdfInfo.blockHash}
            </Text>
          ) : null}
        </TacticalCard>

        {errorMsg ? (
          <ErrorBanner message={errorMsg} onRetry={loadAndRenderPdf} />
        ) : null}

        {loading ? (
          <View style={styles.loadingWrap}>
            <ActivityIndicator color={colors.yellow} size="large" />
            <Text style={styles.loadingText}>
              Verifying application/pdf stream & rendering pages...
            </Text>
          </View>
        ) : pages.length > 0 ? (
          <View style={styles.pagesWrap}>
            {pages.map(p => {
              const aspectRatio = p.width > 0 && p.height > 0 ? p.width / p.height : 8.5 / 11;
              return (
                <View key={p.page} style={styles.pageCard}>
                  <View style={styles.pageHeader}>
                    <Text style={styles.pageLabel}>
                      PAGE {p.page} OF {pages.length}
                    </Text>
                  </View>
                  <Image
                    source={{ uri: p.uri }}
                    style={{
                      width: previewWidth,
                      height: previewWidth / aspectRatio,
                      backgroundColor: '#FFFFFF',
                    }}
                    resizeMode="contain"
                  />
                </View>
              );
            })}
          </View>
        ) : pdfInfo ? (
          <TacticalCard>
            <Text style={styles.fallbackText}>
              PDF saved locally ({pdfInfo.fileName}). Use Share, Print, or Open External Viewer below.
            </Text>
          </TacticalCard>
        ) : null}
      </ScrollView>

      <View style={styles.footer}>
        <View style={styles.footerRow}>
          <TacticalButton
            title="Share PDF"
            variant="cyan"
            disabled={!pdfInfo || loading}
            onPress={handleShare}
            style={{ flex: 1 }}
          />
          <TacticalButton
            title="Wireless Print"
            variant="green"
            disabled={!pdfInfo || loading}
            onPress={handlePrint}
            style={{ flex: 1 }}
          />
        </View>
        <View style={styles.footerRow}>
          <TacticalButton
            title="Open External App"
            variant="surface"
            compact
            disabled={!pdfInfo || loading}
            onPress={handleOpenExternal}
            style={{ flex: 1 }}
          />
          <TacticalButton
            title="Refresh PDF"
            variant="outline"
            compact
            loading={loading}
            onPress={loadAndRenderPdf}
            style={{ flex: 1 }}
          />
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: colors.background },
  content: { padding: spacing.md, paddingBottom: spacing.xl },
  metaTop: { flexDirection: 'row', flexWrap: 'wrap', gap: spacing.xs, marginBottom: spacing.xs },
  title: { fontSize: font.title, fontWeight: '900', color: colors.text },
  sealText: {
    fontSize: font.micro,
    fontFamily: 'monospace',
    color: colors.green,
    marginTop: spacing.xs,
  },
  loadingWrap: { paddingVertical: spacing.xl * 2, alignItems: 'center', gap: spacing.md },
  loadingText: { color: colors.textMuted, fontSize: font.small, fontFamily: 'monospace' },
  pagesWrap: { gap: spacing.md },
  pageCard: {
    backgroundColor: colors.surface,
    borderWidth: 2,
    borderColor: colors.borderStrong,
    borderRadius: radius.md,
    padding: spacing.sm,
    alignItems: 'center',
  },
  pageHeader: {
    width: '100%',
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginBottom: spacing.xs,
  },
  pageLabel: {
    fontSize: font.micro,
    fontFamily: 'monospace',
    fontWeight: '800',
    color: colors.textMuted,
  },
  fallbackText: { color: colors.textSecondary, fontSize: font.small },
  footer: {
    padding: spacing.md,
    backgroundColor: colors.surface,
    borderTopWidth: 2,
    borderTopColor: colors.border,
    gap: spacing.sm,
  },
  footerRow: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
});
