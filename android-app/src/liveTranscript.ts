export type LiveStreamStatus =
  | 'idle'
  | 'connecting'
  | 'listening'
  | 'fallback'
  | 'finalizing';

export const LIVE_STATUS_LABELS: Record<LiveStreamStatus, string> = {
  idle: '',
  connecting: 'Connecting...',
  listening: 'Listening (Offline Live)',
  fallback: 'Fallback Mode',
  finalizing: 'Finalizing...',
};

export interface ActivePartialSegment {
  segmentId: number;
  text: string;
}

export interface LiveTranscriptParts {
  confirmedText: string;
  partialTail: string;
  combinedText: string;
}

/**
 * Combines optional pre-existing typed prefix text, ordered committed `final`
 * segments, and the active unconfirmed `partial` tail without duplicate flicker.
 */
export function computeLiveTranscriptParts(
  prefixText: string,
  committedBySegment: ReadonlyMap<number, string>,
  activePartial: ActivePartialSegment | null,
  overrideFinalSpeech?: string,
): LiveTranscriptParts {
  const cleanPrefix = prefixText.trim();
  const orderedFinals = Array.from(committedBySegment.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([, txt]) => txt.trim())
    .filter(Boolean)
    .join(' ')
    .trim();

  const speechConfirmed =
    overrideFinalSpeech !== undefined ? overrideFinalSpeech.trim() : orderedFinals;
  const confirmedText = [cleanPrefix, speechConfirmed].filter(Boolean).join(' ').trim();

  const hasActivePartial =
    overrideFinalSpeech === undefined &&
    activePartial !== null &&
    Boolean(activePartial.text.trim()) &&
    !committedBySegment.has(activePartial.segmentId);

  const partialTail = hasActivePartial && activePartial ? activePartial.text.trim() : '';
  const combinedText = [confirmedText, partialTail].filter(Boolean).join(' ').trim();

  return {
    confirmedText,
    partialTail,
    combinedText,
  };
}
