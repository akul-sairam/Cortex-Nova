/* eslint-disable no-bitwise */
import type { ClinicalNote } from '../../../core/types/types';

/**
 * Pure TypeScript ISO/IEC 18004 QR Code encoder (Versions 1–10, Byte mode, EC Level L).
 * Zero external dependencies, zero network calls — renders crisp scannable matrices offline.
 */

type VersionSpec = {
  version: number;
  size: number;
  ecPerBlock: number;
  blocks: number[]; // data codeword count per block
  alignment: number[];
};

const VERSION_SPECS: VersionSpec[] = [
  { version: 1, size: 21, ecPerBlock: 7, blocks: [19], alignment: [] },
  { version: 2, size: 25, ecPerBlock: 10, blocks: [34], alignment: [6, 18] },
  { version: 3, size: 29, ecPerBlock: 15, blocks: [55], alignment: [6, 22] },
  { version: 4, size: 33, ecPerBlock: 20, blocks: [80], alignment: [6, 26] },
  { version: 5, size: 37, ecPerBlock: 26, blocks: [108], alignment: [6, 30] },
  { version: 6, size: 41, ecPerBlock: 18, blocks: [68, 68], alignment: [6, 34] },
  { version: 7, size: 45, ecPerBlock: 20, blocks: [78, 78], alignment: [6, 22, 38] },
  { version: 8, size: 49, ecPerBlock: 24, blocks: [97, 97], alignment: [6, 24, 42] },
  { version: 9, size: 53, ecPerBlock: 30, blocks: [116, 116], alignment: [6, 26, 46] },
  { version: 10, size: 57, ecPerBlock: 18, blocks: [68, 68, 69, 69], alignment: [6, 28, 50] },
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) {
      x ^= 0x11d;
    }
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(ecLen: number): number[] {
  let poly = [1];
  for (let i = 0; i < ecLen; i++) {
    const next = new Array<number>(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEc(data: number[], ecLen: number): number[] {
  const gen = rsGeneratorPoly(ecLen);
  const msg = new Array<number>(data.length + ecLen).fill(0);
  for (let i = 0; i < data.length; i++) {
    msg[i] = data[i];
  }
  for (let i = 0; i < data.length; i++) {
    const coef = msg[i];
    if (coef !== 0) {
      for (let j = 1; j < gen.length; j++) {
        msg[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return msg.slice(data.length);
}

function utf8Bytes(text: string): number[] {
  const bytes: number[] = [];
  for (let i = 0; i < text.length; i++) {
    let code = text.charCodeAt(i);
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(++i);
      code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    } else {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
  }
  return bytes;
}

export function computeFormatBitsEcL(mask: number): number {
  const data = (1 << 3) | (mask & 7); // EC level L = 01
  let d = data << 10;
  const poly = 0x537;
  for (let i = 14; i >= 10; i--) {
    if ((d >> i) & 1) {
      d ^= poly << (i - 10);
    }
  }
  return ((data << 10) | d) ^ 0x5412;
}

export function computeVersionBits(version: number): number {
  let d = version << 12;
  const poly = 0x1f25;
  for (let i = 17; i >= 12; i--) {
    if ((d >> i) & 1) {
      d ^= poly << (i - 12);
    }
  }
  return (version << 12) | d;
}

function buildCodewords(bytes: number[], spec: VersionSpec): number[] {
  const countBits = spec.version <= 9 ? 8 : 16;
  const totalData = spec.blocks.reduce((a, b) => a + b, 0);
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) {
      bits.push((val >> i) & 1);
    }
  };
  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, countBits);
  for (const b of bytes) {
    pushBits(b, 8);
  }
  const maxBits = totalData * 8;
  const terminator = Math.min(4, maxBits - bits.length);
  pushBits(0, terminator);
  while (bits.length % 8 !== 0) {
    bits.push(0);
  }
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0;
    for (let j = 0; j < 8; j++) {
      v = (v << 1) | bits[i + j];
    }
    data.push(v);
  }
  let padToggle = 0;
  while (data.length < totalData) {
    data.push(padToggle === 0 ? 0xec : 0x11);
    padToggle ^= 1;
  }

  const dataBlocks: number[][] = [];
  const ecBlocks: number[][] = [];
  let offset = 0;
  for (const bLen of spec.blocks) {
    const slice = data.slice(offset, offset + bLen);
    offset += bLen;
    dataBlocks.push(slice);
    ecBlocks.push(rsComputeEc(slice, spec.ecPerBlock));
  }

  const interleaved: number[] = [];
  const maxDataLen = Math.max(...spec.blocks);
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) interleaved.push(blk[i]);
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i++) {
    for (const ec of ecBlocks) {
      interleaved.push(ec[i]);
    }
  }
  return interleaved;
}

function maskBit(mask: number, r: number, c: number): boolean {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
  }
}

function penaltyScore(grid: boolean[][]): number {
  const n = grid.length;
  let score = 0;
  // Rule 1: runs of 5+
  for (let r = 0; r < n; r++) {
    let run = 1;
    for (let c = 1; c < n; c++) {
      if (grid[r][c] === grid[r][c - 1]) {
        run++;
      } else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) score += 3 + (run - 5);
  }
  for (let c = 0; c < n; c++) {
    let run = 1;
    for (let r = 1; r < n; r++) {
      if (grid[r][c] === grid[r - 1][c]) {
        run++;
      } else {
        if (run >= 5) score += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) score += 3 + (run - 5);
  }
  // Rule 2: 2x2 blocks
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = grid[r][c];
      if (grid[r][c + 1] === v && grid[r + 1][c] === v && grid[r + 1][c + 1] === v) {
        score += 3;
      }
    }
  }
  // Rule 4: dark ratio balance
  let dark = 0;
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (grid[r][c]) dark++;
    }
  }
  const pct = Math.floor((dark * 100) / (n * n));
  const dist = Math.min(Math.abs(pct - 50), Math.abs(Math.floor(pct / 5) * 5 - 50));
  score += Math.floor(dist / 5) * 10;
  return score;
}

function buildBaseMatrix(spec: VersionSpec): {
  modules: boolean[][];
  isFunction: boolean[][];
} {
  const n = spec.size;
  const modules = Array.from({ length: n }, () => new Array<boolean>(n).fill(false));
  const isFunction = Array.from({ length: n }, () => new Array<boolean>(n).fill(false));

  const setFunc = (r: number, c: number, val: boolean) => {
    if (r >= 0 && r < n && c >= 0 && c < n) {
      modules[r][c] = val;
      isFunction[r][c] = true;
    }
  };

  const drawFinder = (top: number, left: number) => {
    for (let dy = -1; dy <= 7; dy++) {
      for (let dx = -1; dx <= 7; dx++) {
        const inBorder = dy === -1 || dy === 7 || dx === -1 || dx === 7;
        const onOuter = dy === 0 || dy === 6 || dx === 0 || dx === 6;
        const inCenter = dy >= 2 && dy <= 4 && dx >= 2 && dx <= 4;
        setFunc(top + dy, left + dx, !inBorder && (onOuter || inCenter));
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, n - 7);
  drawFinder(n - 7, 0);

  // Timing patterns
  for (let i = 8; i < n - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  const align = spec.alignment;
  for (const ar of align) {
    for (const ac of align) {
      if ((ar === 6 && ac === 6) || (ar === 6 && ac === n - 7) || (ar === n - 7 && ac === 6)) {
        continue;
      }
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const val = Math.max(Math.abs(dy), Math.abs(dx)) !== 1;
          setFunc(ar + dy, ac + dx, val);
        }
      }
    }
  }

  // Dark module & reserve format info areas
  setFunc(n - 8, 8, true);
  for (let i = 0; i <= 8; i++) {
    if (!isFunction[8][i]) setFunc(8, i, false);
    if (!isFunction[i][8]) setFunc(i, 8, false);
  }
  for (let i = 0; i < 8; i++) {
    setFunc(8, n - 1 - i, false);
  }
  for (let i = 0; i < 7; i++) {
    setFunc(n - 1 - i, 8, false);
  }

  // Version information for V7+
  if (spec.version >= 7) {
    const bits = computeVersionBits(spec.version);
    for (let i = 0; i < 18; i++) {
      const val = ((bits >> i) & 1) === 1;
      const a = n - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunc(b, a, val);
      setFunc(a, b, val);
    }
  }

  return { modules, isFunction };
}

function applyFormatBits(modules: boolean[][], mask: number): void {
  const n = modules.length;
  const bits = computeFormatBitsEcL(mask);
  const bitAt = (i: number) => ((bits >> i) & 1) === 1;
  // Around top-left finder
  for (let i = 0; i <= 5; i++) modules[8][i] = bitAt(14 - i);
  modules[8][7] = bitAt(8);
  modules[8][8] = bitAt(7);
  modules[7][8] = bitAt(6);
  for (let i = 0; i <= 5; i++) modules[5 - i][8] = bitAt(5 - i);
  // Top-right & bottom-left copies
  for (let i = 0; i < 8; i++) modules[8][n - 1 - i] = bitAt(i);
  for (let i = 0; i < 7; i++) modules[n - 7 + i][8] = bitAt(14 - i);
}

/**
 * Encodes UTF-8 string into a square boolean QR matrix (true = dark module).
 * Truncates safely to 271 bytes (Version 10 EC-L) if needed so rendering never fails.
 */
export function encodeQrMatrix(text: string): boolean[][] {
  let bytes = utf8Bytes(text);
  if (bytes.length > 271) {
    bytes = bytes.slice(0, 271);
  }
  const spec =
    VERSION_SPECS.find(s => {
      const cap = s.blocks.reduce((a, b) => a + b, 0) - (s.version <= 9 ? 2 : 3);
      return bytes.length <= cap;
    }) ?? VERSION_SPECS[VERSION_SPECS.length - 1];

  const codewords = buildCodewords(bytes, spec);
  const { modules: base, isFunction } = buildBaseMatrix(spec);
  const n = spec.size;

  // Place data bits in standard zigzag order
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  let upward = true;
  for (let col = n - 1; col >= 1; col -= 2) {
    if (col === 6) col--;
    for (let step = 0; step < n; step++) {
      const r = upward ? n - 1 - step : step;
      for (let dx = 0; dx < 2; dx++) {
        const c = col - dx;
        if (!isFunction[r][c]) {
          let dark = false;
          if (bitIdx < totalBits) {
            dark = ((codewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1) === 1;
            bitIdx++;
          }
          base[r][c] = dark;
        }
      }
    }
    upward = !upward;
  }

  let bestScore = Number.MAX_SAFE_INTEGER;
  let bestGrid = base;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = base.map((row, r) =>
      row.map((val, c) => (!isFunction[r][c] && maskBit(mask, r, c) ? !val : val)),
    );
    applyFormatBits(candidate, mask);
    const score = penaltyScore(candidate);
    if (score < bestScore) {
      bestScore = score;
      bestGrid = candidate;
    }
  }
  return bestGrid;
}

/**
 * Compact, human-readable & JSON-safe handover QR payload (<= 270 bytes)
 * for zero-network phone-to-phone scanning.
 */
export function buildHandoverQrPayload(note: ClinicalNote): string {
  const meds = note.entry
    .filter(e => e.resource === 'MedicationAdministration')
    .slice(0, 3)
    .map(e =>
      e.resource === 'MedicationAdministration'
        ? `${e.drug}${e.dosage.value !== null ? ` ${e.dosage.value}${e.dosage.unit}` : ''}`
        : '',
    )
    .filter(Boolean);
  const vitals = (note.vitals ?? [])
    .slice(0, 3)
    .map(v => `${v.label}:${v.value}`);
  const allergies = (note.allergiesStructured ?? []).map(a => a.allergen);
  const compact = {
    app: 'CN',
    id: (note.encounterId || 'LOC').slice(0, 20),
    u: (note.unit || '').slice(0, 12),
    cc: (note.chiefComplaint || '').slice(0, 24),
    al: allergies.length > 0 ? allergies.join(',') : note.patient?.allergy_status || 'UNK',
    cf: (note.allergyMedicationConflicts?.length ?? 0) > 0 ? 1 : 0,
    m: meds,
    v: vitals,
    h: (note.auditHash || 'UNSEALED').slice(0, 16),
  };
  let encoded = JSON.stringify(compact);
  if (utf8Bytes(encoded).length > 268) {
    encoded = JSON.stringify({
      app: 'CN',
      id: compact.id,
      al: compact.al.slice(0, 24),
      cf: compact.cf,
      m: meds.slice(0, 2),
      h: compact.h,
    });
  }
  return encoded;
}
