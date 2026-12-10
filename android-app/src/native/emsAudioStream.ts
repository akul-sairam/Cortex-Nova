/* eslint-disable no-bitwise */
import {
  NativeEventEmitter,
  NativeModules,
  Platform,
  type EmitterSubscription,
} from 'react-native';

export interface AudioChunkEvent {
  pcmBase64: string;
  levelPercent: number;
  sampleRate: number;
  samples: number;
}

interface EmsAudioStreamNativeInterface {
  startStreaming(sampleRate: number, chunkSamples: number): Promise<boolean>;
  stopStreaming(): Promise<boolean>;
  clearFallbackBuffer(): Promise<boolean>;
  exportFallbackWavToCache(): Promise<string | null>;
  addListener?(eventName: string): void;
  removeListeners?(count: number): void;
}

const nativeAudio: EmsAudioStreamNativeInterface | undefined =
  NativeModules.EmsAudioStreamModule;

const BASE64_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function base64ToUint8Array(base64: string): Uint8Array {
  const clean = base64.replace(/[^A-Za-z0-9+/=]/g, '');
  const len = clean.length;
  if (len === 0) {
    return new Uint8Array(0);
  }
  const pad = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((len * 3) / 4 - pad);
  let outIdx = 0;

  for (let i = 0; i < len; i += 4) {
    const c1 = BASE64_ALPHABET.indexOf(clean[i]);
    const c2 = BASE64_ALPHABET.indexOf(clean[i + 1]);
    const c3 = clean[i + 2] === '=' ? -1 : BASE64_ALPHABET.indexOf(clean[i + 2]);
    const c4 = clean[i + 3] === '=' ? -1 : BASE64_ALPHABET.indexOf(clean[i + 3]);

    const triple =
      ((c1 & 63) << 18) |
      ((c2 & 63) << 12) |
      (((c3 < 0 ? 0 : c3) & 63) << 6) |
      ((c4 < 0 ? 0 : c4) & 63);

    if (outIdx < out.length) {
      out[outIdx++] = (triple >> 16) & 255;
    }
    if (c3 >= 0 && outIdx < out.length) {
      out[outIdx++] = (triple >> 8) & 255;
    }
    if (c4 >= 0 && outIdx < out.length) {
      out[outIdx++] = triple & 255;
    }
  }
  return out;
}

let emitter: NativeEventEmitter | null = null;
function getEmitter(): NativeEventEmitter | null {
  if (!nativeAudio) {
    return null;
  }
  if (!emitter) {
    emitter = new NativeEventEmitter(nativeAudio as any);
  }
  return emitter;
}

export function isRealtimeAudioSupported(): boolean {
  return (
    Platform.OS === 'android' &&
    Boolean(nativeAudio?.startStreaming && nativeAudio?.stopStreaming)
  );
}

export async function startNativeAudioStream(
  sampleRate = 16000,
  chunkSamples = 3584,
): Promise<boolean> {
  if (!isRealtimeAudioSupported() || !nativeAudio) {
    return false;
  }
  return nativeAudio.startStreaming(sampleRate, chunkSamples);
}

export async function stopNativeAudioStream(): Promise<boolean> {
  if (!isRealtimeAudioSupported() || !nativeAudio) {
    return false;
  }
  return nativeAudio.stopStreaming();
}

export async function clearFallbackAudioBuffer(): Promise<boolean> {
  if (!isRealtimeAudioSupported() || !nativeAudio?.clearFallbackBuffer) {
    return false;
  }
  return nativeAudio.clearFallbackBuffer();
}

export async function exportFallbackAudioWav(): Promise<string | null> {
  if (!isRealtimeAudioSupported() || !nativeAudio?.exportFallbackWavToCache) {
    return null;
  }
  return nativeAudio.exportFallbackWavToCache();
}

export function subscribeAudioChunks(
  onChunk: (chunk: AudioChunkEvent) => void,
): EmitterSubscription | null {
  const activeEmitter = getEmitter();
  if (!activeEmitter) {
    return null;
  }
  return activeEmitter.addListener('EmsAudioChunk', event => {
    onChunk(event as AudioChunkEvent);
  });
}
