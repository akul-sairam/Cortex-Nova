import { saveProfile } from '../../../core/storage/storage';
import { secureGetItem, secureRemoveItem, secureSetItem } from '../../../core/crypto/secureStorage';
import {
  getHospitalClient,
  setMockStatusBehavior,
  type HospitalClient,
  type ParamedicApprovalStatus,
} from '../../sync/services/hospitalClient';
import { SYNC_MODE } from '../../../core/config/hospitalConfig';

const ACCESS_STATE_KEY = 'paramedic-access-state-v1';
const DEVICE_ID_KEY = 'paramedic-device-id-v1';

export type AccessStatus = 'NONE' | ParamedicApprovalStatus;

export type ParamedicAccessState = {
  status: AccessStatus;
  name: string;
  email: string;
  hospital: string;
  deviceId: string;
  requestId: string | null;
  claimSecret: string | null;
  accessToken: string | null;
  tokenAlreadyClaimed?: boolean;
  rejectionReason: string | null;
  approvedAt: string | null;
  updatedAt: string;
};

type Listener = (state: ParamedicAccessState) => void;

const listeners = new Set<Listener>();

function notifyListeners(state: ParamedicAccessState): void {
  for (const listener of listeners) {
    try {
      listener(state);
    } catch {
      // Never let UI listener errors disrupt access state persistence.
    }
  }
}

export function subscribeParamedicAccess(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function generateDeviceId(): string {
  const ts = Date.now().toString(36).toUpperCase();
  const r1 = Math.random().toString(16).slice(2, 10).toUpperCase();
  const r2 = Math.random().toString(16).slice(2, 10).toUpperCase();
  return `CN-DEV-${ts}-${r1}${r2}`;
}

export async function getOrCreateDeviceId(): Promise<string> {
  try {
    const existing = (await secureGetItem(DEVICE_ID_KEY))?.trim();
    if (existing) {
      return existing;
    }
  } catch {
    // Fall through to generate a new persistent device identifier.
  }
  const created = generateDeviceId();
  await secureSetItem(DEVICE_ID_KEY, created);
  return created;
}

export function createEmptyAccessState(deviceId = ''): ParamedicAccessState {
  return {
    status: 'NONE',
    name: '',
    email: '',
    hospital: '',
    deviceId,
    requestId: null,
    claimSecret: null,
    accessToken: null,
    rejectionReason: null,
    approvedAt: null,
    updatedAt: new Date().toISOString(),
  };
}

function normalizeState(raw: unknown, fallbackDeviceId: string): ParamedicAccessState {
  if (!raw || typeof raw !== 'object') {
    return createEmptyAccessState(fallbackDeviceId);
  }
  const parsed = raw as Partial<ParamedicAccessState>;
  const validStatuses: AccessStatus[] = ['NONE', 'PENDING', 'REJECTED', 'APPROVED', 'REVOKED'];
  const status: AccessStatus =
    parsed.status && validStatuses.includes(parsed.status) ? parsed.status : 'NONE';
  return {
    status,
    name: typeof parsed.name === 'string' ? parsed.name : '',
    email: typeof parsed.email === 'string' ? parsed.email : '',
    hospital: typeof parsed.hospital === 'string' ? parsed.hospital : '',
    deviceId:
      typeof parsed.deviceId === 'string' && parsed.deviceId.trim()
        ? parsed.deviceId.trim()
        : fallbackDeviceId,
    requestId: typeof parsed.requestId === 'string' ? parsed.requestId : null,
    claimSecret: typeof parsed.claimSecret === 'string' ? parsed.claimSecret : null,
    accessToken: typeof parsed.accessToken === 'string' ? parsed.accessToken : null,
    tokenAlreadyClaimed: Boolean(parsed.tokenAlreadyClaimed),
    rejectionReason:
      typeof parsed.rejectionReason === 'string' ? parsed.rejectionReason : null,
    approvedAt: typeof parsed.approvedAt === 'string' ? parsed.approvedAt : null,
    updatedAt:
      typeof parsed.updatedAt === 'string' ? parsed.updatedAt : new Date().toISOString(),
  };
}

export async function loadParamedicAccess(): Promise<ParamedicAccessState> {
  const deviceId = await getOrCreateDeviceId();
  try {
    const raw = await secureGetItem(ACCESS_STATE_KEY);
    if (!raw) {
      return createEmptyAccessState(deviceId);
    }
    return normalizeState(JSON.parse(raw), deviceId);
  } catch {
    return createEmptyAccessState(deviceId);
  }
}

export async function saveParamedicAccess(
  state: ParamedicAccessState,
): Promise<ParamedicAccessState> {
  const updated: ParamedicAccessState = {
    ...state,
    updatedAt: new Date().toISOString(),
  };
  await secureSetItem(ACCESS_STATE_KEY, JSON.stringify(updated));
  notifyListeners(updated);
  return updated;
}

export function validateAccessRequestInput(input: {
  name: string;
  email: string;
  hospital: string;
}): string | null {
  if (input.name.trim().length < 2) {
    return 'Enter your full name.';
  }
  const email = input.email.trim();
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return 'Enter a valid email address.';
  }
  if (input.hospital.trim().length < 2) {
    return 'Enter your hospital name or unit.';
  }
  return null;
}

export async function submitAccessRequest(
  input: { name: string; email: string; hospital: string },
  clientOverride?: HospitalClient,
): Promise<ParamedicAccessState> {
  const validationError = validateAccessRequestInput(input);
  if (validationError) {
    throw new Error(validationError);
  }

  const name = input.name.trim();
  const email = input.email.trim().toLowerCase();
  const hospital = input.hospital.trim();
  const deviceId = await getOrCreateDeviceId();
  const client = clientOverride ?? getHospitalClient();

  const resp = await client.submitParamedicSignup({
    name,
    email,
    hospital,
    device_id: deviceId,
  });

  const saved = await saveParamedicAccess({
    status: 'PENDING',
    name,
    email,
    hospital,
    deviceId,
    requestId: resp.request_id,
    claimSecret: resp.claim_secret,
    accessToken: null,
    rejectionReason: null,
    approvedAt: null,
    updatedAt: new Date().toISOString(),
  });

  await saveProfile({
    clinicianName: name,
    unitCallSign: hospital,
  }).catch(() => {});

  return saved;
}

export async function checkAccessStatus(
  clientOverride?: HospitalClient,
): Promise<ParamedicAccessState> {
  const current = await loadParamedicAccess();
  if (!current.requestId || !current.claimSecret) {
    return current;
  }
  const client = clientOverride ?? getHospitalClient();
  const resp = await client.checkParamedicStatus({
    request_id: current.requestId,
    claim_secret: current.claimSecret,
  });

  if (resp.status === 'APPROVED') {
    if (resp.access_token) {
      const approved = await saveParamedicAccess({
        ...current,
        status: 'APPROVED',
        accessToken: resp.access_token,
        tokenAlreadyClaimed: false,
        rejectionReason: null,
        approvedAt: new Date().toISOString(),
      });
      await saveProfile({
        clinicianName: approved.name,
        unitCallSign: approved.hospital,
      }).catch(() => {});
      return approved;
    }
    if (current.accessToken) {
      return saveParamedicAccess({
        ...current,
        status: 'APPROVED',
        tokenAlreadyClaimed: false,
        rejectionReason: null,
      });
    }
    if (resp.token_already_claimed) {
      return saveParamedicAccess({
        ...current,
        status: 'PENDING',
        tokenAlreadyClaimed: true,
        accessToken: null,
      });
    }
    throw new Error('Approved response did not include an access token.');
  }

  if (resp.status === 'REJECTED') {
    return saveParamedicAccess({
      ...current,
      status: 'REJECTED',
      accessToken: null,
      rejectionReason:
        resp.rejection_reason ||
        'Please verify your details or contact your hospital admin.',
    });
  }

  if (resp.status === 'REVOKED') {
    return saveParamedicAccess({
      ...current,
      status: 'REVOKED',
      accessToken: null,
    });
  }

  return saveParamedicAccess({
    ...current,
    status: 'PENDING',
  });
}

/**
 * Optionally verifies an approved token when online.
 * Offline / network failures keep the app unlocked using the locally stored token.
 */
export async function verifyAccessWhenOnline(
  clientOverride?: HospitalClient,
): Promise<ParamedicAccessState> {
  const current = await loadParamedicAccess();
  if (current.status !== 'APPROVED' || !current.accessToken) {
    return current;
  }
  const client = clientOverride ?? getHospitalClient();
  const result = await client.getParamedicMe(current.accessToken);
  if (!result.ok && (result.reason === 'REVOKED' || result.reason === 'UNAUTHORIZED')) {
    return markAccessRevoked();
  }
  return current;
}

/**
 * Marks access revoked WITHOUT deleting any local patient records or pending outbox items.
 */
export async function markAccessRevoked(): Promise<ParamedicAccessState> {
  const current = await loadParamedicAccess();
  if (current.status === 'REVOKED' && !current.accessToken) {
    return current;
  }
  return saveParamedicAccess({
    ...current,
    status: 'REVOKED',
    accessToken: null,
  });
}

/**
 * Returns to the Sign Up form pre-filled with the paramedic's previous details.
 * Never deletes local patient records.
 */
export async function resetToEditAccessRequest(): Promise<ParamedicAccessState> {
  const current = await loadParamedicAccess();
  return saveParamedicAccess({
    ...current,
    status: 'NONE',
    requestId: null,
    claimSecret: null,
    accessToken: null,
    tokenAlreadyClaimed: false,
    rejectionReason: null,
  });
}

/**
 * Clears approval credentials on explicit sign-out while preserving device_id and local records.
 */
export async function clearParamedicAccess(): Promise<ParamedicAccessState> {
  const deviceId = await getOrCreateDeviceId();
  await secureRemoveItem(ACCESS_STATE_KEY);
  const empty = createEmptyAccessState(deviceId);
  notifyListeners(empty);
  return empty;
}

/**
 * Dev-only mock preview helper for switching between Pending / Approved / Rejected / Revoked.
 * Never active in production release builds or live server mode.
 */
export async function previewMockAccessStatus(
  targetStatus: ParamedicApprovalStatus,
  rejectionReason?: string,
): Promise<ParamedicAccessState> {
  if (!__DEV__ || SYNC_MODE !== 'mock') {
    return loadParamedicAccess();
  }
  setMockStatusBehavior({ status: targetStatus, rejectionReason });
  return checkAccessStatus(getHospitalClient('mock'));
}
