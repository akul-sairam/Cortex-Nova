import { NativeEventEmitter, NativeModules, Platform } from 'react-native';

export type PdfExportOutput = {
  uri: string;
  filePath: string;
  fileName: string;
  pageCount: number;
  sizeBytes: number;
  durationMs: number;
};

export type LiveAudioRecording = {
  audioPath: string;
};

export type LiveAudioEvent = {
  level?: number;
  db?: number;
  clipping?: boolean;
  error?: string;
};

export type NetworkStatusEvent = {
  connected: boolean;
  hasInternetCapability?: boolean;
  validated?: boolean;
  transport?: string;
  airplaneMode?: boolean;
  internetPermissionDeclared?: boolean;
  checkedAtMs?: number;
};

export type MedAsrProgressEvent = {
  chunkIndex: number;
  totalChunks: number;
  fraction: number;
};

export type MedAsrAlternative = {
  text: string;
  score: number;
  scoreGap: number;
};

export type MedAsrUncertainSpan = {
  word: string;
  start: number;
  end: number;
  alternatives: string[];
  confidence: number;
};

export type MedAsrDspMetrics = {
  snrBeforeDb: number;
  snrAfterDb: number;
  snrGainDb: number;
  rawDurationS: number;
  keptDurationS: number;
  filteredDurationS: number;
  filteredSegments: Array<{
    startS: number;
    endS: number;
    reason: string;
    rms: number;
    peakRatio: number;
  }>;
};

export type MedAsrVadMetrics = {
  rawDurationS: number;
  speechDurationS: number;
  trimmedSilenceS: number;
  segmentCount: number;
  backend: string;
};

export type AsrEngineStatus = {
  whisperNativeLoaded: boolean;
  whisperModelPresent: boolean;
  whisperModelName: string;
  whisperModelBytes: number;
  whisperSha256?: string;
  whisperSha256Verified?: boolean;
  whisperLocation?: 'internal' | 'external' | '';
  whisperModelError?: string;
  medAsrReady: boolean;
  activeDefaultEngine: 'WHISPER' | 'MEDASR';
};

export type WhisperImportResult = {
  modelName: string;
  modelBytes: number;
  sha256: string;
  verified: boolean;
  modelPath: string;
};

export type WhisperImportProgressEvent = {
  bytesCopied: number;
  totalBytes: number;
  fraction: number;
};

export type WhisperRemoveResult = {
  removed: boolean;
  freedBytes: number;
};

export type MedAsrDetailedResult = {
  text: string;
  nBest: MedAsrAlternative[];
  uncertainWords: MedAsrUncertainSpan[];
  dspMetrics?: MedAsrDspMetrics | null;
  vadMetrics?: MedAsrVadMetrics | null;
  engineUsed?: string;
};

export type PersistedAudioResult = {
  audioPath: string;
  audioSha256: string;
  sizeBytes: number;
};

export type LocalStorageStats = {
  modelBytes: number;
  audioBytes: number;
  cacheBytes: number;
};

export type SecurityPosture = {
  encryptionAlgorithm: string;
  keyBacking: string;
  strongBox: boolean;
  deviceLockConfigured: boolean;
  internetPermissionDeclared: boolean;
  flagSecureEnabled: boolean;
  auditAlgorithm: string;
};

type PdfExportNativeModule = {
  exportToDownloads(jsonString: string, fileNamePrefix: string): Promise<PdfExportOutput>;
  exportToDownloadsWithConfig?(
    jsonString: string,
    fileNamePrefix: string,
    pageSizeName: string,
    watermark: string | null,
  ): Promise<PdfExportOutput>;
  exportToCache(jsonString: string, fileNamePrefix: string): Promise<PdfExportOutput>;
  exportToCacheWithConfig?(
    jsonString: string,
    fileNamePrefix: string,
    pageSizeName: string,
    watermark: string | null,
  ): Promise<PdfExportOutput>;
  openPdf(targetUriOrPath: string): Promise<boolean>;
  sharePdf(targetUriOrPath: string, title: string): Promise<boolean>;
  shareTextContent?(content: string, subject: string, mimeType: string): Promise<boolean>;
  printPdf(filePath: string, jobName: string): Promise<boolean>;
  listBundledLicenses?(): Promise<string[]>;
  getBundledLicenseText?(fileName: string): Promise<string>;
  getLocalStorageStats?(): Promise<LocalStorageStats>;
  encryptSensitiveText?(plainText: string): Promise<string>;
  decryptSensitiveText?(envelope: string): Promise<string>;
  getSecurityPosture?(): Promise<SecurityPosture>;
  getNetworkStatus?(): Promise<NetworkStatusEvent>;
  startNetworkMonitoring?(): Promise<NetworkStatusEvent>;
  stopNetworkMonitoring?(): Promise<boolean>;
  showOfflineNotification?(title: string, message: string): Promise<boolean>;
  cancelOfflineNotification?(): Promise<boolean>;
  confirmDeviceCredential?(title: string, description: string): Promise<boolean>;
  compressQrPayload?(rawJson: string): Promise<string>;
  decompressQrPayload?(payload: string): Promise<string>;
  deleteLocalFile(filePath: string): Promise<boolean>;
  startLiveAudioCapture?(): Promise<string>;
  startLiveAudioCaptureWithSource?(audioSourceMode: string): Promise<string>;
  stopLiveAudioCapture?(): Promise<LiveAudioRecording>;
  pauseLiveAudioCapture?(): Promise<boolean>;
  resumeLiveAudioCapture?(): Promise<boolean>;
  transcribeMedicalAudio?(audioPath: string): Promise<string>;
  transcribeMedicalAudioDetailed?(audioPath: string): Promise<MedAsrDetailedResult>;
  transcribeMedicalAudioDetailedWithOptions?(
    audioPath: string,
    customTerms: string[] | null,
  ): Promise<MedAsrDetailedResult>;
  transcribeMedicalAudioWithEngine?(
    audioPath: string,
    customTerms: string[] | null,
    engineMode: string,
  ): Promise<MedAsrDetailedResult>;
  getAsrEngineStatus?(): Promise<AsrEngineStatus>;
  importWhisperModel?(): Promise<WhisperImportResult | null>;
  removeWhisperModel?(): Promise<WhisperRemoveResult>;
  cancelMedicalTranscription?(): Promise<boolean>;
  persistAudioFile?(audioPath: string, targetId: string): Promise<PersistedAudioResult>;
  addListener(eventName: string): void;
  removeListeners(count: number): void;
};

function requireModule(): PdfExportNativeModule {
  if (Platform.OS !== 'android') {
    throw new Error('Native PDF export is only available on Android.');
  }
  const mod = NativeModules.PdfExportModule as PdfExportNativeModule | undefined;
  if (!mod) {
    throw new Error('PdfExportModule is not registered in MainApplication.');
  }
  return mod;
}

export const PdfExport = {
  startLiveAudioCapture(audioSourceMode?: string): Promise<string> | null {
    if (Platform.OS !== 'android') {
      return null;
    }
    const mod = requireModule();
    if (audioSourceMode && mod.startLiveAudioCaptureWithSource) {
      return mod.startLiveAudioCaptureWithSource(audioSourceMode);
    }
    if (!mod.startLiveAudioCapture) {
      return null;
    }
    return mod.startLiveAudioCapture();
  },
  stopLiveAudioCapture(): Promise<LiveAudioRecording> | null {
    if (Platform.OS !== 'android') {
      return null;
    }
    const mod = requireModule();
    if (!mod.stopLiveAudioCapture) {
      return null;
    }
    return mod.stopLiveAudioCapture();
  },
  pauseLiveAudioCapture(): Promise<boolean> | null {
    if (Platform.OS !== 'android') {
      return null;
    }
    const mod = requireModule();
    return mod.pauseLiveAudioCapture?.() ?? null;
  },
  resumeLiveAudioCapture(): Promise<boolean> | null {
    if (Platform.OS !== 'android') {
      return null;
    }
    const mod = requireModule();
    return mod.resumeLiveAudioCapture?.() ?? null;
  },
  transcribeMedicalAudio(audioPath: string): Promise<string> | null {
    if (Platform.OS !== 'android') {
      return null;
    }
    const mod = requireModule();
    return mod.transcribeMedicalAudio?.(audioPath) ?? null;
  },
  transcribeMedicalAudioDetailed(
    audioPath: string,
    customTerms?: string[],
    engineMode?: string,
  ): Promise<MedAsrDetailedResult> | null {
    if (Platform.OS !== 'android') {
      return null;
    }
    const mod = requireModule();
    if (mod.transcribeMedicalAudioWithEngine) {
      return mod.transcribeMedicalAudioWithEngine(
        audioPath,
        customTerms && customTerms.length > 0 ? customTerms : null,
        engineMode ?? 'AUTO',
      );
    }
    if (mod.transcribeMedicalAudioDetailedWithOptions) {
      return mod.transcribeMedicalAudioDetailedWithOptions(
        audioPath,
        customTerms && customTerms.length > 0 ? customTerms : null,
      );
    }
    if (mod.transcribeMedicalAudioDetailed) {
      return mod.transcribeMedicalAudioDetailed(audioPath);
    }
    const plain = mod.transcribeMedicalAudio?.(audioPath);
    if (!plain) {
      return null;
    }
    return plain.then(text => ({ text, nBest: [], uncertainWords: [] }));
  },
  getAsrEngineStatus(): Promise<AsrEngineStatus | null> {
    if (Platform.OS !== 'android') {
      return Promise.resolve(null);
    }
    const mod = NativeModules.PdfExportModule as PdfExportNativeModule | undefined;
    return mod?.getAsrEngineStatus ? mod.getAsrEngineStatus() : Promise.resolve(null);
  },
  importWhisperModel(): Promise<WhisperImportResult | null> {
    if (Platform.OS !== 'android') {
      return Promise.resolve(null);
    }
    const mod = requireModule();
    if (!mod.importWhisperModel) {
      return Promise.reject(new Error('Whisper model import is not available in this build.'));
    }
    return mod.importWhisperModel();
  },
  removeWhisperModel(): Promise<WhisperRemoveResult> {
    if (Platform.OS !== 'android') {
      return Promise.resolve({ removed: false, freedBytes: 0 });
    }
    const mod = requireModule();
    if (!mod.removeWhisperModel) {
      return Promise.reject(new Error('Whisper model removal is not available in this build.'));
    }
    return mod.removeWhisperModel();
  },
  addWhisperImportProgressListener(
    callback: (event: WhisperImportProgressEvent) => void,
  ): { remove: () => void } | null {
    if (Platform.OS !== 'android') {
      return null;
    }
    const mod = requireModule();
    const emitter = new NativeEventEmitter(mod);
    const sub = emitter.addListener('WhisperImportProgress', (event: unknown) => {
      const e = event as Partial<WhisperImportProgressEvent>;
      callback({
        bytesCopied: e.bytesCopied ?? 0,
        totalBytes: e.totalBytes ?? 1,
        fraction: e.fraction ?? 0,
      });
    });
    return { remove: () => sub.remove() };
  },
  cancelMedicalTranscription(): Promise<boolean> {
    if (Platform.OS !== 'android') {
      return Promise.resolve(false);
    }
    const mod = NativeModules.PdfExportModule as PdfExportNativeModule | undefined;
    return mod?.cancelMedicalTranscription?.() ?? Promise.resolve(false);
  },
  persistAudioFile(audioPath: string, targetId: string): Promise<PersistedAudioResult> | null {
    if (Platform.OS !== 'android') {
      return null;
    }
    const mod = NativeModules.PdfExportModule as PdfExportNativeModule | undefined;
    return mod?.persistAudioFile?.(audioPath, targetId) ?? null;
  },
  addMedAsrProgressListener(
    callback: (event: MedAsrProgressEvent) => void,
  ): { remove: () => void } | null {
    if (Platform.OS !== 'android') {
      return null;
    }
    const mod = requireModule();
    const emitter = new NativeEventEmitter(mod);
    const sub = emitter.addListener('MedAsrProgress', (event: unknown) => {
      const e = event as Partial<MedAsrProgressEvent>;
      callback({
        chunkIndex: e.chunkIndex ?? 0,
        totalChunks: e.totalChunks ?? 1,
        fraction: e.fraction ?? 0,
      });
    });
    return { remove: () => sub.remove() };
  },
  addLiveAudioListener(
    callback: (event: LiveAudioEvent) => void,
  ): { remove: () => void } | null {
    if (Platform.OS !== 'android') {
      return null;
    }
    const mod = requireModule();
    const emitter = new NativeEventEmitter(mod);
    const levels = emitter.addListener('LiveAudioLevel', (event: unknown) => {
      const e = event as { level?: number; db?: number; clipping?: boolean };
      callback({ level: e.level, db: e.db, clipping: e.clipping });
    });
    const errors = emitter.addListener('LiveAudioError', (event: unknown) =>
      callback({ error: (event as { message?: string }).message }),
    );
    return {
      remove: () => {
        levels.remove();
        errors.remove();
      },
    };
  },
  exportToDownloads(
    jsonString: string,
    fileNamePrefix: string,
    options?: { pageSize?: 'LETTER' | 'A4'; watermark?: string | null },
  ): Promise<PdfExportOutput> {
    const mod = requireModule();
    if (options && mod.exportToDownloadsWithConfig) {
      return mod.exportToDownloadsWithConfig(
        jsonString,
        fileNamePrefix,
        options.pageSize ?? 'LETTER',
        options.watermark ?? null,
      );
    }
    return mod.exportToDownloads(jsonString, fileNamePrefix);
  },
  exportToCache(
    jsonString: string,
    fileNamePrefix: string,
    options?: { pageSize?: 'LETTER' | 'A4'; watermark?: string | null },
  ): Promise<PdfExportOutput> {
    const mod = requireModule();
    if (options && mod.exportToCacheWithConfig) {
      return mod.exportToCacheWithConfig(
        jsonString,
        fileNamePrefix,
        options.pageSize ?? 'LETTER',
        options.watermark ?? null,
      );
    }
    return mod.exportToCache(jsonString, fileNamePrefix);
  },
  shareTextContent(
    content: string,
    subject: string,
    mimeType = 'text/plain',
  ): Promise<boolean> {
    const mod = requireModule();
    if (!mod.shareTextContent) {
      return Promise.reject(new Error('Text sharing is not available in this build.'));
    }
    return mod.shareTextContent(content, subject, mimeType);
  },
  openPdf(targetUriOrPath: string): Promise<boolean> {
    return requireModule().openPdf(targetUriOrPath);
  },
  sharePdf(targetUriOrPath: string, title = 'Share Handover PDF'): Promise<boolean> {
    return requireModule().sharePdf(targetUriOrPath, title);
  },
  printPdf(filePath: string, jobName: string): Promise<boolean> {
    return requireModule().printPdf(filePath, jobName);
  },
  listBundledLicenses(): Promise<string[]> {
    if (Platform.OS !== 'android') {
      return Promise.resolve([]);
    }
    const mod = NativeModules.PdfExportModule as PdfExportNativeModule | undefined;
    return mod?.listBundledLicenses ? mod.listBundledLicenses() : Promise.resolve([]);
  },
  getBundledLicenseText(fileName: string): Promise<string> {
    if (Platform.OS !== 'android') {
      return Promise.resolve('');
    }
    const mod = requireModule();
    if (!mod.getBundledLicenseText) {
      return Promise.reject(new Error('License viewer unavailable in this build.'));
    }
    return mod.getBundledLicenseText(fileName);
  },
  getLocalStorageStats(): Promise<LocalStorageStats | null> {
    if (Platform.OS !== 'android') {
      return Promise.resolve(null);
    }
    const mod = NativeModules.PdfExportModule as PdfExportNativeModule | undefined;
    return mod?.getLocalStorageStats ? mod.getLocalStorageStats() : Promise.resolve(null);
  },
  deleteLocalFile(filePath: string): Promise<boolean> {
    if (Platform.OS !== 'android') {
      return Promise.resolve(false);
    }
    const mod = NativeModules.PdfExportModule as PdfExportNativeModule | undefined;
    return mod?.deleteLocalFile ? mod.deleteLocalFile(filePath) : Promise.resolve(false);
  },
  encryptSensitiveText(plainText: string): Promise<string> {
    if (Platform.OS !== 'android') {
      return Promise.resolve(plainText);
    }
    const mod = NativeModules.PdfExportModule as PdfExportNativeModule | undefined;
    return mod?.encryptSensitiveText ? mod.encryptSensitiveText(plainText) : Promise.resolve(plainText);
  },
  decryptSensitiveText(envelope: string): Promise<string> {
    if (Platform.OS !== 'android') {
      return Promise.resolve(envelope);
    }
    const mod = NativeModules.PdfExportModule as PdfExportNativeModule | undefined;
    return mod?.decryptSensitiveText ? mod.decryptSensitiveText(envelope) : Promise.resolve(envelope);
  },
  getSecurityPosture(): Promise<SecurityPosture | null> {
    if (Platform.OS !== 'android') {
      return Promise.resolve(null);
    }
    const mod = NativeModules.PdfExportModule as PdfExportNativeModule | undefined;
    return mod?.getSecurityPosture ? mod.getSecurityPosture() : Promise.resolve(null);
  },
  getNetworkStatus(): Promise<NetworkStatusEvent | null> {
    if (Platform.OS !== 'android') {
      return Promise.resolve(null);
    }
    const mod = NativeModules.PdfExportModule as PdfExportNativeModule | undefined;
    return mod?.getNetworkStatus ? mod.getNetworkStatus() : Promise.resolve(null);
  },
  addNetworkStatusListener(
    callback: (event: NetworkStatusEvent) => void,
  ): { remove: () => void } | null {
    if (Platform.OS !== 'android') {
      return null;
    }
    const mod = NativeModules.PdfExportModule as PdfExportNativeModule | undefined;
    if (!mod?.startNetworkMonitoring) {
      return null;
    }
    const emitter = new NativeEventEmitter(mod);
    const sub = emitter.addListener('NetworkStatusChanged', (event: unknown) => {
      const e = event as Partial<NetworkStatusEvent>;
      if (typeof e.connected === 'boolean') {
        callback({
          connected: e.connected,
          hasInternetCapability: e.hasInternetCapability,
          validated: e.validated,
          transport: e.transport,
          airplaneMode: e.airplaneMode,
          internetPermissionDeclared: e.internetPermissionDeclared,
          checkedAtMs: e.checkedAtMs,
        });
      }
    });
    let active = true;
    mod
      .startNetworkMonitoring()
      .then(status => {
        if (active && typeof status?.connected === 'boolean') {
          callback(status);
        }
      })
      .catch(() => {});
    return {
      remove: () => {
        active = false;
        sub.remove();
        mod.stopNetworkMonitoring?.().catch(() => {});
      },
    };
  },
  cancelOfflineNotification(): Promise<boolean> {
    if (Platform.OS !== 'android') {
      return Promise.resolve(false);
    }
    const mod = NativeModules.PdfExportModule as PdfExportNativeModule | undefined;
    return mod?.cancelOfflineNotification ? mod.cancelOfflineNotification() : Promise.resolve(false);
  },
  showOfflineNotification(title: string, message: string): Promise<boolean> {
    if (Platform.OS !== 'android') {
      return Promise.resolve(false);
    }
    const mod = NativeModules.PdfExportModule as PdfExportNativeModule | undefined;
    return mod?.showOfflineNotification
      ? mod.showOfflineNotification(title, message)
      : Promise.resolve(false);
  },
  confirmDeviceCredential(title: string, description: string): Promise<boolean> {
    if (Platform.OS !== 'android') {
      return Promise.resolve(true);
    }
    const mod = NativeModules.PdfExportModule as PdfExportNativeModule | undefined;
    return mod?.confirmDeviceCredential
      ? mod.confirmDeviceCredential(title, description)
      : Promise.resolve(true);
  },
  compressQrPayload(rawJson: string): Promise<string> {
    if (Platform.OS !== 'android') {
      return Promise.resolve(rawJson);
    }
    const mod = NativeModules.PdfExportModule as PdfExportNativeModule | undefined;
    return mod?.compressQrPayload ? mod.compressQrPayload(rawJson) : Promise.resolve(rawJson);
  },
  decompressQrPayload(payload: string): Promise<string> {
    if (Platform.OS !== 'android') {
      return Promise.resolve(payload);
    }
    const mod = NativeModules.PdfExportModule as PdfExportNativeModule | undefined;
    return mod?.decompressQrPayload ? mod.decompressQrPayload(payload) : Promise.resolve(payload);
  },
};
