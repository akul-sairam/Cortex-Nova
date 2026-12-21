// Development cutoff: 40 seconds offline. Increase for production field use.
export const OFFLINE_REMINDER_CUTOFF_MS = 40_000;

export const LAST_ONLINE_STORAGE_KEY = 'last-online-at-v1';

export type OfflineReminderCheck = {
  isOnline: boolean | null;
  lastOnlineAt: number | null;
  nowMs: number;
  cutoffMs?: number;
  alreadyNotified: boolean;
};

export function getOfflineDurationMs(
  lastOnlineAt: number | null,
  nowMs: number,
): number {
  if (lastOnlineAt === null || !Number.isFinite(lastOnlineAt) || lastOnlineAt <= 0) {
    return 0;
  }
  return Math.max(0, nowMs - lastOnlineAt);
}

export function shouldSendOfflineReminder({
  isOnline,
  lastOnlineAt,
  nowMs,
  cutoffMs = OFFLINE_REMINDER_CUTOFF_MS,
  alreadyNotified,
}: OfflineReminderCheck): boolean {
  if (isOnline !== false || alreadyNotified) {
    return false;
  }
  const durationMs = getOfflineDurationMs(lastOnlineAt, nowMs);
  return durationMs > cutoffMs;
}
