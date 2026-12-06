/**
 * Offline unit tests for web/src/keccak.js, web/src/tap02.js, web/src/qr.js, and web/src/chain.js.
 */
import assert from 'node:assert/strict';
import { keccakHex } from '../web/src/keccak.js';
import { evalTap02Local, GRADING_NETLIST_HEX } from '../web/src/tap02.js';
import { generateQrMatrix, renderQrSvg } from '../web/src/qr.js';
import { SEL, encodeCall, encBytes32, decodeAddressResult } from '../web/src/chain.js';
import { referenceGrade } from '../circuit/verify.mjs';

// 1. Keccak-256 selector check against TAP-02 §6 official selectors
assert.equal(SEL.circuitInfo, '0x084d60f1', 'circuitInfo selector');
assert.equal(SEL.netlist, '0x3fc4be56', 'netlist selector');
assert.equal(SEL.eval, '0x934d06ea', 'eval selector');

// 2. Web TAP-02 evaluator matches all 1024 cases of referenceGrade
for (let mask = 0; mask < 1024; mask++) {
  const bits = Array.from({ length: 10 }, (_, i) => (mask >> i) & 1);
  const [eA, eB, eC, eW] = referenceGrade(bits);
  const res = evalTap02Local(mask, GRADING_NETLIST_HEX);
  assert.equal(res.grade, eA ? 'A' : eB ? 'B' : 'C');
  assert.equal(res.warranty, eW === 1);
  assert.equal(res.outByte, eA | (eB << 1) | (eC << 2) | (eW << 3));
}

// 3. QR matrix finder patterns, timing patterns, and SVG structure
const url = 'https://45-2-101.tapekit.org/?device=' + keccakHex('DeviceLedger:device:v1:356938035643809');
const qr = generateQrMatrix(url);
const size = qr.length;
assert.ok(size >= 21 && size <= 65 && (size - 17) % 4 === 0, `valid QR size ${size}`);
// Top-left 7x7 finder outer border must all be 1
for (let i = 0; i < 7; i++) {
  assert.equal(qr[0][i], 1);
  assert.equal(qr[6][i], 1);
  assert.equal(qr[i][0], 1);
  assert.equal(qr[i][6], 1);
}
// Dark module at (size - 8, 8) must be 1
assert.equal(qr[size - 8][8], 1);
const svg = renderQrSvg(url);
assert.ok(svg.startsWith('<svg ') && svg.includes('</svg>'));

// 4. ABI call encoding & decoding
const call = encodeCall(SEL.getDevice, [encBytes32(keccakHex('test'))]);
assert.equal(call.length, 10 + 64);
assert.equal(decodeAddressResult('0x' + '0'.repeat(24) + '1111111111111111111111111111111111111111'), '0x1111111111111111111111111111111111111111');

console.log('PASS: web module tests (Keccak selectors, 1024 TAP-02 evals, QR matrix & SVG, ABI helpers).');
