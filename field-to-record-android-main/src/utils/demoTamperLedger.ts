import type { LedgerVerifyResult } from '../types';
import { sha256Hex } from './sha256';

const GENESIS_HASH = '0'.repeat(64);

export type DemoBlock = {
  id: number;
  encounterId: string;
  timestamp: string;
  unit: string;
  clinician: string;
  title: string;
  transcript: string;
  doseSummary: string;
  payloadHash: string;
  previousHash: string;
  blockHash: string;
};

function hashBlock(block: Omit<DemoBlock, 'id' | 'blockHash'>): string {
  return sha256Hex(
    JSON.stringify([
      'v2',
      block.encounterId,
      block.timestamp,
      block.unit,
      block.clinician,
      block.title,
      block.transcript,
      block.payloadHash,
      block.previousHash,
    ]),
  );
}

/**
 * Isolated in-memory 3-block SHA-256 chain for live judge demonstrations.
 * Never reads or writes real clinical records in AsyncStorage.
 */
export function createDemoChain(): DemoBlock[] {
  const seeds = [
    {
      encounterId: 'DEMO-101',
      timestamp: '2026-12-20T09:10:00Z',
      unit: 'Medic 7',
      clinician: 'A. Rivera',
      title: 'paracetamol 650 mg ORAL',
      transcript: 'Administered Calpol 650 PO for fever.',
      doseSummary: 'paracetamol 650 mg',
    },
    {
      encounterId: 'DEMO-102',
      timestamp: '2026-12-20T09:24:00Z',
      unit: 'Medic 7',
      clinician: 'A. Rivera',
      title: 'morphine 4 mg IV',
      transcript: 'Administered morphine 4 mg IV for severe chest pain.',
      doseSummary: 'morphine 4 mg',
    },
    {
      encounterId: 'DEMO-103',
      timestamp: '2026-12-20T09:38:00Z',
      unit: 'Medic 7',
      clinician: 'A. Rivera',
      title: 'aspirin 325 mg ORAL',
      transcript: 'Given Ecosprin 325 PO, patient alert.',
      doseSummary: 'aspirin 325 mg',
    },
  ];

  const blocks: DemoBlock[] = [];
  let prev = GENESIS_HASH;
  seeds.forEach((seed, idx) => {
    const payloadHash = sha256Hex(JSON.stringify({ doseSummary: seed.doseSummary, title: seed.title }));
    const blockHash = hashBlock({
      ...seed,
      payloadHash,
      previousHash: prev,
    });
    blocks.push({
      id: idx + 1,
      ...seed,
      payloadHash,
      previousHash: prev,
      blockHash,
    });
    prev = blockHash;
  });
  return blocks;
}

export function tamperDemoChainDose(blocks: DemoBlock[]): DemoBlock[] {
  return blocks.map(block =>
    block.id === 2
      ? {
          ...block,
          title: 'morphine 40 mg IV',
          doseSummary: 'morphine 40 mg',
          transcript: 'Administered morphine 40 mg IV for severe chest pain.',
        }
      : block,
  );
}

export function verifyDemoChain(blocks: DemoBlock[]): LedgerVerifyResult {
  if (blocks.length === 0) {
    return { valid: true, block_count: 0, head_hash: GENESIS_HASH, invalid_blocks: [], reasons: [] };
  }
  let expectedPrev = GENESIS_HASH;
  const invalidBlocks: number[] = [];
  const reasons: string[] = [];

  for (const block of blocks) {
    const recomputedPayload = sha256Hex(
      JSON.stringify({ doseSummary: block.doseSummary, title: block.title }),
    );
    const recomputedBlock = hashBlock({
      encounterId: block.encounterId,
      timestamp: block.timestamp,
      unit: block.unit,
      clinician: block.clinician,
      title: block.title,
      transcript: block.transcript,
      doseSummary: block.doseSummary,
      payloadHash: recomputedPayload,
      previousHash: block.previousHash,
    });
    if (block.previousHash !== expectedPrev) {
      invalidBlocks.push(block.id);
      reasons.push(`Broken chain link at demo block #${block.id}`);
    } else if (recomputedPayload !== block.payloadHash) {
      invalidBlocks.push(block.id);
      reasons.push(`Dose payload tampered at demo block #${block.id} (${block.encounterId})`);
    } else if (recomputedBlock !== block.blockHash) {
      invalidBlocks.push(block.id);
      reasons.push(`Block hash mismatch at demo block #${block.id}`);
    }
    expectedPrev = block.blockHash;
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
