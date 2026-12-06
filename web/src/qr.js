// Zero-dependency ISO/IEC 18004 Byte-mode QR Code SVG generator (Versions 1..12, ECC-L).
// Supports UTF-8 URLs up to 367 bytes with standard format bits & 8-mask penalty scoring.

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
}
const gfMul = (a, b) => (a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]]);

function rsGenPoly(deg) {
  let poly = [1];
  for (let i = 0; i < deg; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const root = EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  return poly;
}

function rsRemainder(data, ecLen) {
  const gen = rsGenPoly(ecLen);
  const res = new Uint8Array(data.length + ecLen);
  res.set(data);
  for (let i = 0; i < data.length; i++) {
    const factor = res[i];
    if (factor === 0) continue;
    for (let j = 0; j < gen.length; j++) res[i + j] ^= gfMul(gen[j], factor);
  }
  return res.slice(data.length);
}

// Version 1..12 ECC-L table: [version, totalDataCodewords, ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data]
const VER_L = [
  [1, 19, 7, 1, 19, 0, 0],
  [2, 34, 10, 1, 34, 0, 0],
  [3, 55, 15, 1, 55, 0, 0],
  [4, 80, 20, 1, 80, 0, 0],
  [5, 108, 26, 1, 108, 0, 0],
  [6, 136, 18, 2, 68, 0, 0],
  [7, 156, 20, 2, 78, 0, 0],
  [8, 194, 24, 2, 97, 0, 0],
  [9, 232, 30, 2, 116, 0, 0],
  [10, 274, 18, 2, 68, 2, 69],
  [11, 324, 20, 4, 81, 0, 0],
  [12, 370, 24, 2, 92, 2, 93],
];

const ALIGN_POS = {
  1: [], 2: [6, 18], 3: [6, 22], 4: [6, 26], 5: [6, 30], 6: [6, 34],
  7: [6, 22, 38], 8: [6, 24, 42], 9: [6, 26, 46], 10: [6, 28, 50],
  11: [6, 30, 54], 12: [6, 32, 58],
};

function encodeBytesToCodewords(bytes) {
  let spec = null;
  for (const row of VER_L) {
    const countBits = row[0] <= 9 ? 8 : 16;
    const capBits = row[1] * 8;
    if (4 + countBits + bytes.length * 8 <= capBits) {
      spec = row;
      break;
    }
  }
  if (!spec) throw new Error('QR payload too long');

  const [ver, totalData, ecPerBlock, g1B, g1D, g2B, g2D] = spec;
  const countBits = ver <= 9 ? 8 : 16;
  const bits = [];
  const pushBits = (val, n) => {
    for (let i = n - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };
  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, countBits);
  for (const b of bytes) pushBits(b, 8);
  const maxBits = totalData * 8;
  const term = Math.min(4, maxBits - bits.length);
  pushBits(0, term);
  while (bits.length % 8 !== 0) bits.push(0);
  const codewords = [];
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0;
    for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
    codewords.push(v);
  }
  let padToggle = 0;
  while (codewords.length < totalData) {
    codewords.push(padToggle ? 0x11 : 0xec);
    padToggle ^= 1;
  }

  const dataBlocks = [];
  const ecBlocks = [];
  let off = 0;
  for (let i = 0; i < g1B; i++) {
    const blk = Uint8Array.from(codewords.slice(off, off + g1D));
    off += g1D;
    dataBlocks.push(blk);
    ecBlocks.push(rsRemainder(blk, ecPerBlock));
  }
  for (let i = 0; i < g2B; i++) {
    const blk = Uint8Array.from(codewords.slice(off, off + g2D));
    off += g2D;
    dataBlocks.push(blk);
    ecBlocks.push(rsRemainder(blk, ecPerBlock));
  }

  const finalBytes = [];
  const maxD = Math.max(g1D, g2D);
  for (let i = 0; i < maxD; i++) {
    for (const b of dataBlocks) if (i < b.length) finalBytes.push(b[i]);
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const e of ecBlocks) finalBytes.push(e[i]);
  }

  const finalBits = [];
  for (const b of finalBytes) {
    for (let i = 7; i >= 0; i--) finalBits.push((b >> i) & 1);
  }
  return { ver, finalBits };
}

function makeMatrix(ver) {
  const size = ver * 4 + 17;
  const m = Array.from({ length: size }, () => new Int8Array(size).fill(-1));
  const fn = Array.from({ length: size }, () => new Uint8Array(size));

  const setFn = (r, c, v) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      m[r][c] = v;
      fn[r][c] = 1;
    }
  };
  const drawFinder = (tr, tc) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        if (r === -1 || r === 7 || c === -1 || c === 7) setFn(tr + r, tc + c, 0);
        else {
          const on = r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4);
          setFn(tr + r, tc + c, on ? 1 : 0);
        }
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  for (let i = 8; i < size - 8; i++) {
    setFn(6, i, i % 2 === 0 ? 1 : 0);
    setFn(i, 6, i % 2 === 0 ? 1 : 0);
  }

  const pos = ALIGN_POS[ver];
  for (const r of pos) {
    for (const c of pos) {
      if ((r === 6 && c === 6) || (r === 6 && c === size - 7) || (r === size - 7 && c === 6)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const on = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
          setFn(r + dr, c + dc, on ? 1 : 0);
        }
      }
    }
  }

  setFn(4 * ver + 9, 8, 1);
  // Reserve format info cells
  for (let i = 0; i < 9; i++) {
    if (m[8][i] === -1) setFn(8, i, 0);
    if (m[i][8] === -1) setFn(i, 8, 0);
  }
  for (let i = 0; i < 8; i++) {
    setFn(8, size - 1 - i, 0);
    if (i < 7) setFn(size - 1 - i, 8, 0);
  }
  if (ver >= 7) {
    for (let i = 0; i < 6; i++) {
      for (let j = 0; j < 3; j++) {
        setFn(i, size - 11 + j, 0);
        setFn(size - 11 + j, i, 0);
      }
    }
  }
  return { size, m, fn };
}

function formatBits(maskIdx) {
  // ECC-L indicator is 0b01
  const data = (0b01 << 3) | maskIdx;
  let rem = data << 10;
  const gen = 0b10100110111;
  for (let i = 14; i >= 10; i--) {
    if ((rem >> i) & 1) rem ^= gen << (i - 10);
  }
  return ((data << 10) | rem) ^ 0b101010000010010;
}

function versionBits(ver) {
  let rem = ver << 12;
  const gen = 0b1111100100101;
  for (let i = 17; i >= 12; i--) {
    if ((rem >> i) & 1) rem ^= gen << (i - 12);
  }
  return (ver << 12) | rem;
}

function applyMaskAndFormat(base, maskIdx, ver) {
  const { size, m, fn } = base;
  const grid = m.map((row) => Int8Array.from(row));
  const cond = [
    (r, c) => (r + c) % 2 === 0,
    (r) => r % 2 === 0,
    (_, c) => c % 3 === 0,
    (r, c) => (r + c) % 3 === 0,
    (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
    (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
    (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
    (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
  ][maskIdx];

  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (!fn[r][c] && cond(r, c)) grid[r][c] ^= 1;
    }
  }

  const fmt = formatBits(maskIdx);
  for (let k = 0; k < 15; k++) {
    const bit = (fmt >> k) & 1;
    // Sequence 1 (around top-left finder: LSB at (0,8), MSB at (8,0))
    if (k < 6) grid[k][8] = bit;
    else if (k === 6) grid[7][8] = bit;
    else if (k === 7) grid[8][8] = bit;
    else if (k === 8) grid[8][7] = bit;
    else grid[8][14 - k] = bit;

    // Sequence 2 (top-right horizontal LSB->, bottom-left vertical ->MSB)
    if (k < 8) grid[8][size - 1 - k] = bit;
    else grid[size - 15 + k][8] = bit;
  }
  if (ver >= 7) {
    const vbits = versionBits(ver);
    for (let i = 0; i < 18; i++) {
      const bit = (vbits >> i) & 1;
      const r = Math.floor(i / 3);
      const c = size - 11 + (i % 3);
      grid[r][c] = bit;
      grid[c][r] = bit;
    }
  }
  return grid;
}

function penaltyScore(g) {
  const n = g.length;
  let score = 0;
  // Rule 1
  for (let r = 0; r < n; r++) {
    let runR = 1;
    let runC = 1;
    for (let c = 1; c < n; c++) {
      if (g[r][c] === g[r][c - 1]) runR++;
      else { if (runR >= 5) score += runR - 2; runR = 1; }
      if (g[c][r] === g[c - 1][r]) runC++;
      else { if (runC >= 5) score += runC - 2; runC = 1; }
    }
    if (runR >= 5) score += runR - 2;
    if (runC >= 5) score += runC - 2;
  }
  // Rule 2
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = g[r][c];
      if (v === g[r][c + 1] && v === g[r + 1][c] && v === g[r + 1][c + 1]) score += 3;
    }
  }
  // Rule 4
  let dark = 0;
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) dark += g[r][c];
  const pct = (dark * 100) / (n * n);
  score += Math.floor(Math.abs(pct - 50) / 5) * 10;
  return score;
}

export function generateQrMatrix(text) {
  const bytes = new TextEncoder().encode(String(text));
  const { ver, finalBits } = encodeBytesToCodewords(bytes);
  const base = makeMatrix(ver);
  const { size, m, fn } = base;

  let bitIdx = 0;
  let up = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (let i = 0; i < size; i++) {
      const r = up ? size - 1 - i : i;
      for (const c of [col, col - 1]) {
        if (!fn[r][c]) {
          m[r][c] = bitIdx < finalBits.length ? finalBits[bitIdx++] : 0;
        }
      }
    }
    up = !up;
  }

  let bestGrid = null;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const cand = applyMaskAndFormat(base, mask, ver);
    const s = penaltyScore(cand);
    if (s < bestScore) {
      bestScore = s;
      bestGrid = cand;
    }
  }
  return bestGrid;
}

export function renderQrSvg(text, quiet = 4) {
  const grid = generateQrMatrix(text);
  const n = grid.length;
  const total = n + quiet * 2;
  let paths = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (grid[r][c]) paths += `M${c + quiet},${r + quiet}h1v1h-1z`;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges" role="img" aria-label="Device passport QR code"><rect width="${total}" height="${total}" fill="#ffffff"/><path d="${paths}" fill="#0a0c10"/></svg>`;
}
