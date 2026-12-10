import { base64ToUint8Array } from './native/emsAudioStream';
import { isPdfMagicHeader, savePdfBytes } from './native/emsPdf';
import { DEFAULT_SERVER_URL, normalizeServerUrl } from './storage';
import type {
  AuditBlock,
  ClinicalExtraction,
  HealthTelemetry,
  LedgerVerificationResult,
  PatientHistorySummary,
  ProcessNoteResponse,
  RealtimeCompletedResult,
  RealtimeTranscriptMessage,
  TranscribeResponse,
} from './types';

export class ApiError extends Error {
  status?: number;
  isNetworkError: boolean;

  constructor(message: string, status?: number, isNetworkError = false) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.isNetworkError = isNetworkError;
  }
}

const TIMEOUTS = {
  HEALTH: 8000,
  STANDARD: 25000,
  INFERENCE: 120000,
  PDF: 45000,
};

async function fetchWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs: number = TIMEOUTS.STANDARD,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } catch (err: any) {
    if (err?.name === 'AbortError') {
      throw new ApiError(
        `Request timed out after ${Math.round(timeoutMs / 1000)}s contacting ${url}`,
        undefined,
        true,
      );
    }
    throw new ApiError(
      `Cannot reach Edge EMS server at ${url}. Verify LAN IP or ADB reverse tcp:8000.`,
      undefined,
      true,
    );
  } finally {
    clearTimeout(timer);
  }
}

async function parseErrorDetail(res: Response, fallback: string): Promise<string> {
  try {
    const body = await res.json();
    if (typeof body?.detail === 'string') {
      return body.detail;
    }
    if (typeof body?.message === 'string') {
      return body.message;
    }
  } catch {
    // Non-JSON error body
  }
  return `${fallback} (HTTP ${res.status})`;
}

function inferAudioUploadMeta(audioPath: string): { uri: string; name: string; type: string } {
  const normalizedUri = audioPath.startsWith('file://') || audioPath.startsWith('content://')
    ? audioPath
    : `file://${audioPath}`;
  const cleanName = audioPath.split('/').pop() || 'ems_dictation.m4a';
  const ext = cleanName.includes('.') ? cleanName.split('.').pop()!.toLowerCase() : 'm4a';

  const mimeMap: Record<string, string> = {
    wav: 'audio/wav',
    m4a: 'audio/mp4',
    mp4: 'audio/mp4',
    '3gp': 'audio/3gpp',
    aac: 'audio/aac',
    ogg: 'audio/ogg',
    webm: 'audio/webm',
  };

  return {
    uri: normalizedUri,
    name: cleanName,
    type: mimeMap[ext] || 'audio/mp4',
  };
}

export interface RealtimeStartOptions {
  encounterId?: string | null;
  callSign?: string;
  autoExtract?: boolean;
  sampleRate?: number;
  channels?: number;
}

export interface RealtimeTranscribeCallbacks {
  onPartial?: (msg: Extract<RealtimeTranscriptMessage, { type: 'partial' }>) => void;
  onFinal?: (msg: Extract<RealtimeTranscriptMessage, { type: 'final' }>) => void;
  onError?: (message: string) => void;
  onConnectionLost?: (reason: string) => void;
}

export interface RealtimeTranscribeSession {
  sendPcmBinary: (pcmBytes: Uint8Array) => void;
  sendPcmChunk: (pcmBase64: string) => void;
  stopAndAwaitCompleted: (timeoutMs?: number) => Promise<RealtimeCompletedResult>;
  cancel: () => void;
  abort: () => void;
  isConnected: () => boolean;
}

export function buildWebSocketUrl(
  serverUrl: string = DEFAULT_SERVER_URL,
  path: string = '/ws/transcribe',
): string {
  const httpBase = normalizeServerUrl(serverUrl);
  const wsBase = httpBase.replace(/^https:\/\//i, 'wss://').replace(/^http:\/\//i, 'ws://');
  const cleanPath = path.startsWith('/') ? path : `/${path}`;
  return `${wsBase}${cleanPath}`;
}

export function openRealtimeTranscribeSocket(
  serverUrl: string = DEFAULT_SERVER_URL,
  callbacks: RealtimeTranscribeCallbacks = {},
  startOptions: RealtimeStartOptions = {},
  connectTimeoutMs: number = 6000,
): Promise<RealtimeTranscribeSession> {
  const wsUrl = buildWebSocketUrl(serverUrl, '/ws/transcribe');
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    let settledConnect = false;
    let clientClosing = false;
    let stopResolved = false;
    let resolveStop: ((result: RealtimeCompletedResult) => void) | null = null;
    let rejectStop: ((err: Error) => void) | null = null;
    let stopTimer: ReturnType<typeof setTimeout> | null = null;
    const finalizedBySegment = new Map<number, string>();

    const getCommittedTranscript = () =>
      Array.from(finalizedBySegment.entries())
        .sort((a, b) => a[0] - b[0])
        .map(([, txt]) => txt)
        .filter(Boolean)
        .join(' ')
        .trim();

    const clearStopWaiters = () => {
      if (stopTimer) {
        clearTimeout(stopTimer);
        stopTimer = null;
      }
      resolveStop = null;
      rejectStop = null;
    };

    const connectTimer = setTimeout(() => {
      if (!settledConnect) {
        settledConnect = true;
        clientClosing = true;
        try {
          ws.close();
        } catch {
          // Ignore close error on timeout
        }
        reject(
          new ApiError(
            `Real-time transcription timed out contacting ${wsUrl}. Verify Server Settings.`,
            undefined,
            true,
          ),
        );
      }
    }, connectTimeoutMs);

    const toArrayBuffer = (bytes: Uint8Array): ArrayBuffer => {
      const ab = new ArrayBuffer(bytes.byteLength);
      new Uint8Array(ab).set(bytes);
      return ab;
    };

    const session: RealtimeTranscribeSession = {
      isConnected: () => ws.readyState === WebSocket.OPEN && settledConnect && !clientClosing,
      sendPcmBinary: (pcmBytes: Uint8Array) => {
        if (ws.readyState === WebSocket.OPEN && pcmBytes.byteLength > 0 && !clientClosing) {
          ws.send(toArrayBuffer(pcmBytes));
        }
      },
      sendPcmChunk: (pcmBase64: string) => {
        if (ws.readyState === WebSocket.OPEN && pcmBase64 && !clientClosing) {
          const bytes = base64ToUint8Array(pcmBase64);
          if (bytes.byteLength > 0) {
            ws.send(toArrayBuffer(bytes));
          }
        }
      },
      stopAndAwaitCompleted: (timeoutMs = 20000) => {
        clientClosing = true;
        if (ws.readyState !== WebSocket.OPEN) {
          return Promise.resolve({
            transcript: getCommittedTranscript(),
            clinical_response: null,
          });
        }
        return new Promise<RealtimeCompletedResult>((res, rej) => {
          stopResolved = false;
          resolveStop = res;
          rejectStop = rej;
          stopTimer = setTimeout(() => {
            if (!stopResolved) {
              stopResolved = true;
              clearStopWaiters();
              try {
                ws.close();
              } catch {
                // Ignore close race
              }
              res({ transcript: getCommittedTranscript(), clinical_response: null });
            }
          }, timeoutMs);
          try {
            ws.send(JSON.stringify({ type: 'stop' }));
          } catch {
            stopResolved = true;
            clearStopWaiters();
            res({ transcript: getCommittedTranscript(), clinical_response: null });
          }
        });
      },
      cancel: () => {
        clientClosing = true;
        clearTimeout(connectTimer);
        clearStopWaiters();
        try {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'cancel' }));
          }
          ws.close();
        } catch {
          // Ignore close error
        }
      },
      abort: () => {
        clientClosing = true;
        clearTimeout(connectTimer);
        clearStopWaiters();
        try {
          ws.close();
        } catch {
          // Ignore close error
        }
      },
    };

    ws.onopen = () => {
      try {
        ws.send(
          JSON.stringify({
            type: 'start',
            encounter_id: startOptions.encounterId?.trim() || null,
            call_sign: startOptions.callSign?.trim() || 'Medic 1',
            auto_extract: Boolean(startOptions.autoExtract),
            sample_rate: startOptions.sampleRate ?? 16000,
            channels: startOptions.channels ?? 1,
            encoding: 'pcm_s16le',
          }),
        );
      } catch {
        // Error handler handles socket issues
      }
    };

    ws.onmessage = event => {
      let msg: RealtimeTranscriptMessage;
      try {
        msg = JSON.parse(String(event.data));
      } catch {
        return;
      }

      if (msg.type === 'ready') {
        if (!settledConnect) {
          settledConnect = true;
          clearTimeout(connectTimer);
          resolve(session);
        }
        return;
      }

      if (msg.type === 'partial') {
        callbacks.onPartial?.(msg);
        return;
      }

      if (msg.type === 'final') {
        const segId = msg.segment_id ?? msg.utterance_id ?? finalizedBySegment.size + 1;
        if (msg.text) {
          finalizedBySegment.set(segId, msg.text);
        }
        callbacks.onFinal?.(msg);
        return;
      }

      if (msg.type === 'completed') {
        if (!stopResolved && resolveStop) {
          stopResolved = true;
          const finish = resolveStop;
          clearStopWaiters();
          try {
            ws.close();
          } catch {
            // Ignore close race
          }
          finish({
            transcript: msg.transcript || getCommittedTranscript(),
            clinical_response: msg.clinical_response ?? null,
          });
        }
        return;
      }

      if (msg.type === 'error') {
        if (!settledConnect) {
          settledConnect = true;
          clientClosing = true;
          clearTimeout(connectTimer);
          try {
            ws.close();
          } catch {
            // Ignore
          }
          reject(new ApiError(msg.message || 'Real-time ASR server error'));
          return;
        }
        if (!stopResolved && rejectStop) {
          stopResolved = true;
          const fail = rejectStop;
          clearStopWaiters();
          fail(new ApiError(msg.message || 'Real-time ASR server error'));
          return;
        }
        callbacks.onError?.(msg.message);
      }
    };

    ws.onerror = () => {
      if (!settledConnect) {
        settledConnect = true;
        clientClosing = true;
        clearTimeout(connectTimer);
        reject(
          new ApiError(
            `Cannot connect to live voice stream at ${wsUrl}. Verify Server Settings or ADB reverse tcp:8000.`,
            undefined,
            true,
          ),
        );
        return;
      }
      if (!clientClosing) {
        callbacks.onConnectionLost?.('WebSocket connection interrupted during dictation');
      }
    };

    ws.onclose = () => {
      clearTimeout(connectTimer);
      if (!settledConnect) {
        settledConnect = true;
        clientClosing = true;
        reject(
          new ApiError(
            `Live voice stream closed unexpectedly at ${wsUrl}.`,
            undefined,
            true,
          ),
        );
        return;
      }
      if (!clientClosing && !stopResolved) {
        callbacks.onConnectionLost?.('WebSocket disconnected cleanly before stop');
        return;
      }
      if (!stopResolved && resolveStop) {
        stopResolved = true;
        const finish = resolveStop;
        clearStopWaiters();
        finish({ transcript: getCommittedTranscript(), clinical_response: null });
      }
    };
  });
}

export async function fetchHealth(serverUrl: string = DEFAULT_SERVER_URL): Promise<HealthTelemetry> {
  const base = normalizeServerUrl(serverUrl);
  const res = await fetchWithTimeout(`${base}/api/health`, {}, TIMEOUTS.HEALTH);
  if (!res.ok) {
    throw new ApiError(await parseErrorDetail(res, 'Edge health check failed'), res.status);
  }
  return res.json();
}

export async function transcribeAudio(
  audioPath: string,
  serverUrl: string = DEFAULT_SERVER_URL,
): Promise<TranscribeResponse> {
  const base = normalizeServerUrl(serverUrl);
  const fileMeta = inferAudioUploadMeta(audioPath);
  const form = new FormData();
  form.append('file', fileMeta as any);

  const res = await fetchWithTimeout(
    `${base}/api/transcribe`,
    { method: 'POST', body: form },
    TIMEOUTS.INFERENCE,
  );
  if (!res.ok) {
    throw new ApiError(await parseErrorDetail(res, 'Speech transcription failed'), res.status);
  }
  return res.json();
}

export async function processClinicalAudio(
  audioPath: string,
  encounterId?: string | null,
  callSign: string = 'Medic 4',
  serverUrl: string = DEFAULT_SERVER_URL,
): Promise<ProcessNoteResponse> {
  const base = normalizeServerUrl(serverUrl);
  const fileMeta = inferAudioUploadMeta(audioPath);
  const form = new FormData();
  form.append('file', fileMeta as any);
  if (encounterId?.trim()) {
    form.append('encounter_id', encounterId.trim());
  }
  form.append('call_sign', callSign.trim() || 'Medic 1');

  const res = await fetchWithTimeout(
    `${base}/api/process-audio`,
    { method: 'POST', body: form },
    TIMEOUTS.INFERENCE,
  );
  if (!res.ok) {
    throw new ApiError(await parseErrorDetail(res, 'Voice pipeline failed'), res.status);
  }
  return res.json();
}

export async function processClinicalText(
  text: string,
  encounterId?: string | null,
  callSign: string = 'Medic 4',
  serverUrl: string = DEFAULT_SERVER_URL,
): Promise<ProcessNoteResponse> {
  const base = normalizeServerUrl(serverUrl);
  const res = await fetchWithTimeout(
    `${base}/api/process-text`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        encounter_id: encounterId?.trim() || null,
        call_sign: callSign.trim() || 'Medic 1',
      }),
    },
    TIMEOUTS.INFERENCE,
  );
  if (!res.ok) {
    throw new ApiError(await parseErrorDetail(res, 'Clinical text processing failed'), res.status);
  }
  return res.json();
}

export async function fetchPatientHistory(
  limit: number = 100,
  serverUrl: string = DEFAULT_SERVER_URL,
): Promise<PatientHistorySummary[]> {
  const base = normalizeServerUrl(serverUrl);
  const res = await fetchWithTimeout(
    `${base}/api/patient-history?limit=${limit}`,
    {},
    TIMEOUTS.STANDARD,
  );
  if (!res.ok) {
    throw new ApiError(await parseErrorDetail(res, 'Failed to load patient history'), res.status);
  }
  return res.json();
}

export async function fetchLedger(
  limit: number = 50,
  serverUrl: string = DEFAULT_SERVER_URL,
): Promise<AuditBlock[]> {
  const base = normalizeServerUrl(serverUrl);
  const res = await fetchWithTimeout(
    `${base}/api/ledger?limit=${limit}`,
    {},
    TIMEOUTS.STANDARD,
  );
  if (!res.ok) {
    throw new ApiError(await parseErrorDetail(res, 'Failed to load audit ledger'), res.status);
  }
  return res.json();
}

export async function verifyLedgerChain(
  serverUrl: string = DEFAULT_SERVER_URL,
): Promise<LedgerVerificationResult> {
  const base = normalizeServerUrl(serverUrl);
  const res = await fetchWithTimeout(
    `${base}/api/ledger/verify`,
    {},
    TIMEOUTS.STANDARD,
  );
  if (!res.ok) {
    throw new ApiError(await parseErrorDetail(res, 'Ledger verification failed'), res.status);
  }
  return res.json();
}

export interface DownloadedPdfResult {
  filePath: string;
  fileName: string;
  method: 'get' | 'post_fallback';
  sizeBytes: number;
  blockIndex?: string | null;
  blockHash?: string | null;
}

/**
 * Resilient Android PDF download:
 * 1. Attempts GET /api/download-pdf/{encounter_id}
 * 2. Verifies HTTP 200 + application/pdf + %PDF header
 * 3. Falls back to POST /api/generate-pdf if record is unsaved/404
 */
export async function downloadResilientPdf(params: {
  encounterId: string;
  clinicalData: ClinicalExtraction;
  auditBlock?: AuditBlock | null;
  callSign?: string;
  fhirBundleId?: string | null;
  transcript?: string | null;
  serverUrl?: string;
}): Promise<DownloadedPdfResult> {
  const {
    encounterId,
    clinicalData,
    auditBlock,
    callSign = 'Medic 1',
    fhirBundleId,
    transcript,
    serverUrl = DEFAULT_SERVER_URL,
  } = params;
  const base = normalizeServerUrl(serverUrl);
  const safeEnc = encodeURIComponent(encounterId);

  let response: Response | null = null;
  let method: 'get' | 'post_fallback' = 'get';

  // Strategy 1: Direct GET by encounter ID
  try {
    const getRes = await fetchWithTimeout(
      `${base}/api/download-pdf/${safeEnc}`,
      { method: 'GET', headers: { Accept: 'application/pdf' } },
      TIMEOUTS.PDF,
    );
    const contentType = (getRes.headers.get('content-type') || '').toLowerCase();
    if (getRes.ok && contentType.includes('application/pdf')) {
      response = getRes;
    } else if (getRes.status !== 404 && !clinicalData) {
      throw new ApiError(await parseErrorDetail(getRes, 'PDF download failed'), getRes.status);
    }
  } catch (err) {
    if (!clinicalData) {
      throw err;
    }
  }

  // Strategy 2: Automatic fallback to POST /api/generate-pdf
  if (!response) {
    if (!clinicalData) {
      throw new ApiError(`PDF not found for encounter ${encounterId} and no clinical data is available.`);
    }
    method = 'post_fallback';
    const postRes = await fetchWithTimeout(
      `${base}/api/generate-pdf`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/pdf',
        },
        body: JSON.stringify({
          clinical_data: clinicalData,
          audit_block: auditBlock ?? null,
          encounter_id: encounterId,
          call_sign: callSign,
          fhir_bundle_id: fhirBundleId ?? null,
          transcript: transcript ?? null,
        }),
      },
      TIMEOUTS.PDF,
    );
    const contentType = (postRes.headers.get('content-type') || '').toLowerCase();
    if (!postRes.ok) {
      throw new ApiError(await parseErrorDetail(postRes, 'PDF generation failed'), postRes.status);
    }
    if (!contentType.includes('application/pdf')) {
      throw new ApiError(`Unexpected response content-type: ${contentType || 'unknown'}`);
    }
    response = postRes;
  }

  const buffer = await response.arrayBuffer();
  if (!isPdfMagicHeader(buffer)) {
    throw new ApiError('Server response did not contain valid %PDF binary bytes.');
  }

  const blockIndex = response.headers.get('x-audit-block-index') ?? (auditBlock ? String(auditBlock.index) : '0');
  const blockHash = response.headers.get('x-block-hash') ?? auditBlock?.block_hash ?? null;
  const fileName = `handover_${encounterId}_${blockIndex}.pdf`;
  const filePath = await savePdfBytes(buffer, fileName);

  return {
    filePath,
    fileName,
    method,
    sizeBytes: buffer.byteLength,
    blockIndex,
    blockHash,
  };
}
