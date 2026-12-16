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
  transcript: string;
};

export type LiveAudioEvent = {
  level?: number;
  error?: string;
};

export type OnDeviceTranscriptEvent = {
  text: string;
  utteranceId: number;
  isFinal: boolean;
};

type PdfExportNativeModule = {
  exportToDownloads(jsonString: string, fileNamePrefix: string): Promise<PdfExportOutput>;
  exportToCache(jsonString: string, fileNamePrefix: string): Promise<PdfExportOutput>;
  openPdf(targetUriOrPath: string): Promise<boolean>;
  sharePdf(targetUriOrPath: string, title: string): Promise<boolean>;
  printPdf(filePath: string, jobName: string): Promise<boolean>;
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
  transcribeMedicalAudio?(audioPath: string): Promise<string>;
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
  transcribeMedicalAudio(audioPath: string): Promise<string> | null {
    if (Platform.OS !== 'android') {
      return null;
    }
    const mod = requireModule();
    return mod.transcribeMedicalAudio?.(audioPath) ?? null;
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
      callback({ level: (event as { level?: number }).level });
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
  addOnDeviceTranscriptListener(
    callback: (event: OnDeviceTranscriptEvent) => void,
  ): { remove: () => void } | null {
    if (Platform.OS !== 'android') {
      return null;
    }
    const mod = requireModule();
    const emitter = new NativeEventEmitter(mod);
    const subscription = emitter.addListener('OnDeviceTranscript', (event: unknown) => {
      const transcript = event as {
        text?: string;
        utteranceId?: number;
        isFinal?: boolean;
      };
      callback({
        text: transcript.text ?? '',
        utteranceId: transcript.utteranceId ?? 0,
        isFinal: transcript.isFinal ?? false,
      });
    });
    return { remove: () => subscription.remove() };
  },
  exportToDownloads(jsonString: string, fileNamePrefix: string): Promise<PdfExportOutput> {
    return requireModule().exportToDownloads(jsonString, fileNamePrefix);
  },
  exportToCache(jsonString: string, fileNamePrefix: string): Promise<PdfExportOutput> {
    return requireModule().exportToCache(jsonString, fileNamePrefix);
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
