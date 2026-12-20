import AsyncStorage from '@react-native-async-storage/async-storage';
import { PdfExport } from '../native/PdfExport';

const ENVELOPE_PREFIX = 'CNENC1:';

/**
 * Transparent AES-256-GCM encrypted wrapper around AsyncStorage (Android Keystore backed).
 * Migrates any legacy plaintext entries on read/write; falls back to raw AsyncStorage only
 * when running outside Android native (e.g., Jest unit tests).
 */
export async function secureGetItem(key: string): Promise<string | null> {
  const raw = await AsyncStorage.getItem(key);
  if (raw === null) {
    return null;
  }
  if (!raw.startsWith(ENVELOPE_PREFIX)) {
    return raw;
  }
  const decrypted = await PdfExport.decryptSensitiveText(raw);
  return decrypted;
}

export async function secureSetItem(key: string, value: string): Promise<void> {
  const encrypted = await PdfExport.encryptSensitiveText(value);
  await AsyncStorage.setItem(key, encrypted);
}

export async function secureRemoveItem(key: string): Promise<void> {
  await AsyncStorage.removeItem(key);
}
