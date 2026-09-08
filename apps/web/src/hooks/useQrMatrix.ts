import { useMemo } from 'react';

/**
 * Dependency-free QR Code encoder (byte mode, ECC level L, versions 1-6).
 * Implements ISO/IEC 18004: data encoding, Reed-Solomon ECC over GF(256),
 * single-block and two-block interleaving (V6), function patterns, zigzag
 * data placement, format info with BCH protection, and mask evaluation.
 *
 * Used to render the TOTP otpauth:// enrollment URI as a QR code without
 * adding an external dependency.
 */

// ── GF(256) arithmetic (poly 0x11d) ───────────────────────────────────────────
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
})();
const gmul = (a: number, b: number): number => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);

// ── Reed-Solomon generator + ECC codewords ────────────────────────────────────
function rsGenerator(degree: number): number[] {
  let poly = [1];
  for (let i = 0; i < degree; i++) {
    const next = new Array<number>(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gmul(poly[j], EXP[i]);
    }
    poly = next;
  }
  return poly;
}

function rsEncode(data: number[], eccLen: number): number[] {
  const gen = rsGenerator(eccLen);
  const rem = data.concat(new Array<number>(eccLen).fill(0));
  for (let i = 0; i < data.length; i++) {
    const factor = rem[i];
    if (factor === 0) continue;
    for (let j = 1; j < gen.length; j++) rem[i + j] ^= gmul(gen[j], factor);
  }
  return rem.slice(data.length);
}

// ── Version table (byte mode, ECC L) ──────────────────────────────────────────
interface VersionSpec {
  version: number;
  size: number;          // 17 + 4*version modules
  totalCodewords: number;
  dataCodewords: number;
  eccPerBlock: number;
  blocks: number;
}

const VERSIONS: VersionSpec[] = [
  { version: 1, size: 21, totalCodewords: 26, dataCodewords: 19, eccPerBlock: 7, blocks: 1 },
  { version: 2, size: 25, totalCodewords: 44, dataCodewords: 34, eccPerBlock: 10, blocks: 1 },
  { version: 3, size: 29, totalCodewords: 70, dataCodewords: 55, eccPerBlock: 15, blocks: 1 },
  { version: 4, size: 33, totalCodewords: 100, dataCodewords: 80, eccPerBlock: 20, blocks: 1 },
  { version: 5, size: 37, totalCodewords: 134, dataCodewords: 108, eccPerBlock: 26, blocks: 1 },
  { version: 6, size: 41, totalCodewords: 172, dataCodewords: 136, eccPerBlock: 18, blocks: 2 },
];

function planFor(byteLen: number): VersionSpec | null {
  const headerBits = 4 + 8; // byte mode indicator + 8-bit count (versions 1-9)
  for (const v of VERSIONS) {
    if (headerBits + byteLen * 8 + 4 <= v.dataCodewords * 8) return v;
  }
  return null;
}

// ── Matrix helpers ────────────────────────────────────────────────────────────
type Matrix = boolean[][];

function emptyMatrix(size: number): Matrix {
  return Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
}

/** Place finder patterns, timing patterns, alignment patterns, dark module.
 *  Returns the reserved-module mask. */
function placeFunctionPatterns(m: Matrix, spec: VersionSpec): Matrix {
  const size = spec.size;
  const reserved = emptyMatrix(size);
  const reserve = (r: number, c: number, v: boolean) => { m[r][c] = v; reserved[r][c] = true; };

  // Finder patterns + separators
  const finder = (row: number, col: number) => {
    for (let dy = -1; dy <= 7; dy++) {
      for (let dx = -1; dx <= 7; dx++) {
        const r = row + dy, c = col + dx;
        if (r < 0 || c < 0 || r >= size || c >= size) continue;
        const edge = dy === 0 || dy === 6 || dx === 0 || dx === 6;
        const core = dy >= 2 && dy <= 4 && dx >= 2 && dx <= 4;
        reserve(r, c, (dy >= 0 && dy <= 6 && dx >= 0 && dx <= 6) ? (edge || core) : false);
      }
    }
  };
  finder(0, 0);
  finder(0, size - 7);
  finder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    reserve(6, i, i % 2 === 0);
    reserve(i, 6, i % 2 === 0);
  }

  // Alignment patterns — all combinations of centers, skipping finder overlaps
  const ALIGN_CENTERS: Record<number, number[]> = {
    1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34],
  };
  const centers = ALIGN_CENTERS[spec.version] ?? [];
  for (const r of centers) {
    for (const c of centers) {
      if ((r <= 8 && c <= 8) || (r <= 8 && c >= size - 9) || (r >= size - 9 && c <= 8)) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          reserve(r + dy, c + dx, Math.max(Math.abs(dy), Math.abs(dx)) !== 1);
        }
      }
    }
  }

  // Dark module + reserved format areas
  reserve(size - 8, 8, true);
  for (let i = 0; i < 9; i++) {
    if (!reserved[8][i]) reserve(8, i, false);
    if (!reserved[i][8]) reserve(i, 8, false);
  }
  for (let i = size - 8; i < size; i++) {
    if (!reserved[8][i]) reserve(8, i, false);
    if (!reserved[i][8]) reserve(i, 8, false);
  }
  return reserved;
}

// ── Zigzag data placement ─────────────────────────────────────────────────────
function placeData(m: Matrix, reserved: Matrix, codewordBits: boolean[]): void {
  const size = m.length;
  let bitIdx = 0;
  let upward = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--; // skip timing column
    for (let i = 0; i < size; i++) {
      const row = upward ? size - 1 - i : i;
      for (const c of [col, col - 1]) {
        if (reserved[row][c]) continue;
        m[row][c] = bitIdx < codewordBits.length ? codewordBits[bitIdx] : false;
        bitIdx++;
      }
    }
    upward = !upward;
  }
}

// ── Format info: 15 bits = BCH(15,5) over {ECC level, mask} XOR 0x5412 ────────
function formatBits(mask: number): boolean[] {
  const data = (0b01 << 3) | mask; // ECC L = 01
  let rem = data << 10;
  const G = 0b10100110111;
  for (let i = 14; i >= 10; i--) {
    if (rem & (1 << i)) rem ^= G << (i - 10);
  }
  const fmt = ((data << 10) | rem) ^ 0x5412;
  return Array.from({ length: 15 }, (_, i) => ((fmt >> (14 - i)) & 1) === 1);
}

function placeFormat(m: Matrix, reserved: Matrix, mask: number): void {
  const bits = formatBits(mask);
  const size = m.length;
  // Copy 1: around top-left finder
  const positions1: [number, number][] = [];
  for (let i = 0; i <= 5; i++) positions1.push([8, i]);
  positions1.push([8, 7], [8, 8], [7, 8]);
  for (let i = 9; i < 15; i++) positions1.push([14 - i, 8]);
  positions1.forEach(([r, c], i) => { m[r][c] = bits[i]; reserved[r][c] = true; });
  // Copy 2: split below top-right / right of bottom-left
  const positions2: [number, number][] = [];
  for (let i = 0; i <= 7; i++) positions2.push([i, size - 1]);
  for (let i = 8; i < 15; i++) positions2.push([size - 15 + i, 8]);
  positions2.forEach(([r, c], i) => { m[r][c] = bits[i]; reserved[r][c] = true; });
}

// ── Mask patterns + penalty scoring ───────────────────────────────────────────
const MASK_FNS: ((r: number, c: number) => boolean)[] = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_r, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

function applyMask(m: Matrix, reserved: Matrix, mask: number): void {
  const fn = MASK_FNS[mask];
  for (let r = 0; r < m.length; r++) {
    for (let c = 0; c < m.length; c++) {
      if (!reserved[r][c] && fn(r, c)) m[r][c] = !m[r][c];
    }
  }
}

function penalty(m: Matrix): number {
  const size = m.length;
  let score = 0;
  // N1: runs of 5+ same color in rows and columns
  for (let r = 0; r < size; r++) {
    let run = 1;
    for (let c = 1; c < size; c++) {
      if (m[r][c] === m[r][c - 1]) { run++; if (run === 5) score += 3; else if (run > 5) score += 1; }
      else run = 1;
    }
  }
  for (let c = 0; c < size; c++) {
    let run = 1;
    for (let r = 1; r < size; r++) {
      if (m[r][c] === m[r - 1][c]) { run++; if (run === 5) score += 3; else if (run > 5) score += 1; }
      else run = 1;
    }
  }
  // N2: 2x2 same-color blocks
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = m[r][c];
      if (m[r][c + 1] === v && m[r + 1][c] === v && m[r + 1][c + 1] === v) score += 3;
    }
  }
  // N4: dark-module ratio (55% ± 10% best)
  const dark = m.flat().reduce((a, v) => a + (v ? 1 : 0), 0);
  const pct = (dark / (size * size)) * 100;
  score += Math.floor(Math.abs(pct - 50) / 5) * 10;
  return score;
}

// ── Core encoder ──────────────────────────────────────────────────────────────
export function qrMatrix(text: string): Matrix | null {
  const bytes = new TextEncoder().encode(text);
  const spec = planFor(bytes.length);
  if (!spec) return null;

  // 1. Build the data bit stream
  const bits: boolean[] = [];
  const push = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push(((val >> i) & 1) === 1);
  };
  push(0b0100, 4);                                  // byte mode
  push(bytes.length, 8);                            // char count
  for (const b of bytes) push(b, 8);
  const capacityBits = spec.dataCodewords * 8;
  push(0, Math.min(4, capacityBits - bits.length)); // terminator
  while (bits.length % 8 !== 0) bits.push(false);
  const PADS = [0xEC, 0x11];
  for (let i = 0; bits.length < capacityBits; i++) push(PADS[i % 2], 8);

  // 2. Bits → data codewords
  const dataCodewords: number[] = [];
  for (let i = 0; i < bits.length; i += 8) {
    let byte = 0;
    for (let j = 0; j < 8; j++) if (bits[i + j]) byte |= 1 << (7 - j);
    dataCodewords.push(byte);
  }

  // 3. Split into blocks, compute ECC per block, interleave
  const perBlockData = spec.dataCodewords / spec.blocks;
  const eccLen = spec.eccPerBlock * spec.blocks;
  const final: number[] = [];
  if (spec.blocks === 1) {
    final.push(...dataCodewords, ...rsEncode(dataCodewords, eccLen));
  } else {
    const dataBlocks: number[][] = [];
    const eccBlocks: number[][] = [];
    for (let b = 0; b < spec.blocks; b++) {
      const blk = dataCodewords.slice(b * perBlockData, (b + 1) * perBlockData);
      dataBlocks.push(blk);
      eccBlocks.push(rsEncode(blk, spec.eccPerBlock));
    }
    for (let i = 0; i < perBlockData; i++) for (const blk of dataBlocks) final.push(blk[i]);
    for (let i = 0; i < spec.eccPerBlock; i++) for (const blk of eccBlocks) final.push(blk[i]);
  }
  void eccLen;

  // 4. Codewords → bit array (final codewords are always byte-aligned)
  const finalBits: boolean[] = [];
  for (const byte of final) push(byte, 8);

  // 5. Matrix: function patterns → data → best mask → format
  const matrix = emptyMatrix(spec.size);
  const reserved = placeFunctionPatterns(matrix, spec);
  placeData(matrix, reserved, finalBits);

  let best: Matrix | null = null;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const candidate = matrix.map(row => [...row]);
    const candReserved = reserved.map(row => [...row]);
    applyMask(candidate, candReserved, mask);
    placeFormat(candidate, candReserved, mask);
    const score = penalty(candidate);
    if (score < bestScore) { bestScore = score; best = candidate; }
  }
  return best;
}

// ── React hook ────────────────────────────────────────────────────────────────
export function useQrMatrix(text: string): Matrix | null {
  return useMemo(() => {
    try { return qrMatrix(text); } catch { return null; }
  }, [text]);
}
