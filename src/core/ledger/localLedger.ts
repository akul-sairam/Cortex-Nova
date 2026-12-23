import type { ClinicalNote, LedgerVerifyResult } from '../types/types';
import { secureGetItem, secureRemoveItem, secureSetItem } from '../crypto/secureStorage';
import { canonicalJson, sha256Hex } from '../crypto/sha256';

const LOCAL_LEDGER_KEY = 'local-ledger-blocks-v1';
const GENESIS_HASH = '0'.repeat(64);

export type LocalLedgerBlock = {
  id: number;
  encounterId: string;
  timestamp: string;
  unit: string;
  clinician: string;
  title: string;
  transcript: string;
  payloadJson: string;
  payloadHash: string;
  previousHash: string;
  blockHash: string;
};

function computeLocalBlockHash(block: {
  encounterId: string;
  timestamp: string;
  unit: string;
  clinician: string;
  title: string;
  transcript: string;
  payloadHash: string;
  previousHash: string;
}): string {
  // Canonical JSON array v2 format matching edge_server/ledger.py.
  const material = JSON.stringify([
    'v2',
    block.encounterId,
    block.timestamp,
    block.unit,
    block.clinician,
    block.title,
    block.transcript,
    block.payloadHash,
    block.previousHash,
  ]);
  return sha256Hex(material);
}

async function readBlocks(): Promise<LocalLedgerBlock[]> {
  try {
    const raw = await secureGetItem(LOCAL_LEDGER_KEY);
    if (!raw) {
      return [];
    }
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as LocalLedgerBlock[]) : [];
  } catch {
    return [];
  }
}

async function writeBlocks(blocks: LocalLedgerBlock[]): Promise<void> {
  await secureSetItem(LOCAL_LEDGER_KEY, JSON.stringify(blocks));
}

export async function sealLocalRecord(note: ClinicalNote): Promise<{
  block: LocalLedgerBlock;
  sealedNote: ClinicalNote;
}> {
  const blocks = await readBlocks();
  const encounterId = (note.encounterId || '').trim() || `LOC-${Date.now()}`;
  const unit = (note.unit || 'Medic 1').trim() || 'Medic 1';
  const clinician = (note.clinician || 'Field Paramedic').trim() || 'Field Paramedic';
  const title = (note.title || 'Clinical handover note').trim();
  const transcript = (note.transcript || '').trim();
  const timestamp = note.timestamp || new Date().toISOString();

  const corePayload: ClinicalNote = {
    ...note,
    encounterId,
    unit,
    clinician,
    title,
    transcript,
    timestamp,
    sealScope: 'local',
    auditHash: '',
    payloadHash: undefined,
    previousHash: undefined,
    pdfDocument: undefined,
  };
  const payloadJson = canonicalJson(corePayload);
  const payloadHash = sha256Hex(payloadJson);

  const existing = blocks.find(b => b.encounterId === encounterId);
  if (existing) {
    if (existing.payloadHash === payloadHash) {
      return {
        block: existing,
        sealedNote: {
          ...corePayload,
          auditHash: existing.blockHash,
          payloadHash: existing.payloadHash,
          previousHash: existing.previousHash,
          sealScope: 'local',
        },
      };
    }
    throw new Error(`Local encounter '${encounterId}' already exists with different content; create an amendment instead.`);
  }

  const previousHash = blocks.length > 0 ? blocks[blocks.length - 1].blockHash : GENESIS_HASH;
  const blockHash = computeLocalBlockHash({
    encounterId,
    timestamp,
    unit,
    clinician,
    title,
    transcript,
    payloadHash,
    previousHash,
  });

  const block: LocalLedgerBlock = {
    id: blocks.length + 1,
    encounterId,
    timestamp,
    unit,
    clinician,
    title,
    transcript,
    payloadJson,
    payloadHash,
    previousHash,
    blockHash,
  };

  blocks.push(block);
  await writeBlocks(blocks);

  return {
    block,
    sealedNote: {
      ...corePayload,
      auditHash: block.blockHash,
      payloadHash: block.payloadHash,
      previousHash: block.previousHash,
      sealScope: 'local',
    },
  };
}

export async function nextLocalAmendmentId(baseEncounterId: string): Promise<string> {
  const rootId = baseEncounterId.split('#v')[0];
  const blocks = await readBlocks();
  let maxVersion = 1;
  for (const b of blocks) {
    if (b.encounterId.startsWith(`${rootId}#v`)) {
      const parsed = Number(b.encounterId.slice(`${rootId}#v`.length));
      if (Number.isInteger(parsed) && parsed > maxVersion) {
        maxVersion = parsed;
      }
    }
  }
  return `${rootId}#v${maxVersion + 1}`;
}

export async function amendLocalRecord(
  baseEncounterId: string,
  amendedNote: ClinicalNote,
): Promise<ClinicalNote> {
  const newId = await nextLocalAmendmentId(baseEncounterId);
  const { sealedNote } = await sealLocalRecord({
    ...amendedNote,
    encounterId: newId,
    supersedes: baseEncounterId,
    timestamp: new Date().toISOString(),
    sealScope: 'local',
  });
  return sealedNote;
}

export async function verifyLocalLedger(): Promise<LedgerVerifyResult> {
  const blocks = await readBlocks();
  if (blocks.length === 0) {
    return { valid: true, block_count: 0, head_hash: GENESIS_HASH, invalid_blocks: [], reasons: [] };
  }

  let expectedPrev = GENESIS_HASH;
  const invalidBlocks: number[] = [];
  const reasons: string[] = [];

  for (const b of blocks) {
    const recomputedPayloadHash = sha256Hex(b.payloadJson);
    const recomputedBlockHash = computeLocalBlockHash({
      encounterId: b.encounterId,
      timestamp: b.timestamp,
      unit: b.unit,
      clinician: b.clinician,
      title: b.title,
      transcript: b.transcript,
      payloadHash: recomputedPayloadHash,
      previousHash: b.previousHash,
    });

    if (b.previousHash !== expectedPrev) {
      invalidBlocks.push(b.id);
      reasons.push(`Broken chain link on local block ${b.id}`);
    } else if (recomputedPayloadHash !== b.payloadHash) {
      invalidBlocks.push(b.id);
      reasons.push(`Payload hash mismatch on local block ${b.id}`);
    } else if (recomputedBlockHash !== b.blockHash) {
      invalidBlocks.push(b.id);
      reasons.push(`Block hash mismatch on local block ${b.id}`);
    } else {
      try {
        const parsed = JSON.parse(b.payloadJson) as { transcript?: string };
        if (typeof parsed.transcript === 'string' && parsed.transcript !== b.transcript) {
          invalidBlocks.push(b.id);
          reasons.push(`Transcript mismatch on local block ${b.id}`);
        }
      } catch {
        invalidBlocks.push(b.id);
        reasons.push(`Corrupt JSON payload on local block ${b.id}`);
      }
    }
    expectedPrev = b.blockHash;
  }

  return {
    valid: invalidBlocks.length === 0,
    block_count: blocks.length,
    head_hash: blocks[blocks.length - 1].blockHash,
    invalid_block_id: invalidBlocks[0] ?? null,
    invalid_blocks: invalidBlocks,
    reason: reasons[0] ?? null,
    reasons,
  };
}

export async function verifyLocalBlock(encounterId: string): Promise<boolean | null> {
  const blocks = await readBlocks();
  if (!blocks.some(b => b.encounterId === encounterId)) {
    return null;
  }
  const result = await verifyLocalLedger();
  return result.valid;
}

export async function clearLocalLedger(): Promise<void> {
  await secureRemoveItem(LOCAL_LEDGER_KEY);
}
