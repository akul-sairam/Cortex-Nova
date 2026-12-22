import AsyncStorage from '@react-native-async-storage/async-storage';
import { saveProfile } from './storage';
import { secureGetItem, secureRemoveItem, secureSetItem } from './utils/secureStorage';

const AUTH_SESSION_KEY = 'auth-session-v1';
const SERVER_BASE_URL_KEY = 'server-base-url-v1';

export const DEFAULT_SERVER_BASE_URL = 'http://10.0.2.2:8000';
export const EMULATOR_SERVER_URL = 'http://10.0.2.2:8000';
export const USB_SERVER_URL = 'http://127.0.0.1:8000';

export type AuthUser = {
  id: string;
  fullName: string;
  email: string;
  role: string;
  employeeId: string;
  unitCallSign: string;
  department: string;
  hospitalName?: string | null;
  status: 'active' | 'inactive' | 'pending_approval';
};

export type AuthSession = {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: string | null;
  user: AuthUser;
  authExpired: boolean;
};

export type SignupResult = {
  session: AuthSession | null;
  pendingApproval: boolean;
  message: string;
};

type ServerUserJson = {
  id?: string;
  full_name?: string;
  email?: string;
  role?: string;
  employee_id?: string;
  is_active?: boolean;
  status?: string;
  staff_profile?: {
    hospital_name?: string | null;
    department?: string | null;
    designation?: string | null;
    unit_call_sign?: string | null;
  } | null;
};

type ServerTokenJson = {
  access_token?: string;
  refresh_token?: string | null;
  expires_in?: number;
  status?: string;
  message?: string;
  user?: ServerUserJson;
  detail?: unknown;
};

type AuthListener = (session: AuthSession | null) => void;

const authListeners = new Set<AuthListener>();
let activeRefreshPromise: Promise<AuthSession | null> | null = null;

function notifyAuthListeners(session: AuthSession | null): void {
  for (const listener of authListeners) {
    try {
      listener(session);
    } catch {
      // Never allow UI listener errors to break auth state persistence.
    }
  }
}

export function subscribeAuthSession(listener: AuthListener): () => void {
  authListeners.add(listener);
  return () => {
    authListeners.delete(listener);
  };
}

export function normalizeServerBaseUrl(raw: string): string {
  let cleaned = (raw || '').trim();
  if (!cleaned) {
    return '';
  }
  cleaned = cleaned.replace(/\/+$/, '');
  const suffixes = [
    '/api/v1/records/ingest',
    '/api/v1/auth/login',
    '/api/v1/auth/register',
    '/api/v1',
  ];
  for (const suffix of suffixes) {
    if (cleaned.toLowerCase().endsWith(suffix)) {
      cleaned = cleaned.slice(0, -suffix.length);
      break;
    }
  }
  return cleaned.replace(/\/+$/, '');
}

export function buildApiUrl(baseUrl: string, path: string): string {
  const normalizedBase = normalizeServerBaseUrl(baseUrl);
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return `${normalizedBase}${normalizedPath}`;
}

export function isValidServerUrl(raw: string): boolean {
  const normalized = normalizeServerBaseUrl(raw);
  if (!normalized) {
    return false;
  }
  return /^https?:\/\/[^\s/]+(:\d+)?(\/.*)?$/i.test(normalized);
}

export async function loadConfiguredServerBaseUrl(): Promise<string> {
  try {
    const raw = await AsyncStorage.getItem(SERVER_BASE_URL_KEY);
    return normalizeServerBaseUrl(raw || '');
  } catch {
    return '';
  }
}

export async function loadServerBaseUrl(): Promise<string> {
  const configured = await loadConfiguredServerBaseUrl();
  return configured || DEFAULT_SERVER_BASE_URL;
}

export async function saveServerBaseUrl(raw: string): Promise<string> {
  const normalized = normalizeServerBaseUrl(raw);
  if (!normalized) {
    await AsyncStorage.removeItem(SERVER_BASE_URL_KEY);
    return DEFAULT_SERVER_BASE_URL;
  }
  await AsyncStorage.setItem(SERVER_BASE_URL_KEY, normalized);
  return normalized;
}

function mapServerUser(raw: ServerUserJson | undefined): AuthUser | null {
  if (!raw || typeof raw.id !== 'string' || typeof raw.email !== 'string') {
    return null;
  }
  const unit =
    (raw.staff_profile?.unit_call_sign || '').trim() ||
    (raw.staff_profile?.designation || '').trim() ||
    'Medic 1';
  const rawStatus = (raw.status || '').toLowerCase();
  let status: AuthUser['status'] = raw.is_active === false ? 'inactive' : 'active';
  if (rawStatus === 'pending_approval') {
    status = 'pending_approval';
  } else if (rawStatus === 'inactive') {
    status = 'inactive';
  } else if (rawStatus === 'active') {
    status = 'active';
  }
  return {
    id: raw.id,
    fullName: (raw.full_name || '').trim() || raw.email,
    email: raw.email,
    role: raw.role || 'PARAMEDIC',
    employeeId: raw.employee_id || '',
    unitCallSign: unit,
    department: (raw.staff_profile?.department || '').trim() || 'Emergency Medicine',
    hospitalName: raw.staff_profile?.hospital_name ?? null,
    status,
  };
}

function sessionFromTokenJson(data: ServerTokenJson): AuthSession | null {
  const accessToken = (data.access_token || '').trim();
  const user = mapServerUser(data.user);
  if (!accessToken || !user) {
    return null;
  }
  const expiresAt =
    typeof data.expires_in === 'number' && Number.isFinite(data.expires_in)
      ? new Date(Date.now() + data.expires_in * 1000).toISOString()
      : null;
  return {
    accessToken,
    refreshToken:
      typeof data.refresh_token === 'string' && data.refresh_token.trim()
        ? data.refresh_token.trim()
        : null,
    expiresAt,
    user,
    authExpired: false,
  };
}

function normalizeStoredSession(raw: unknown): AuthSession | null {
  if (!raw || typeof raw !== 'object') {
    return null;
  }
  const parsed = raw as Partial<AuthSession>;
  if (
    typeof parsed.accessToken !== 'string' ||
    !parsed.accessToken.trim() ||
    !parsed.user ||
    typeof parsed.user.id !== 'string' ||
    typeof parsed.user.email !== 'string'
  ) {
    return null;
  }
  return {
    accessToken: parsed.accessToken,
    refreshToken:
      typeof parsed.refreshToken === 'string' && parsed.refreshToken.trim()
        ? parsed.refreshToken
        : null,
    expiresAt: typeof parsed.expiresAt === 'string' ? parsed.expiresAt : null,
    user: {
      id: parsed.user.id,
      fullName: (parsed.user.fullName || '').trim() || parsed.user.email,
      email: parsed.user.email,
      role: parsed.user.role || 'PARAMEDIC',
      employeeId: parsed.user.employeeId || '',
      unitCallSign: (parsed.user.unitCallSign || '').trim() || 'Medic 1',
      department: (parsed.user.department || '').trim() || 'Emergency Medicine',
      hospitalName: parsed.user.hospitalName ?? null,
      status:
        parsed.user.status === 'pending_approval' || parsed.user.status === 'inactive'
          ? parsed.user.status
          : 'active',
    },
    authExpired: Boolean(parsed.authExpired),
  };
}

export async function loadAuthSession(): Promise<AuthSession | null> {
  try {
    const raw = await secureGetItem(AUTH_SESSION_KEY);
    if (!raw) {
      return null;
    }
    return normalizeStoredSession(JSON.parse(raw));
  } catch {
    return null;
  }
}

export async function saveAuthSession(session: AuthSession): Promise<AuthSession> {
  await secureSetItem(AUTH_SESSION_KEY, JSON.stringify(session));
  notifyAuthListeners(session);
  return session;
}

export async function clearAuthSession(): Promise<void> {
  await secureRemoveItem(AUTH_SESSION_KEY);
  notifyAuthListeners(null);
}

export async function markAuthExpired(expired = true): Promise<AuthSession | null> {
  const current = await loadAuthSession();
  if (!current) {
    return null;
  }
  if (current.authExpired === expired) {
    return current;
  }
  const updated: AuthSession = { ...current, authExpired: expired };
  return saveAuthSession(updated);
}

export function mapAuthErrorMessage(
  status: number,
  detail: unknown,
  mode: 'login' | 'signup',
): string {
  const detailText = typeof detail === 'string' ? detail.trim() : '';
  const lower = detailText.toLowerCase();

  if (status === 401 && mode === 'login') {
    return 'Incorrect email or password. Please try again.';
  }
  if (status === 403) {
    if (lower.includes('pending') || lower.includes('approval')) {
      return 'Your account is pending approval. Contact your hospital administrator.';
    }
    return 'Your account is inactive or awaiting approval. Contact your hospital administrator.';
  }
  if (status === 409) {
    return detailText || 'An account with this email already exists.';
  }
  if (status === 422) {
    return 'Please check your details and make sure your password is at least 8 characters.';
  }
  if (status === 429) {
    return 'Too many attempts. Please wait a minute and try again.';
  }
  if (status >= 500) {
    return 'The hospital server had a problem. Please try again in a moment.';
  }
  return detailText || 'Unable to sign in right now. Please try again.';
}

async function readJsonSafe(response: Response): Promise<ServerTokenJson> {
  try {
    return (await response.json()) as ServerTokenJson;
  } catch {
    return {};
  }
}

export async function loginWithServer(input: {
  email: string;
  password: string;
  baseUrl?: string;
}): Promise<AuthSession> {
  const email = input.email.trim().toLowerCase();
  const password = input.password;
  if (!email) {
    throw new Error('Enter your email address.');
  }
  if (!password) {
    throw new Error('Enter your password.');
  }
  const baseUrl = normalizeServerBaseUrl(input.baseUrl || (await loadServerBaseUrl()));
  if (!isValidServerUrl(baseUrl)) {
    throw new Error('Enter a valid server address in Server Settings.');
  }

  let response: Response;
  try {
    response = await fetch(buildApiUrl(baseUrl, '/api/v1/auth/login'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Client-Type': 'mobile',
      },
      body: JSON.stringify({ email, password }),
    });
  } catch {
    throw new Error(
      'Cannot reach the hospital server. Check the server address and your connection.',
    );
  }

  const body = await readJsonSafe(response);
  if (!response.ok) {
    throw new Error(mapAuthErrorMessage(response.status, body.detail, 'login'));
  }

  const session = sessionFromTokenJson(body);
  if (!session) {
    throw new Error('The hospital server returned an incomplete sign-in response.');
  }

  await saveServerBaseUrl(baseUrl);
  await saveAuthSession(session);
  await saveProfile({
    clinicianName: session.user.fullName,
    unitCallSign: session.user.unitCallSign,
  }).catch(() => {});
  return session;
}

export async function signupWithServer(input: {
  fullName: string;
  unitCallSign: string;
  email: string;
  password: string;
  confirmPassword: string;
  baseUrl?: string;
}): Promise<SignupResult> {
  const fullName = input.fullName.trim();
  const unitCallSign = input.unitCallSign.trim();
  const email = input.email.trim().toLowerCase();
  const password = input.password;
  const confirmPassword = input.confirmPassword;

  if (fullName.length < 2) {
    throw new Error('Enter your full name.');
  }
  if (!unitCallSign) {
    throw new Error('Enter your unit or call sign (for example, Medic 12).');
  }
  if (!email || !email.includes('@')) {
    throw new Error('Enter a valid email address.');
  }
  if (password.length < 8) {
    throw new Error('Password must be at least 8 characters.');
  }
  if (password !== confirmPassword) {
    throw new Error('Passwords do not match.');
  }

  const baseUrl = normalizeServerBaseUrl(input.baseUrl || (await loadServerBaseUrl()));
  if (!isValidServerUrl(baseUrl)) {
    throw new Error('Enter a valid server address in Server Settings.');
  }

  let response: Response;
  try {
    response = await fetch(buildApiUrl(baseUrl, '/api/v1/auth/register'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Client-Type': 'mobile',
      },
      body: JSON.stringify({
        full_name: fullName,
        unit_call_sign: unitCallSign,
        email,
        password,
        role: 'PARAMEDIC',
        department: 'Emergency Medicine',
      }),
    });
  } catch {
    throw new Error(
      'Cannot reach the hospital server. Check the server address and your connection.',
    );
  }

  const body = await readJsonSafe(response);
  if (!response.ok) {
    throw new Error(mapAuthErrorMessage(response.status, body.detail, 'signup'));
  }

  const session = sessionFromTokenJson(body);
  if (!session) {
    const serverStatus = (body.status || '').toLowerCase();
    const pendingApproval =
      serverStatus === 'pending_approval' || body.user?.status === 'pending_approval';
    return {
      session: null,
      pendingApproval,
      message:
        body.message ||
        (pendingApproval
          ? 'Your account was created and is pending approval. Contact your hospital administrator.'
          : 'Account created. Please sign in to continue.'),
    };
  }

  await saveServerBaseUrl(baseUrl);
  await saveAuthSession(session);
  await saveProfile({
    clinicianName: session.user.fullName,
    unitCallSign: session.user.unitCallSign || unitCallSign,
  }).catch(() => {});
  return {
    session,
    pendingApproval: false,
    message: '',
  };
}

async function runRefreshOnce(baseUrlOverride?: string): Promise<AuthSession | null> {
  const current = await loadAuthSession();
  if (!current || !current.refreshToken) {
    if (current) {
      await markAuthExpired(true);
    }
    return null;
  }

  const baseUrl = normalizeServerBaseUrl(baseUrlOverride || (await loadServerBaseUrl()));
  if (!isValidServerUrl(baseUrl)) {
    return null;
  }

  try {
    const response = await fetch(buildApiUrl(baseUrl, '/api/v1/auth/refresh'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Client-Type': 'mobile',
      },
      body: JSON.stringify({ refresh_token: current.refreshToken }),
    });

    if (response.status === 401 || response.status === 403) {
      await markAuthExpired(true);
      return null;
    }
    if (!response.ok) {
      return null;
    }

    const body = await readJsonSafe(response);
    const refreshed = sessionFromTokenJson(body);
    if (!refreshed) {
      await markAuthExpired(true);
      return null;
    }
    await saveAuthSession({
      ...refreshed,
      refreshToken: refreshed.refreshToken || current.refreshToken,
      authExpired: false,
    });
    return refreshed;
  } catch {
    // Offline or unreachable server: keep cached session intact so offline capture keeps working.
    return null;
  }
}

export async function refreshAuthSession(
  baseUrlOverride?: string,
): Promise<AuthSession | null> {
  if (activeRefreshPromise) {
    return activeRefreshPromise;
  }
  activeRefreshPromise = runRefreshOnce(baseUrlOverride);
  try {
    return await activeRefreshPromise;
  } finally {
    activeRefreshPromise = null;
  }
}

export async function signOutFromServer(baseUrlOverride?: string): Promise<void> {
  const current = await loadAuthSession();
  if (current?.refreshToken) {
    const baseUrl = normalizeServerBaseUrl(baseUrlOverride || (await loadServerBaseUrl()));
    if (isValidServerUrl(baseUrl)) {
      try {
        await fetch(buildApiUrl(baseUrl, '/api/v1/auth/logout'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refresh_token: current.refreshToken }),
        });
      } catch {
        // Allow sign-out while offline; local records remain safe on device.
      }
    }
  }
  await clearAuthSession();
}
