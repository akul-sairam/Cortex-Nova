# Switching Cortex Nova Android to the Live Hospital Server

The Android app currently runs in **stub/mock mode** (`SYNC_MODE = 'mock'`) so you can test the passwordless Sign Up → Approval flow and offline JSON outbox without waiting for the server.

## 1. Single File Switch

Edit [src/sync/hospitalConfig.ts](src/sync/hospitalConfig.ts):

```ts
export const SYNC_MODE: SyncMode = 'live'; // was 'mock'
export const DEFAULT_SERVER_API_BASE_URL = 'https://<your-deployed-domain>/api/v1';
```

For local dev testing, keep `DEFAULT_SERVER_API_BASE_URL = 'http://10.0.2.2:8000/api/v1'` (Android Emulator), or switch in the app's collapsed **Server Settings** (`Emulator`, `USB`, or `Custom`).

## 2. Target REST Contract (Already Implemented in `LiveHospitalClient`)

All calls go through [src/sync/hospitalClient.ts](src/sync/hospitalClient.ts) over HTTP/HTTPS JSON REST APIs:

| Endpoint | Method | Auth / Headers | Body / Notes |
| --- | --- | --- | --- |
| `/paramedics/signup` | `POST` | `Content-Type: application/json` | `{ name, email, hospital, device_id }` → `{ request_id, claim_secret, status: "PENDING" }` |
| `/paramedics/status` | `POST` | `Content-Type: application/json` | `{ request_id, claim_secret }` → `PENDING \| REJECTED \| REVOKED \| APPROVED (+ access_token)` |
| `/paramedics/me` | `GET` | `Authorization: Bearer <access_token>` | Used when online to detect revocation; offline keeps the app unlocked |
| `/records/ingest` | `POST` | `Authorization: Bearer <access_token>`, `Idempotency-Key: <sha256>` | Immutable `ClinicalNote` JSON (`resourceType`, `encounterId`, `auditHash`, optional fields). Handles `201`, `200`, `401/403`, `409` (`#vN` amendment), `422`, and `5xx`/timeout backoff |

## 3. Native Android `WorkManager` Hookup (1-Step Background Sync)

The sync runner [runBackgroundSyncFlush()](src/sync/syncOutbox.ts) is headless (no React state dependencies), single-flight, and recovers stale `SENDING` leases (> 2 minutes):

1. Register a React Native Headless JS task (`AppRegistry.registerHeadlessTask('CortexNovaSyncTask', () => () => runBackgroundSyncFlush({ isOnline: true }))`) in `index.js`.
2. Schedule a `PeriodicWorkRequest` / `OneTimeWorkRequest` with `NetworkType.CONNECTED` in Android `WorkManager` (`HeadlessJsTaskService`) to invoke `CortexNovaSyncTask` whenever connectivity returns.

## 4. Network Security Check

- `android/app/src/main/AndroidManifest.xml` keeps `INTERNET` and `ACCESS_NETWORK_STATE`.
- `android/app/src/main/res/xml/network_security_config.xml` defaults production to **HTTPS-only**, allowing cleartext HTTP only for `10.0.2.2`, `127.0.0.1`, and `localhost` (`debug` overlay permits LAN dev IPs).
