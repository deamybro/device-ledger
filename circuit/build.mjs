/**
 * Builds the DeviceLedger phone grading circuit in TAP-02 NAND-only netlist format.
 *
 * Inputs (10 bits, LSB-first, signal indices 2..11):
 *   0: battery_ok         (battery health >= 85%)
 *   1: screen_original    (screen is original)
 *   2: display_works      (display works)
 *   3: camera_ok          (camera ok)
 *   4: biometric_ok       (Face ID / fingerprint ok)
 *   5: network_ok         (calls, data, wifi ok)
 *   6: charging_ok        (charging ok)
 *   7: water_damage       (water damage detected)
 *   8: other_nonoriginal  (other non-original parts present)
 *   9: repairs_disclosed  (shop disclosed all repairs/replacements)
 *
 * Outputs (4 bits, LSB-first, last 4 signals S-4..S-1):
 *   0: gradeA
 *   1: gradeB
 *   2: gradeC
 *   3: warranty
 */
import { writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';

export const INPUT_NAMES = [
  'battery_ok',
  'screen_original',
  'display_works',
  'camera_ok',
  'biometric_ok',
  'network_ok',
  'charging_ok',
  'water_damage',
  'other_nonoriginal',
  'repairs_disclosed',
];

export const OUTPUT_NAMES = ['gradeA', 'gradeB', 'gradeC', 'warranty'];

export function buildGradingNetlist() {
  const N_IN = INPUT_NAMES.length; // 10
  const N_OUT = OUTPUT_NAMES.length; // 4
  const gates = [];
  let nextSig = 2 + N_IN; // 0 = const 0, 1 = const 1, 2..11 = inputs

  const NAND = (a, b) => {
    gates.push([a, b]);
    return nextSig++;
  };
  const NOT = (a) => NAND(a, a);
  const AND = (a, b) => NOT(NAND(a, b));
  const sig = (i) => 2 + i;

  const battery_ok = sig(0);
  const screen_original = sig(1);
  const display_works = sig(2);
  const camera_ok = sig(3);
  const biometric_ok = sig(4);
  const network_ok = sig(5);
  const charging_ok = sig(6);
  const water_damage = sig(7);
  const other_nonoriginal = sig(8);
  const repairs_disclosed = sig(9);

  // functional_ok = display_works AND camera_ok AND biometric_ok AND network_ok AND charging_ok
  const f1 = AND(display_works, camera_ok);
  const f2 = AND(f1, biometric_ok);
  const f3 = AND(f2, network_ok);
  const functional_ok = AND(f3, charging_ok);

  // modified = (NOT screen_original) OR other_nonoriginal
  //          = NAND(screen_original, NOT(other_nonoriginal))
  const not_other = NOT(other_nonoriginal);
  const modified = NAND(screen_original, not_other);

  // not_c_part1 = functional_ok AND (NOT water_damage)
  const not_water = NOT(water_damage);
  const not_c_part1 = AND(functional_ok, not_water);

  // not_c_part2 = NOT(modified AND (NOT repairs_disclosed))
  //             = NAND(modified, NOT(repairs_disclosed))
  const not_disclosed = NOT(repairs_disclosed);
  const not_c_part2 = NAND(modified, not_disclosed);

  // not_gradeC = not_c_part1 AND not_c_part2
  const not_gradeC = AND(not_c_part1, not_c_part2);

  // gradeA = (NOT gradeC) AND battery_ok AND (NOT modified)
  const not_modified = NOT(modified);
  const notC_and_bat = AND(not_gradeC, battery_ok);
  const nand_gradeA = NAND(notC_and_bat, not_modified); // = NOT(gradeA)

  // gradeB = (NOT gradeC) AND (NOT gradeA)
  const nand_gradeB = NAND(not_gradeC, nand_gradeA);

  // Final 4 signals MUST be outputs [gradeA, gradeB, gradeC, warranty] in exact order
  const gradeA = NOT(nand_gradeA);
  const gradeB = NOT(nand_gradeB);
  const gradeC = NOT(not_gradeC);
  const warranty = NOT(gradeC);

  if (
    gradeA !== nextSig - 4 ||
    gradeB !== nextSig - 3 ||
    gradeC !== nextSig - 2 ||
    warranty !== nextSig - 1
  ) {
    throw new Error('Output signals are not aligned to the last 4 signals');
  }

  const u24 = (v) => [(v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff];
  const bytes = Uint8Array.from(gates.flatMap(([a, b]) => [0x00, ...u24(a), ...u24(b)]));
  const hex = '0x' + Buffer.from(bytes).toString('hex');
  const sha256 = '0x' + createHash('sha256').update(bytes).digest('hex');

  return {
    name: 'DeviceLedger Grading v1',
    tapSpec: 'TAP-02',
    nIn: N_IN,
    nOut: N_OUT,
    nState: 0,
    gateCount: gates.length,
    byteLength: bytes.length,
    inputs: INPUT_NAMES,
    outputs: OUTPUT_NAMES,
    sha256,
    netlist: hex,
    gates,
  };
}

// Run directly as CLI
if (import.meta.url === `file://${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('build.mjs')) {
  const artifact = buildGradingNetlist();
  mkdirSync(new URL('./', import.meta.url), { recursive: true });
  const { gates, ...jsonOut } = artifact;
  writeFileSync(new URL('./device-grading.json', import.meta.url), JSON.stringify(jsonOut, null, 2) + '\n');
  writeFileSync(new URL('./device-grading.hex', import.meta.url), artifact.netlist.slice(2) + '\n');
  console.log(`Built ${artifact.name}: ${artifact.gateCount} NAND gates, ${artifact.byteLength} bytes, sha256=${artifact.sha256}`);
}
