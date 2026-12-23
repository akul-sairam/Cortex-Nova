import type { ClinicalNote } from '../../../core/types/types';
import {
  SYNC_MODE,
  buildEndpointUrl,
  isValidApiBaseUrl,
  loadServerApiBaseUrl,
  type SyncMode,
} from '../../../core/config/hospitalConfig';

export type ParamedicApprovalStatus = 'PENDING' | 'REJECTED' | 'REVOKED' | 'APPROVED';

export type ParamedicSignupRequest = {
  name: string;
  email: string;
  hospital: string;
  device_id: string;
};

export type ParamedicSignupResponse = {
  request_id: string;
  claim_secret: string;
  status: 'PENDING';
};

export type ParamedicStatusRequest = {
  request_id: string;
  claim_secret: string;
};

export type ParamedicStatusResponse = {
  status: ParamedicApprovalStatus;
  access_token?: string;
  token_already_claimed?: boolean;
  rejection_reason?: string | null;
};

export type ParamedicMeResult =
  | { ok: true; status: 'APPROVED'; name?: string; email?: string; hospital?: string }
  | { ok: false; reason: 'REVOKED' | 'UNAUTHORIZED' | 'NETWORK' | 'ERROR'; message?: string };

export type IngestRecordRequest = {
  payload: ClinicalNote;
  accessToken: string;
  idempotencyKey: string;
};

export type IngestRecordResult =
  | { outcome: 'CREATED'; httpStatus: 201; serverRecordId?: string }
  | { outcome: 'REPLAY'; httpStatus: 200; serverRecordId?: string }
  | { outcome: 'AUTH_ERROR'; httpStatus: 401 | 403; message: string }
  | { outcome: 'CONFLICT'; httpStatus: 409; message: string }
  | { outcome: 'SCHEMA_ERROR'; httpStatus: 422; message: string }
  | { outcome: 'RETRYABLE_ERROR'; httpStatus: number | null; message: string };

export interface HospitalClient {
  readonly mode: SyncMode;
  submitParamedicSignup(req: ParamedicSignupRequest): Promise<ParamedicSignupResponse>;
  checkParamedicStatus(req: ParamedicStatusRequest): Promise<ParamedicStatusResponse>;
  getParamedicMe(accessToken: string): Promise<ParamedicMeResult>;
  ingestRecord(req: IngestRecordRequest): Promise<IngestRecordResult>;
}

export const REQUEST_TIMEOUT_MS = 20_000;

const JSON_HEADERS: Record<string, string> = {
  'Content-Type': 'application/json',
  Accept: 'application/json',
};

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs = REQUEST_TIMEOUT_MS,
): Promise<Response> {
  if (typeof AbortController === 'undefined') {
    return fetch(url, init);
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function readJsonRecord(response: Response): Promise<Record<string, unknown>> {
  try {
    const parsed = await response.json();
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function formatValidationDetail(detail: unknown): string | null {
  if (!Array.isArray(detail) || detail.length === 0) {
    return null;
  }
  const first = detail[0];
  if (!first || typeof first !== 'object') {
    return null;
  }
  const item = first as { loc?: unknown; msg?: unknown };
  const locParts = Array.isArray(item.loc)
    ? item.loc.map(p => String(p)).filter(p => p !== 'body')
    : [];
  const field = locParts[locParts.length - 1];
  const msg = typeof item.msg === 'string' ? item.msg.trim() : '';
  if (field && msg) {
    return `Please check "${field}": ${msg}.`;
  }
  return msg || 'Please check your details and try again.';
}

function extractErrorMessage(body: Record<string, unknown>, fallback: string): string {
  if (typeof body.detail === 'string' && body.detail.trim()) {
    return body.detail.trim();
  }
  const validationText = formatValidationDetail(body.detail);
  if (validationText) {
    return validationText;
  }
  if (typeof body.message === 'string' && body.message.trim()) {
    return body.message.trim();
  }
  if (typeof body.error === 'string' && body.error.trim()) {
    return body.error.trim();
  }
  return fallback;
}

function mapHttpErrorMessage(
  status: number,
  body: Record<string, unknown>,
  fallback: string,
): string {
  if (status === 422) {
    return extractErrorMessage(body, 'Please check your details and try again.');
  }
  if (status === 429) {
    return 'Too many requests right now. Please wait a minute and try again.';
  }
  if (status >= 500) {
    return 'The hospital server is temporarily unavailable. Please try again shortly.';
  }
  return extractErrorMessage(body, fallback);
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

export class LiveHospitalClient implements HospitalClient {
  readonly mode: SyncMode = 'live';
  private readonly baseUrlOverride?: string;

  constructor(baseUrlOverride?: string) {
    this.baseUrlOverride = baseUrlOverride;
  }

  private async resolveBaseUrl(): Promise<string> {
    const baseUrl = this.baseUrlOverride || (await loadServerApiBaseUrl());
    if (!isValidApiBaseUrl(baseUrl)) {
      throw new Error('Enter a valid hospital server address in Server Settings.');
    }
    return baseUrl;
  }

  async submitParamedicSignup(
    req: ParamedicSignupRequest,
  ): Promise<ParamedicSignupResponse> {
    const baseUrl = await this.resolveBaseUrl();
    let response: Response;
    try {
      response = await fetchWithTimeout(buildEndpointUrl(baseUrl, '/paramedics/signup'), {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify(req),
      });
    } catch (err) {
      throw new Error(
        isAbortError(err)
          ? 'The hospital server took too long to respond. Please try again.'
          : 'Cannot reach the hospital server. Check the server address and your connection.',
      );
    }

    const body = await readJsonRecord(response);
    if (!response.ok) {
      throw new Error(
        mapHttpErrorMessage(
          response.status,
          body,
          'Could not submit your request. Please try again.',
        ),
      );
    }

    const requestId = typeof body.request_id === 'string' ? body.request_id.trim() : '';
    const claimSecret =
      typeof body.claim_secret === 'string' ? body.claim_secret.trim() : '';
    if (!requestId || !claimSecret) {
      throw new Error('The hospital server returned an incomplete response.');
    }
    return {
      request_id: requestId,
      claim_secret: claimSecret,
      status: 'PENDING',
    };
  }

  async checkParamedicStatus(
    req: ParamedicStatusRequest,
  ): Promise<ParamedicStatusResponse> {
    const baseUrl = await this.resolveBaseUrl();
    let response: Response;
    try {
      response = await fetchWithTimeout(buildEndpointUrl(baseUrl, '/paramedics/status'), {
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify(req),
      });
    } catch (err) {
      throw new Error(
        isAbortError(err)
          ? 'The hospital server took too long to respond. Will try again shortly.'
          : 'Cannot reach the hospital server right now. Please try again when connected.',
      );
    }

    const body = await readJsonRecord(response);
    if (!response.ok) {
      throw new Error(
        mapHttpErrorMessage(
          response.status,
          body,
          'Could not check your approval status right now.',
        ),
      );
    }

    const rawStatus =
      typeof body.status === 'string' ? body.status.toUpperCase() : 'PENDING';
    if (rawStatus === 'APPROVED') {
      const accessToken =
        typeof body.access_token === 'string' ? body.access_token.trim() : '';
      const tokenAlreadyClaimed = Boolean(body.token_already_claimed);
      if (!accessToken) {
        if (tokenAlreadyClaimed) {
          return { status: 'APPROVED', token_already_claimed: true };
        }
        throw new Error('Approved response did not include an access token.');
      }
      return {
        status: 'APPROVED',
        access_token: accessToken,
        ...(tokenAlreadyClaimed ? { token_already_claimed: true } : {}),
      };
    }
    if (rawStatus === 'REJECTED') {
      return {
        status: 'REJECTED',
        rejection_reason:
          typeof body.rejection_reason === 'string' ? body.rejection_reason.trim() : null,
      };
    }
    if (rawStatus === 'REVOKED') {
      return { status: 'REVOKED' };
    }
    return { status: 'PENDING' };
  }

  async getParamedicMe(accessToken: string): Promise<ParamedicMeResult> {
    let baseUrl: string;
    try {
      baseUrl = await this.resolveBaseUrl();
    } catch {
      return { ok: false, reason: 'NETWORK' };
    }

    let response: Response;
    try {
      response = await fetchWithTimeout(buildEndpointUrl(baseUrl, '/paramedics/me'), {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Authorization: `Bearer ${accessToken}`,
        },
      });
    } catch {
      return { ok: false, reason: 'NETWORK' };
    }

    if (response.status === 401 || response.status === 403) {
      const body = await readJsonRecord(response);
      const rawStatus =
        typeof body.status === 'string' ? body.status.toUpperCase() : '';
      return {
        ok: false,
        reason: rawStatus === 'REVOKED' ? 'REVOKED' : 'UNAUTHORIZED',
        message: extractErrorMessage(body, 'Hospital access is no longer active.'),
      };
    }

    if (!response.ok) {
      return { ok: false, reason: 'ERROR' };
    }

    const body = await readJsonRecord(response);
    const rawStatus = typeof body.status === 'string' ? body.status.toUpperCase() : '';
    if (rawStatus === 'REVOKED') {
      return { ok: false, reason: 'REVOKED', message: 'Hospital access was revoked.' };
    }
    return {
      ok: true,
      status: 'APPROVED',
      name: typeof body.name === 'string' ? body.name : undefined,
      email: typeof body.email === 'string' ? body.email : undefined,
      hospital: typeof body.hospital === 'string' ? body.hospital : undefined,
    };
  }

  async ingestRecord(req: IngestRecordRequest): Promise<IngestRecordResult> {
    let baseUrl: string;
    try {
      baseUrl = await this.resolveBaseUrl();
    } catch (err) {
      return {
        outcome: 'RETRYABLE_ERROR',
        httpStatus: null,
        message: err instanceof Error ? err.message : 'Invalid server address.',
      };
    }

    let response: Response;
    try {
      response = await fetchWithTimeout(buildEndpointUrl(baseUrl, '/records/ingest'), {
        method: 'POST',
        headers: {
          ...JSON_HEADERS,
          Authorization: `Bearer ${req.accessToken}`,
          'Idempotency-Key': req.idempotencyKey,
        },
        // Never mutate the ClinicalNote payload or its sealed auditHash.
        body: JSON.stringify(req.payload),
      });
    } catch (err) {
      return {
        outcome: 'RETRYABLE_ERROR',
        httpStatus: null,
        message: isAbortError(err)
          ? 'Hospital server timed out. Will retry automatically.'
          : 'Could not reach the hospital server. Will retry automatically.',
      };
    }

    const body = await readJsonRecord(response);
    const serverRecordId =
      typeof body.record_id === 'string'
        ? body.record_id
        : typeof body.id === 'string'
        ? body.id
        : undefined;

    if (response.status === 201) {
      return { outcome: 'CREATED', httpStatus: 201, serverRecordId };
    }
    if (response.status === 200) {
      return { outcome: 'REPLAY', httpStatus: 200, serverRecordId };
    }
    if (response.status === 401 || response.status === 403) {
      return {
        outcome: 'AUTH_ERROR',
        httpStatus: response.status,
        message: 'Access required — contact hospital admin.',
      };
    }
    if (response.status === 409) {
      return {
        outcome: 'CONFLICT',
        httpStatus: 409,
        message: extractErrorMessage(
          body,
          'A different version of this record already exists on the server.',
        ),
      };
    }
    if (response.status === 422) {
      return {
        outcome: 'SCHEMA_ERROR',
        httpStatus: 422,
        message: extractErrorMessage(
          body,
          'This record could not be accepted by the server format check.',
        ),
      };
    }
    if (response.status === 429) {
      return {
        outcome: 'RETRYABLE_ERROR',
        httpStatus: 429,
        message: 'Hospital server is busy. Will retry automatically.',
      };
    }
    return {
      outcome: 'RETRYABLE_ERROR',
      httpStatus: response.status,
      message: `Server unavailable (${response.status}). Will retry automatically.`,
    };
  }
}

export type MockStatusBehavior = {
  status: ParamedicApprovalStatus;
  rejectionReason?: string;
};

let mockStatusBehavior: MockStatusBehavior = { status: 'PENDING' };
let mockIngestOverride: ((req: IngestRecordRequest) => IngestRecordResult) | null = null;
const mockIngestedKeys = new Map<string, string>();

export function setMockStatusBehavior(next: MockStatusBehavior): void {
  mockStatusBehavior = next;
}

export function setMockIngestOverride(
  fn: ((req: IngestRecordRequest) => IngestRecordResult) | null,
): void {
  mockIngestOverride = fn;
}

export function resetMockHospitalClient(): void {
  mockStatusBehavior = { status: 'PENDING' };
  mockIngestOverride = null;
  mockIngestedKeys.clear();
}

function makeMockId(prefix: string): string {
  const rand = Math.random().toString(16).slice(2, 10).toUpperCase();
  return `${prefix}-${Date.now()}-${rand}`;
}

export class MockHospitalClient implements HospitalClient {
  readonly mode: SyncMode = 'mock';

  async submitParamedicSignup(
    _req: ParamedicSignupRequest,
  ): Promise<ParamedicSignupResponse> {
    mockStatusBehavior = { status: 'PENDING' };
    return {
      request_id: makeMockId('REQ'),
      claim_secret: makeMockId('CLM'),
      status: 'PENDING',
    };
  }

  async checkParamedicStatus(
    _req: ParamedicStatusRequest,
  ): Promise<ParamedicStatusResponse> {
    if (mockStatusBehavior.status === 'APPROVED') {
      return {
        status: 'APPROVED',
        access_token: makeMockId('MOCKTOK'),
      };
    }
    if (mockStatusBehavior.status === 'REJECTED') {
      return {
        status: 'REJECTED',
        rejection_reason:
          mockStatusBehavior.rejectionReason ||
          'Please verify your details or contact your hospital admin.',
      };
    }
    if (mockStatusBehavior.status === 'REVOKED') {
      return { status: 'REVOKED' };
    }
    return { status: 'PENDING' };
  }

  async getParamedicMe(_accessToken: string): Promise<ParamedicMeResult> {
    if (mockStatusBehavior.status === 'REVOKED') {
      return { ok: false, reason: 'REVOKED', message: 'Hospital access was revoked.' };
    }
    return { ok: true, status: 'APPROVED' };
  }

  async ingestRecord(req: IngestRecordRequest): Promise<IngestRecordResult> {
    if (mockIngestOverride) {
      return mockIngestOverride(req);
    }
    if (!req.accessToken.trim()) {
      return {
        outcome: 'AUTH_ERROR',
        httpStatus: 401,
        message: 'Hospital access required — check status or contact admin.',
      };
    }
    if (mockIngestedKeys.has(req.idempotencyKey)) {
      return {
        outcome: 'REPLAY',
        httpStatus: 200,
        serverRecordId: mockIngestedKeys.get(req.idempotencyKey),
      };
    }
    const serverRecordId = makeMockId('SRV');
    mockIngestedKeys.set(req.idempotencyKey, serverRecordId);
    return {
      outcome: 'CREATED',
      httpStatus: 201,
      serverRecordId,
    };
  }
}

export function getHospitalClient(
  modeOverride?: SyncMode,
  baseUrlOverride?: string,
): HospitalClient {
  const mode = modeOverride ?? SYNC_MODE;
  if (mode === 'live') {
    return new LiveHospitalClient(baseUrlOverride);
  }
  return new MockHospitalClient();
}
