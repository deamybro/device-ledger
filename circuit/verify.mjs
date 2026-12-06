/**
 * Exhaustive 1,024-case verification of the DeviceLedger TAP-02 NAND netlist
 * against the plain boolean reference grading specification.
 */
import { readFileSync } from 'node:fs';
import { buildGradingNetlist, INPUT_NAMES, OUTPUT_NAMES } from './build.mjs';

/** Plain reference implementation directly matching Section 3A of the spec. */
export function referenceGrade(bits) {
  const [
    battery_ok,
    screen_original,
    display_works,
    camera_ok,
    biometric_ok,
    network_ok,
    charging_ok,
    water_damage,
    other_nonoriginal,
    repairs_disclosed,
  ] = bits.map(Boolean);

  const functional_ok = display_works && camera_ok && biometric_ok && network_ok && charging_ok;
  const modified = !screen_original || other_nonoriginal;
  const gradeC = !functional_ok || water_damage || (modified && !repairs_disclosed);
  const gradeA = !gradeC && battery_ok && !modified;
  const gradeB = !gradeC && !gradeA;
  const warranty = !gradeC;

  return [Number(gradeA), Number(gradeB), Number(gradeC), Number(warranty)];
}

/** TAP-02 §2-§5 compliant netlist decoder & evaluator. */
export function evalTap02(netlistBytes, nIn, nOut, packedInputBytes) {
  if (nIn < 0 || nIn > 65536 || nOut < 1 || nOut > 65536) {
    throw new Error('TAP-02 pin count out of range');
  }
  const signals = new Array(2 + nIn).fill(0);
  signals[0] = 0;
  signals[1] = 1;
  for (let i = 0; i < nIn; i++) {
    const byteIdx = i >> 3;
    signals[2 + i] = byteIdx < packedInputBytes.length ? (packedInputBytes[byteIdx] >> (i & 7)) & 1 : 0;
  }

  let p = 0;
  while (p < netlistBytes.length) {
    const op = netlistBytes[p++];
    if (op !== 0x00) throw new Error(`Unexpected opcode 0x${op.toString(16)} (expected NAND-only 0x00)`);
    if (p + 6 > netlistBytes.length) throw new Error('Truncated NAND record');
    const a = (netlistBytes[p] << 16) | (netlistBytes[p + 1] << 8) | netlistBytes[p + 2];
    const b = (netlistBytes[p + 3] << 16) | (netlistBytes[p + 4] << 8) | netlistBytes[p + 5];
    p += 6;
    const curOut = signals.length;
    if (a >= curOut || b >= curOut) throw new Error(`NAND future signal reference (${a}, ${b}) at ${curOut}`);
    signals.push(1 - (signals[a] & signals[b]));
  }

  if (signals.length < 2 + nIn + nOut) throw new Error('Too few signals for outputs');
  const outs = signals.slice(signals.length - nOut);
  const packedOut = new Uint8Array(Math.ceil(nOut / 8));
  for (let i = 0; i < nOut; i++) {
    if (outs[i]) packedOut[i >> 3] |= 1 << (i & 7);
  }
  return { outs, packedOut };
}

export function packBits(bits) {
  const out = new Uint8Array(Math.ceil(bits.length / 8));
  for (let i = 0; i < bits.length; i++) {
    if (bits[i]) out[i >> 3] |= 1 << (i & 7);
  }
  return out;
}

function main() {
  const built = buildGradingNetlist();
  const saved = JSON.parse(readFileSync(new URL('./device-grading.json', import.meta.url), 'utf8'));
  if (saved.netlist !== built.netlist) {
    throw new Error('Saved device-grading.json is stale; run npm run circuit:build first');
  }

  const netlistBytes = Uint8Array.from(Buffer.from(saved.netlist.slice(2), 'hex'));
  let countA = 0;
  let countB = 0;
  let countC = 0;
  let countWarranty = 0;

  for (let mask = 0; mask < (1 << INPUT_NAMES.length); mask++) {
    const bits = Array.from({ length: INPUT_NAMES.length }, (_, i) => (mask >> i) & 1);
    const expected = referenceGrade(bits);
    const packedIn = packBits(bits);
    const { outs, packedOut } = evalTap02(netlistBytes, saved.nIn, saved.nOut, packedIn);

    for (let j = 0; j < OUTPUT_NAMES.length; j++) {
      if (outs[j] !== expected[j]) {
        throw new Error(`Mismatch at mask=${mask} (${bits.join(',')}): got ${outs} expected ${expected}`);
      }
    }
    const gradeSum = outs[0] + outs[1] + outs[2];
    if (gradeSum !== 1) {
      throw new Error(`Invalid grade exclusivity at mask=${mask}: ${outs}`);
    }
    if (outs[3] !== (1 - outs[2])) {
      throw new Error(`Warranty mismatch at mask=${mask}: ${outs}`);
    }
    const expectedByte = expected[0] | (expected[1] << 1) | (expected[2] << 2) | (expected[3] << 3);
    if (packedOut.length !== 1 || packedOut[0] !== expectedByte) {
      throw new Error(`Packed byte mismatch at mask=${mask}: got ${packedOut[0]} expected ${expectedByte}`);
    }

    countA += outs[0];
    countB += outs[1];
    countC += outs[2];
    countWarranty += outs[3];
  }

  console.log(`PASS: 1024/1024 input combinations match reference implementation.`);
  console.log(`Circuit: ${saved.gateCount} NAND gates (${saved.byteLength} bytes), nIn=${saved.nIn}, nOut=${saved.nOut}`);
  console.log(`Distribution across 1024 combinations: Grade A=${countA}, Grade B=${countB}, Grade C=${countC}, Warranty=${countWarranty}`);
}

main();
