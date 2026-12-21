import { enqueueServerJson } from './serverQueue';
import { replaceLocalDraft, rootEncounterId, saveHistoryItem } from './storage';
import type { ClinicalNote, HistoryItem } from './types';

export type JsonFanOutOptions = {
  note: ClinicalNote;
  title: string;
  transcript: string;
  status: HistoryItem['status'];
  previousId?: string;
  audioPath?: string;
  audioSha256?: string;
};

/**
 * Single fan-out point after a transcript is converted into structured JSON:
 *   speech -> transcript -> JSON ┬-> History / PDF module (stable root ID)
 *                                └-> Server Queue module (same stable root ID)
 */
export async function dispatchGeneratedJson(options: JsonFanOutOptions): Promise<{
  recordId: string;
  rootId: string;
}> {
  const {
    note,
    title,
    transcript,
    status,
    previousId,
    audioPath,
    audioSha256,
  } = options;
  const recordId = (note.encounterId || previousId || '').trim() || `LOC-${Date.now()}`;
  const rootId = rootEncounterId(recordId);
  const enrichedNote: ClinicalNote = {
    ...note,
    encounterId: recordId,
    audioPath: note.audioPath ?? audioPath,
    audioSha256: note.audioSha256 ?? audioSha256,
  };
  const historyItem: HistoryItem = {
    id: recordId,
    title,
    time: enrichedNote.timestamp || new Date().toISOString(),
    status,
    transcript: enrichedNote.transcript || transcript,
    audioPath: enrichedNote.audioPath,
    audioSha256: enrichedNote.audioSha256,
    note: enrichedNote,
  };

  if (previousId) {
    await replaceLocalDraft(previousId, historyItem);
  } else {
    await saveHistoryItem(historyItem);
  }

  await enqueueServerJson({
    id: rootId,
    title,
    payload: enrichedNote,
  }).catch(() => {});

  return { recordId, rootId };
}
