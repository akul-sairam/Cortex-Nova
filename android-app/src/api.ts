import { isPdfMagicHeader, savePdfBytes } from './native/emsPdf';
import { DEFAULT_SERVER_URL, normalizeServerUrl } from './storage';
import type {
  AuditBlock,
  ClinicalExtraction,
  HealthTelemetry,
  LedgerVerificationResult,
  PatientHistorySummary,
  ProcessNoteResponse,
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
