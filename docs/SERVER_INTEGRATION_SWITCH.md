# Cortex Nova Android — Live Vercel Server Connection

The Android app is now connected to the live Vercel Hospital Portal by default (`SYNC_MODE = 'live'`).

## Current Configuration ([src/core/config/hospitalConfig.ts](../src/core/config/hospitalConfig.ts))

```ts
export const SYNC_MODE: SyncMode = 'live';
export const DEFAULT_SERVER_API_BASE_URL =
  'https://cortex-nova-hospital-portal-mu.vercel.app/api/v1';
```

To switch environments inside the app, expand **Advanced** on the Sign Up screen or **Profile** screen (`Default`, `Emulator`, `USB`, custom URL, or **Reset to Default**).

## Live Routes Confirmed on Vercel

| Endpoint | Method | Auth / Headers | Notes |
| --- | --- | --- | --- |
| `/api/v1/health` | `GET` | — | `200 OK` (`cortex-nova-hospital-api`) |
| `/api/v1/ready` | `GET` | — | `200 OK` (`database: "connected"`) |
| `/api/v1/paramedics/signup` | `POST` | `Content-Type`, `Accept: application/json` | Required body fields: `name`, `email`, `hospital` (plus `device_id`). Returns `request_id`, `claim_secret`, `status: "PENDING"` |
| `/api/v1/paramedics/status` | `POST` | `Content-Type`, `Accept: application/json` | Required body fields: `request_id`, `claim_secret`. Handles `PENDING`, `REJECTED` (`rejection_reason`), `REVOKED`, `APPROVED` (one-time `access_token` or `token_already_claimed: true`) |
| `/api/v1/paramedics/me` | `GET` | `Authorization: Bearer <access_token>` | `401` when missing/invalid/revoked; offline/timeout/`5xx` keeps app unlocked |
| `/api/v1/records/ingest` | `POST` | `Authorization: Bearer <access_token>`, `Idempotency-Key` | Immutable `ClinicalNote` JSON (`resourceType`, `encounterId`, `auditHash`, optional fields). Handles `201`, `200` replay, `401/403`, `409` (`#vN` amendment), `422`, `429`/`5xx`/timeout backoff |

## Timeouts & Security

- HTTP request timeout: **20,000 ms** (resilient to Vercel Python cold starts).
- `android/app/src/main/AndroidManifest.xml` declares `INTERNET` and `ACCESS_NETWORK_STATE`; `release/AndroidManifest.xml` preserves both.
- `android/app/src/main/res/xml/network_security_config.xml` requires system-trusted **HTTPS** for production (`*.vercel.app`) and permits cleartext HTTP only for `10.0.2.2`, `127.0.0.1`, and `localhost` (debug overlay permits LAN dev IPs).

## Native Android `WorkManager` Hookup (Optional Background Trigger)

`runBackgroundSyncFlush()` in [src/features/sync/services/syncOutbox.ts](../src/features/sync/services/syncOutbox.ts) is headless, single-flight, and lease-recovering (`> 2 min`):
1. Register `AppRegistry.registerHeadlessTask('CortexNovaSyncTask', () => () => runBackgroundSyncFlush({ isOnline: true }))` in `index.js`.
2. Schedule a `NetworkType.CONNECTED` `WorkManager` worker invoking `CortexNovaSyncTask`.
