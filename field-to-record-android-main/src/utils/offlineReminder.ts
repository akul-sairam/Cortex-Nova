// Threshold: 3 hours offline.
export const OFFLINE_REMINDER_CUTOFF_MS = 3 * 60 * 60_000;

export const OFFLINE_REMINDER_MESSAGE =
  'Please connect to the internet to send records to the server.';

export const LAST_ONLINE_STORAGE_KEY = 'last-online-at-v1';

export type OfflineReminderCheck = {
  isOnline: boolean | null;
  lastConnectedTime: number | null;
  nowMs: number;
  unsentCount: number;
  cutoffMs?: number;
  alreadyNotified: boolean;
};

export function getOfflineDurationMs(
  lastConnectedTime: number | null,
  nowMs: number,
): number {
  if (
    lastConnectedTime === null ||
    !Number.isFinite(lastConnectedTime) ||
    lastConnectedTime <= 0
  ) {
    return 0;
  }
  return Math.max(0, nowMs - lastConnectedTime);
}

export function shouldSendOfflineReminder({
  isOnline,
  lastConnectedTime,
  nowMs,
  unsentCount,
  cutoffMs = OFFLINE_REMINDER_CUTOFF_MS,
  alreadyNotified,
}: OfflineReminderCheck): boolean {
  if (isOnline !== false || alreadyNotified || unsentCount <= 0) {
    return false;
  }
  if (
    lastConnectedTime === null ||
    !Number.isFinite(lastConnectedTime) ||
    lastConnectedTime <= 0
  ) {
    return false;
  }
  return nowMs - lastConnectedTime > cutoffMs;
}
