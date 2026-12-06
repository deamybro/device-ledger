// Embedded TAP-02 NAND-only grading netlist + browser evaluator.
export const GRADING_NETLIST_HEX =
  '0x000000040000050000000c00000c0000000d0000060000000e00000e0000000f000007000000100000100000001100000800' +
  '0000120000120000000a00000a000000030000140000000900000900000013000016000000170000170000000b00000b0000' +
  '00150000190000001800001a0000001b00001b000000150000150000001c0000020000001e00001e0000001f00001d000000' +
  '1c00002000000020000020000000210000210000001c00001c00000024000024';

export const CIRCUIT_INPUTS = [
  { key: 'battery_ok', label: 'Battery health >= 85%', help: 'Threshold applied before the circuit' },
  { key: 'screen_original', label: 'Screen is original', help: 'Original OEM display glass/panel' },
  { key: 'display_works', label: 'Display works', help: 'Touch, brightness, zero dead zones' },
  { key: 'camera_ok', label: 'Camera OK', help: 'Front & rear focus/lenses clear' },
  { key: 'biometric_ok', label: 'Biometric OK', help: 'Face ID or fingerprint works' },
  { key: 'network_ok', label: 'Network OK', help: 'Calls, cellular data, Wi-Fi verified' },
  { key: 'charging_ok', label: 'Charging OK', help: 'Port/charging IC accepts power' },
  { key: 'water_damage', label: 'Water damage detected', help: 'Liquid indicator tripped (negative flag)', negative: true },
  { key: 'other_nonoriginal', label: 'Other non-original parts', help: 'Non-OEM battery/housing/module (negative flag)', negative: true },
  { key: 'repairs_disclosed', label: 'Repairs disclosed', help: 'Shop disclosed all repairs/replacements' },
];

export function hexToBytes(hex) {
  const clean = String(hex).replace(/^0x/, '');
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export function bytesToHex(bytes) {
  return '0x' + Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

export function packMaskToBytes(mask) {
  return new Uint8Array([mask & 0xff, (mask >> 8) & 0xff]);
}

export function evalTap02Local(mask, netlistHex = GRADING_NETLIST_HEX) {
  const bytes = hexToBytes(netlistHex);
  const nIn = 10;
  const nOut = 4;
  const signals = [0, 1];
  for (let i = 0; i < nIn; i++) signals.push((mask >> i) & 1);
  for (let p = 0; p < bytes.length; p += 7) {
    if (bytes[p] !== 0x00) throw new Error('Expected NAND-only TAP-02 netlist');
    const a = (bytes[p + 1] << 16) | (bytes[p + 2] << 8) | bytes[p + 3];
    const b = (bytes[p + 4] << 16) | (bytes[p + 5] << 8) | bytes[p + 6];
    signals.push(1 - (signals[a] & signals[b]));
  }
  const base = signals.length - nOut;
  const gA = signals[base];
  const gB = signals[base + 1];
  const gC = signals[base + 2];
  const warranty = signals[base + 3] === 1;
  const grade = gA ? 'A' : (gB ? 'B' : 'C');
  const gradeCode = gA ? 1 : (gB ? 2 : 3);
  const outByte = gA | (gB << 1) | (gC << 2) | ((warranty ? 1 : 0) << 3);
  return { grade, gradeCode, warranty, outByte, gateCount: bytes.length / 7 };
}
