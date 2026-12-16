import { NativeModules, Platform } from 'react-native';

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
