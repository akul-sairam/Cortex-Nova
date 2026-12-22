import React from 'react';
import { Alert } from 'react-native';
import ReactTestRenderer from 'react-test-renderer';

const mockStore: Record<string, string> = {};

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(async (k: string) => mockStore[k] ?? null),
  setItem: jest.fn(async (k: string, v: string) => {
    mockStore[k] = v;
  }),
  removeItem: jest.fn(async (k: string) => {
    delete mockStore[k];
  }),
}));

jest.mock('../src/native/PdfExport', () => ({
  PdfExport: {
    encryptSensitiveText: jest.fn(async (plain: string) => `CNENC1:mock:${plain}`),
    decryptSensitiveText: jest.fn(async (env: string) => env.replace(/^CNENC1:mock:/, '')),
    confirmDeviceCredential: jest.fn(async () => true),
  },
}));

import {
  clearAuthSession,
  loadAuthSession,
  loginWithServer,
  mapAuthErrorMessage,
  normalizeServerBaseUrl,
  saveAuthSession,
  saveServerBaseUrl,
  signupWithServer,
  type AuthSession,
} from '../src/auth';
import {
  clearServerQueue,
  enqueueServerJson,
  loadServerQueueState,
  saveServerEndpoint,
  syncServerQueue,
} from '../src/serverQueue';
import { loadProfile } from '../src/storage';
import ProfileScreen from '../src/screens/ProfileScreen';

const sampleNote = {
  resourceType: 'Bundle',
  encounterId: 'LOC-100#v2',
  auditHash: 'abc123',
  entry: [],
};

const sampleSession: AuthSession = {
  accessToken: 'jwt-access-1',
  refreshToken: 'refresh-token-1',
  expiresAt: null,
  authExpired: false,
  user: {
    id: 'usr-1',
    fullName: 'Alex Rivera',
    email: 'alex@ems.local',
    role: 'PARAMEDIC',
    employeeId: 'EMP-EMS-101',
    unitCallSign: 'Medic 12',
    department: 'Emergency Medicine',
    status: 'active',
  },
};

beforeEach(async () => {
  for (const key of Object.keys(mockStore)) {
    delete mockStore[key];
  }
  await clearAuthSession();
  await clearServerQueue();
  jest.restoreAllMocks();
});

test('normalizeServerBaseUrl strips trailing API paths cleanly', () => {
  expect(normalizeServerBaseUrl('http://10.0.2.2:8000/')).toBe('http://10.0.2.2:8000');
  expect(normalizeServerBaseUrl('http://10.0.2.2:8000/api/v1')).toBe('http://10.0.2.2:8000');
  expect(normalizeServerBaseUrl('https://hospital.org/api/v1/records/ingest')).toBe(
    'https://hospital.org',
  );
});

test('loginWithServer encrypts session, sends mobile client header, and populates profile', async () => {
  const fetchSpy = jest.fn().mockResolvedValueOnce({
    ok: true,
    status: 200,
    json: async () => ({
      access_token: 'jwt-123',
      refresh_token: 'ref-456',
      expires_in: 900,
      user: {
        id: 'u-42',
        full_name: 'Alex Rivera',
        email: 'alex@ems.local',
        role: 'PARAMEDIC',
        employee_id: 'EMP-EMS-42',
        is_active: true,
        status: 'active',
        staff_profile: {
          unit_call_sign: 'Medic 12',
          designation: 'Medic 12',
          department: 'Emergency Medicine',
        },
      },
    }),
  });
  (globalThis as { fetch?: unknown }).fetch = fetchSpy;

  const session = await loginWithServer({
    email: 'Alex@EMS.local',
    password: 'StrongPassword123!',
    baseUrl: 'http://127.0.0.1:8000',
  });

  expect(fetchSpy).toHaveBeenCalledWith(
    'http://127.0.0.1:8000/api/v1/auth/login',
    expect.objectContaining({
      method: 'POST',
      headers: expect.objectContaining({ 'X-Client-Type': 'mobile' }),
    }),
  );
  expect(mockStore['auth-session-v1']).toMatch(/^CNENC1:/);
  expect(session.user.fullName).toBe('Alex Rivera');
  expect(session.user.unitCallSign).toBe('Medic 12');

  const profile = await loadProfile();
  expect(profile.clinicianName).toBe('Alex Rivera');
  expect(profile.unitCallSign).toBe('Medic 12');
});

test('signupWithServer handles active creation and pending approval cleanly', async () => {
  const fetchSpy = jest.fn().mockResolvedValueOnce({
    ok: true,
    status: 201,
    json: async () => ({
      status: 'pending_approval',
      message: 'Awaiting Chief Doctor approval.',
      user: { id: 'u-99', email: 'new@ems.local', status: 'pending_approval' },
    }),
  });
  (globalThis as { fetch?: unknown }).fetch = fetchSpy;

  const res = await signupWithServer({
    fullName: 'Sam Lee',
    unitCallSign: 'Medic 7',
    email: 'new@ems.local',
    password: 'StrongPassword123!',
    confirmPassword: 'StrongPassword123!',
    baseUrl: 'http://10.0.2.2:8000',
  });
  expect(res.session).toBeNull();
  expect(res.pendingApproval).toBe(true);
  expect(res.message).toContain('approval');
  expect(mapAuthErrorMessage(401, 'Invalid email or password', 'login')).toContain(
    'Incorrect email or password',
  );
  expect(mapAuthErrorMessage(403, 'Account is pending approval', 'login')).toContain(
    'pending approval',
  );
});

test('syncServerQueue attaches Bearer token, preserves #v2 encounterId, refreshes on 401, and never drops pending on expired auth', async () => {
  await saveServerEndpoint('');
  await saveServerBaseUrl('http://10.0.2.2:8000');
  await saveAuthSession(sampleSession);
  await enqueueServerJson({
    id: 'LOC-100',
    title: 'Amended note',
    payload: sampleNote,
  });

  const fetchSpy = jest.fn();
  (globalThis as { fetch?: unknown }).fetch = fetchSpy;

  // First sync attempt: ingest returns 401, refresh succeeds, retry succeeds!
  fetchSpy
    .mockResolvedValueOnce({ ok: false, status: 401, json: async () => ({}) })
    .mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({
        access_token: 'jwt-refreshed-2',
        refresh_token: 'refresh-token-2',
        expires_in: 900,
        user: {
          id: 'usr-1',
          full_name: 'Alex Rivera',
          email: 'alex@ems.local',
          role: 'PARAMEDIC',
          is_active: true,
          staff_profile: { unit_call_sign: 'Medic 12' },
        },
      }),
    })
    .mockResolvedValueOnce({
      ok: true,
      status: 201,
      json: async () => ({
        status: 'success',
        saved: true,
        encounter_id: 'LOC-100#v2',
        encounterId: 'LOC-100#v2',
      }),
    });

  const okRes = await syncServerQueue();
  expect(okRes.confirmed).toBe(1);
  expect(okRes.state.pending).toHaveLength(0);

  const retryInit = fetchSpy.mock.calls[2][1] as {
    headers: Record<string, string>;
    body: string;
  };
  expect(fetchSpy.mock.calls[2][0]).toBe('http://10.0.2.2:8000/api/v1/records/ingest');
  expect(retryInit.headers.Authorization).toBe('Bearer jwt-refreshed-2');
  expect(retryInit.headers['Idempotency-Key']).toBe('LOC-100#v2');
  const parsedBody = JSON.parse(retryInit.body) as Record<string, unknown>;
  expect(parsedBody.encounterId).toBe('LOC-100#v2');
  expect(parsedBody.id).toBeUndefined();

  // Second record: both ingest and refresh return 401 -> pending record MUST remain!
  await enqueueServerJson({
    id: 'LOC-200',
    title: 'Offline patient',
    payload: { resourceType: 'Bundle', encounterId: 'LOC-200', auditHash: 'h2', entry: [] },
  });
  fetchSpy
    .mockResolvedValueOnce({ ok: false, status: 401, json: async () => ({}) })
    .mockResolvedValueOnce({ ok: false, status: 401, json: async () => ({}) });

  const expiredRes = await syncServerQueue();
  expect(expiredRes.authExpired).toBe(true);
  expect(expiredRes.confirmed).toBe(0);
  const queueAfter = await loadServerQueueState();
  expect(queueAfter.pending).toHaveLength(1);
  expect(queueAfter.pending[0].id).toBe('LOC-200');
  const sessionAfter = await loadAuthSession();
  expect(sessionAfter?.authExpired).toBe(true);
  expect(sessionAfter?.user.email).toBe('alex@ems.local');
});

test('ProfileScreen warns before signing out when unsynced records exist', async () => {
  const alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
  const onSignOut = jest.fn();

  let tree: ReactTestRenderer.ReactTestRenderer | undefined;
  await ReactTestRenderer.act(async () => {
    tree = ReactTestRenderer.create(
      <ProfileScreen
        authSession={sampleSession}
        queueState={{
          pending: [
            {
              id: 'LOC-1',
              title: 'Pending handover',
              payload: sampleNote,
              queuedAt: new Date().toISOString(),
              status: 'pending',
              sentAt: null,
              attempts: 0,
              lastAttemptAt: null,
              lastError: null,
            },
          ],
          sent: [],
          sentCount: 0,
          lastSyncedAt: null,
        }}
        pendingDraftCount={1}
        serverBaseUrl="http://10.0.2.2:8000"
        isOnline={false}
        syncing={false}
        onSyncNow={jest.fn()}
        onSaveServerBaseUrl={jest.fn()}
        onRequestSignIn={jest.fn()}
        onSignOut={onSignOut}
        onStatusRefresh={async () => {}}
      />,
    );
  });

  const signOutButton = tree!.root.findByProps({ testID: 'profile-sign-out-button' });
  await ReactTestRenderer.act(async () => {
    signOutButton.props.onPress();
  });

  expect(alertSpy).toHaveBeenCalledWith(
    'Unsynced records waiting',
    expect.stringContaining('2 records are still waiting'),
    expect.any(Array),
  );
  expect(onSignOut).not.toHaveBeenCalled();

  await ReactTestRenderer.act(async () => {
    tree?.unmount();
  });
});
