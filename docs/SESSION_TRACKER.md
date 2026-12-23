# Cortex Nova — Session Implementation Tracker

> [!NOTE]
> Historical session log (`2026-12-21`). The offline reminder cutoff is now `OFFLINE_REMINDER_CUTOFF_MS = 3 * 60 * 60_000` (3 hours) in `src/features/sync/utils/offlineReminder.ts`, driven from `src/app/App.tsx`.

Date: `2026-12-21`

## Offline Push / Local Notification Feature
> Note: Release APKs strip `INTERNET` for zero-network privacy, so this uses an on-device **local Android notification** (`NotificationCompat` + `POST_NOTIFICATIONS`) rather than FCM/remote push.
> Testing threshold: **`60_000 ms` (1 minute)** — defined as `OFFLINE_ALERT_THRESHOLD_MS` in `field-to-record-android-main/src/components/TopStatusHeader.tsx` (increase later once testing is done).

| Status | Task | Files |
| --- | --- | --- |
| [x] | Add `POST_NOTIFICATIONS` permission for Android 13+ | `field-to-record-android-main/android/app/src/main/AndroidManifest.xml` |
| [x] | Add `OfflineNotificationHelper` (`NotificationChannel`, `NotificationCompat`, tap-to-open `MainActivity`, cancel helper) | `field-to-record-android-main/android/app/src/main/java/com/fieldtorecord/pdf/OfflineNotificationHelper.kt` |
| [x] | Expose `showOfflineNotification` & `cancelOfflineNotification` `@ReactMethod`s | `field-to-record-android-main/android/app/src/main/java/com/fieldtorecord/pdf/PdfExportModule.kt` |
| [x] | Add typed JS bridge wrappers | `field-to-record-android-main/src/native/PdfExport.ts` |
| [x] | Wire runtime permission request, 1-min offline timer, dedupe flag, and reconnect auto-cancel | `field-to-record-android-main/src/components/TopStatusHeader.tsx` |
| [x] | Verify TypeScript (`tsc --noEmit`), ESLint, and Jest suite (4/4 suites, 27/27 passed) | `field-to-record-android-main/` |
| [ ] | Rebuild & install debug APK to test notification on phone | pending user confirmation to rebuild |
