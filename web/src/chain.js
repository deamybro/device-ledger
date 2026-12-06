import { keccakHex } from './keccak.js';

export const SEL = {
  // TAP-02 processor read methods
  circuitInfo: keccakHex('circuitInfo(uint256)').slice(0, 10),
  netlist: keccakHex('netlist(uint256)').slice(0, 10),
  eval: keccakHex('eval(uint256,bytes)').slice(0, 10),
  // DeviceLedger read methods
  processor: keccakHex('processor()').slice(0, 10),
  circuitId: keccakHex('circuitId()').slice(0, 10),
  expectedNetlistHash: keccakHex('expectedNetlistHash()').slice(0, 10),
  verifyCircuitPin: keccakHex('verifyCircuitPin()').slice(0, 10),
  owner: keccakHex('owner()').slice(0, 10),
  registeredShops: keccakHex('registeredShops(address)').slice(0, 10),
  shopNames: keccakHex('shopNames(address)').slice(0, 10),
  totalDevices: keccakHex('totalDevices()').slice(0, 10),
  totalEvents: keccakHex('totalEvents()').slice(0, 10),
  getDevice: keccakHex('getDevice(bytes32)').slice(0, 10),
  getHistory: keccakHex('getHistory(bytes32)').slice(0, 10),
  evaluateCircuit: keccakHex('evaluateCircuit(uint16)').slice(0, 10),
  // DeviceLedger write methods
  recordEvent: keccakHex('recordEvent(bytes32,uint8,string,uint16,bytes32,string)').slice(0, 10),
  setShop: keccakHex('setShop(address,bool,string)').slice(0, 10),
};

const padWord = (hexNoPrefix) => hexNoPrefix.padStart(64, '0');
export const encUint = (v) => padWord(BigInt(v).toString(16));
export const encBool = (v) => encUint(v ? 1 : 0);
export const encAddr = (a) => padWord(String(a).toLowerCase().replace(/^0x/, ''));
export const encBytes32 = (b) => padWord(String(b).toLowerCase().replace(/^0x/, ''));

export function encDynBytes(bytes) {
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  const padded = hex.padEnd(Math.ceil(hex.length / 64) * 64, '0');
  return encUint(bytes.length) + padded;
}

export function encDynString(str) {
  return encDynBytes(new TextEncoder().encode(String(str)));
}

export function encodeCall(selector, parts) {
  let headSize = 0;
  for (const p of parts) headSize += 32;
  let offset = headSize;
  let head = '';
  let tail = '';
  for (const p of parts) {
    if (typeof p === 'object' && p !== null && 'dyn' in p) {
      head += encUint(offset);
      tail += p.dyn;
      offset += p.dyn.length / 2;
    } else {
      head += p;
    }
  }
  return selector + head + tail;
}

const readWordBigInt = (h, byteOffset) => {
  const pos = byteOffset * 2;
  if (pos + 64 > h.length) throw new Error('ABI decode out of bounds');
  return BigInt('0x' + h.slice(pos, pos + 64));
};

const readWordNum = (h, byteOffset) => Number(readWordBigInt(h, byteOffset));

const readAddr = (h, byteOffset) => '0x' + h.slice(byteOffset * 2 + 24, byteOffset * 2 + 64).toLowerCase();

const readBytes32 = (h, byteOffset) => '0x' + h.slice(byteOffset * 2, byteOffset * 2 + 64).toLowerCase();

function readDynBytesAt(h, byteOffset) {
  const len = readWordNum(h, byteOffset);
  const start = (byteOffset + 32) * 2;
  const end = start + len * 2;
  const out = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    out[i] = parseInt(h.slice(start + i * 2, start + i * 2 + 2), 16);
  }
  return out;
}

function readDynStringAt(h, byteOffset) {
  return new TextDecoder().decode(readDynBytesAt(h, byteOffset));
}

export function decodeBytesResult(retHex) {
  const h = String(retHex || '0x').replace(/^0x/, '');
  if (h.length < 128) return new Uint8Array(0);
  const off = readWordNum(h, 0);
  return readDynBytesAt(h, off);
}

export function decodeStringResult(retHex) {
  const h = String(retHex || '0x').replace(/^0x/, '');
  if (h.length < 128) return '';
  const off = readWordNum(h, 0);
  return readDynStringAt(h, off);
}

export function decodeBoolResult(retHex) {
  const h = String(retHex || '0x').replace(/^0x/, '');
  if (h.length < 64) return false;
  return readWordBigInt(h, 0) !== 0n;
}

export function decodeUintResult(retHex) {
  const h = String(retHex || '0x').replace(/^0x/, '');
  if (h.length < 64) return 0n;
  return readWordBigInt(h, 0);
}

export function decodeAddressResult(retHex) {
  const h = String(retHex || '0x').replace(/^0x/, '');
  if (h.length < 64) return '0x0000000000000000000000000000000000000000';
  return readAddr(h, 0);
}

export function decodeCircuitInfo(retHex) {
  const h = String(retHex || '0x').replace(/^0x/, '');
  return {
    nIn: readWordNum(h, 0),
    nOut: readWordNum(h, 32),
    nState: readWordNum(h, 64),
    gateCount: readWordNum(h, 96),
  };
}

export function decodeDeviceRecord(retHex) {
  const h = String(retHex || '0x').replace(/^0x/, '');
  const base = readWordNum(h, 0);
  const modelRel = readWordNum(h, base + 256);
  return {
    exists: readWordBigInt(h, base + 0) !== 0n,
    grade: readWordNum(h, base + 32),
    warranty: readWordBigInt(h, base + 64) !== 0n,
    inputsMask: readWordNum(h, base + 96),
    updatedAt: readWordNum(h, base + 128),
    lastShop: readAddr(h, base + 160),
    circuitId: readWordBigInt(h, base + 192).toString(),
    evidenceHash: readBytes32(h, base + 224),
    model: readDynStringAt(h, base + modelRel),
  };
}

export function decodeDeviceHistory(retHex) {
  const h = String(retHex || '0x').replace(/^0x/, '');
  const arrStart = readWordNum(h, 0);
  const len = readWordNum(h, arrStart);
  const elemBase = arrStart + 32;
  const items = [];
  for (let i = 0; i < len; i++) {
    const rel = readWordNum(h, elemBase + i * 32);
    const s = elemBase + rel;
    const noteRel = readWordNum(h, s + 256);
    items.push({
      eventType: readWordNum(h, s + 0),
      shop: readAddr(h, s + 32),
      grade: readWordNum(h, s + 64),
      warranty: readWordBigInt(h, s + 96) !== 0n,
      inputsMask: readWordNum(h, s + 128),
      timestamp: readWordNum(h, s + 160),
      circuitId: readWordBigInt(h, s + 192).toString(),
      evidenceHash: readBytes32(h, s + 224),
      note: readDynStringAt(h, s + noteRel),
    });
  }
  return items;
}

let rpcSeq = 1;
export async function rpcRequest(rpcUrls, method, params) {
  let lastErr = null;
  for (const url of rpcUrls) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: rpcSeq++, method, params }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      if (json.error) {
        const err = new Error(decodeRevertError(json.error));
        err.isRevert = true;
        throw err;
      }
      return json.result;
    } catch (e) {
      lastErr = e;
      if (e.isRevert) throw e;
    }
  }
  throw lastErr || new Error('All configured RPC nodes failed');
}

export function decodeRevertError(err) {
  const data = err && (err.data?.data || err.data);
  if (typeof data === 'string' && data.startsWith('0x08c379a0') && data.length >= 138) {
    try {
      const len = parseInt(data.slice(74, 138), 16);
      const hex = data.slice(138, 138 + len * 2);
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
      return new TextDecoder().decode(bytes);
    } catch {
      return err.message || 'Execution reverted';
    }
  }
  if (typeof data === 'string' && data.length >= 10) {
    const sel = data.slice(0, 10).toLowerCase();
    const known = {
      [keccakHex('NotOwner()').slice(0, 10)]: 'Caller is not contract owner',
      [keccakHex('NotRegisteredShop()').slice(0, 10)]: 'Wallet is not a registered shop address',
      [keccakHex('InvalidDeviceHash()').slice(0, 10)]: 'Invalid device ID hash',
      [keccakHex('ModelRequired()').slice(0, 10)]: 'Device model name is required for first inspection',
      [keccakHex('InvalidCircuitOutput()').slice(0, 10)]: 'TapeOut circuit returned unexpected output',
      [keccakHex('NoteTooLong()').slice(0, 10)]: 'Repair/inspection note exceeds 512 bytes',
    };
    if (known[sel]) return known[sel];
  }
  return (err && err.message) || 'Execution reverted';
}

export async function ethCall(rpcUrls, to, data) {
  return rpcRequest(rpcUrls, 'eth_call', [{ to, data }, 'latest']);
}

export function getInjectedWallet() {
  if (typeof window === 'undefined') return null;
  return window.okxwallet || window.ethereum || null;
}
