/* eslint-disable no-bitwise */
import { NativeModules, Platform } from 'react-native';
import type { PdfPagePreview } from '../types';

interface EmsPdfNativeInterface {
  savePdfBase64(base64Data: string, fileName: string): Promise<string>;
  renderPdfPages(filePath: string): Promise<PdfPagePreview[]>;
  openExternalPdf(filePath: string): Promise<boolean>;
  sharePdf(filePath: string, title: string): Promise<boolean>;
  printPdf(filePath: string, jobName: string): Promise<boolean>;
  deleteFileIfExists(uriOrPath: string): Promise<boolean>;
}

const nativePdf: EmsPdfNativeInterface | undefined = NativeModules.EmsPdfModule;

const BASE64_CHARS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i];
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : 0;

    out += BASE64_CHARS[b0 >> 2];
    out += BASE64_CHARS[((b0 & 0x03) << 4) | (b1 >> 4)];
    out += i + 1 < bytes.length ? BASE64_CHARS[((b1 & 0x0f) << 2) | (b2 >> 6)] : '=';
    out += i + 2 < bytes.length ? BASE64_CHARS[b2 & 0x3f] : '=';
  }
  return out;
}

export function isPdfMagicHeader(buffer: ArrayBuffer): boolean {
  if (buffer.byteLength < 4) {
    return false;
  }
  const bytes = new Uint8Array(buffer, 0, 4);
  return bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46; // %PDF
}

export async function savePdfBytes(buffer: ArrayBuffer, fileName: string): Promise<string> {
  const b64 = arrayBufferToBase64(buffer);
  if (Platform.OS === 'android' && nativePdf?.savePdfBase64) {
    return nativePdf.savePdfBase64(b64, fileName);
  }
  return `memory://${fileName}`;
}

export async function renderPdfPages(filePath: string): Promise<PdfPagePreview[]> {
  if (Platform.OS === 'android' && nativePdf?.renderPdfPages) {
    return nativePdf.renderPdfPages(filePath);
  }
  return [];
}

export async function openExternalPdf(filePath: string): Promise<boolean> {
  if (Platform.OS === 'android' && nativePdf?.openExternalPdf) {
    return nativePdf.openExternalPdf(filePath);
  }
  return false;
}

export async function sharePdf(filePath: string, title: string): Promise<boolean> {
  if (Platform.OS === 'android' && nativePdf?.sharePdf) {
    return nativePdf.sharePdf(filePath, title);
  }
  return false;
}

export async function printPdf(filePath: string, jobName: string): Promise<boolean> {
  if (Platform.OS === 'android' && nativePdf?.printPdf) {
    return nativePdf.printPdf(filePath, jobName);
  }
  return false;
}

export async function deleteLocalAudioFile(uriOrPath: string): Promise<boolean> {
  if (Platform.OS === 'android' && nativePdf?.deleteFileIfExists) {
    return nativePdf.deleteFileIfExists(uriOrPath);
  }
  return false;
}
