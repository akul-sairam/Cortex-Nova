import { NativeEventEmitter, NativeModules, Platform } from 'react-native';

export type PdfExportOutput = {
  uri: string;
  filePath: string;
  fileName: string;
  pageCount: number;
  sizeBytes: number;
  durationMs: number;
};

export type NativeUploadResponse = {
  status: number;
  body: string;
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

export type MedAsrDetailedResult = {
  text: string;
  nBest: MedAsrAlternative[];
  uncertainWords: MedAsrUncertainSpan[];
};

export type DemoWavSelection = {
  audioPath: string;
  fileName: string;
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
  deleteLocalFile(filePath: string): Promise<boolean>;
  uploadMultipartFile?(
    urlString: string,
    filePath: string,
    fieldName: string,
    fileName: string,
    mimeType: string,
    timeoutMs: number,
  ): Promise<NativeUploadResponse>;
  startLiveAudioCapture?(): Promise<string>;
  stopLiveAudioCapture?(): Promise<LiveAudioRecording>;
  pauseLiveAudioCapture?(): Promise<boolean>;
  resumeLiveAudioCapture?(): Promise<boolean>;
  transcribeMedicalAudio?(audioPath: string): Promise<string>;
  transcribeMedicalAudioDetailed?(audioPath: string): Promise<MedAsrDetailedResult>;
  pickDemoWavFile?(): Promise<DemoWavSelection>;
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
  startLiveAudioCapture(): Promise<string> | null {
    if (Platform.OS !== 'android') {
      return null;
    }
    const mod = requireModule();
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
  transcribeMedicalAudioDetailed(audioPath: string): Promise<MedAsrDetailedResult> | null {
    if (Platform.OS !== 'android') {
      return null;
    }
    const mod = requireModule();
    if (mod.transcribeMedicalAudioDetailed) {
      return mod.transcribeMedicalAudioDetailed(audioPath);
    }
    const plain = mod.transcribeMedicalAudio?.(audioPath);
    if (!plain) {
      return null;
    }
    return plain.then(text => ({ text, nBest: [], uncertainWords: [] }));
  },
  pickDemoWavFile(): Promise<DemoWavSelection> | null {
    if (Platform.OS !== 'android') {
      return null;
    }
    const mod = requireModule();
    return mod.pickDemoWavFile?.() ?? null;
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
  uploadMultipartFile(
    urlString: string,
    filePath: string,
    fieldName: string,
    fileName: string,
    mimeType: string,
    timeoutMs: number,
  ): Promise<NativeUploadResponse> | null {
    const mod = NativeModules.PdfExportModule as PdfExportNativeModule | undefined;
    if (mod?.uploadMultipartFile) {
      return mod.uploadMultipartFile(urlString, filePath, fieldName, fileName, mimeType, timeoutMs);
    }
    return null;
  },
};
