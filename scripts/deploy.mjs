/**
 * Deploys DeviceLedger grading circuit + DeviceLedger.sol on X Layer (or a local Anvil fork).
 *
 * Dry run (reads chain, simulates plan, prints exact costs, sends nothing):
 *   DEPLOYER_KEY=0x... node scripts/deploy.mjs
 *
 * Local fork send:
 *   RPC_URL=http://127.0.0.1:8549 DEPLOYER_KEY=0x... SEND=1 node scripts/deploy.mjs
 *
 * Mainnet send (requires explicit user confirmation flag):
 *   DEPLOYER_KEY=0x... SEND=1 CONFIRM_MAINNET=yes node scripts/deploy.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadDotEnv } from './lib-env.mjs';
import { keccakHex } from '../web/src/keccak.js';
import { evalTap02Local } from '../web/src/tap02.js';
import {
  SEL,
  encUint,
  encAddr,
  encDynBytes,
  encodeCall,
  decodeAddressResult,
  decodeBytesResult,
  decodeCircuitInfo,
  decodeUintResult,
  ethCall,
  rpcRequest,
} from '../web/src/chain.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
loadDotEnv(ROOT);
const FACTORY = '0x1f09DAeFA827f02CBb40967cc91b259763760761';
const DEFAULT_PROCESSOR = '0x73153e5fd2Acac604D49d6ca9fea27b750718F22'; // Genesis CPU X (index 101)
const DEFAULT_PROCESSOR_INDEX = 101;
const AREA_XLAYER = 2;

const RPC_URL = process.env.RPC_URL || process.env.XLAYER_RPC_URL || 'https://rpc.xlayer.tech';
const SEND = process.env.SEND === '1';
const SHOP_NAME = process.env.SHOP_NAME || 'Ikeja Certified Mobile Hub';
const PROCESSOR = (process.env.PROCESSOR || process.env.PROCESSOR_ADDRESS || DEFAULT_PROCESSOR).toLowerCase();

const S = {
  isCPU: keccakHex('isCPU(address)').slice(0, 10),
  cpuAt: keccakHex('cpuAt(uint256)').slice(0, 10),
  cpuCount: keccakHex('cpuCount()').slice(0, 10),
  transistors: keccakHex('transistors()').slice(0, 10),
  TAPEOUT_FEE: keccakHex('TAPEOUT_FEE()').slice(0, 10),
  nextId: keccakHex('nextId()').slice(0, 10),
  ownerOf: keccakHex('ownerOf(uint256)').slice(0, 10),
  tapeout: keccakHex('tapeout(bytes,uint32,uint32)').slice(0, 10),
  mintPrice: keccakHex('mintPrice()').slice(0, 10),
  protocolFee: keccakHex('protocolFee()').slice(0, 10),
  balanceOf1155: keccakHex('balanceOf(address,uint256)').slice(0, 10),
  mint: keccakHex('mint(uint256,uint256)').slice(0, 10),
};

const isLoopback = (url) => /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?/i.test(url);

function castCmd(args) {
  return execFileSync('cast', args, { cwd: ROOT, encoding: 'utf8' }).trim();
}

function getSigner() {
  const key = process.env.DEPLOYER_KEY;
  const account = process.env.ACCOUNT;
  if (account) {
    const addr = castCmd(['wallet', 'address', '--account', account]).toLowerCase();
    return { addr, authArgs: ['--account', account] };
  }
  if (!key || !/^0x[0-9a-fA-F]{64}$/.test(key)) {
    throw new Error('Set DEPLOYER_KEY=0x... (or ACCOUNT=<foundry-keystore>) in environment');
  }
  const addr = castCmd(['wallet', 'address', '--private-key', key]).toLowerCase();
  return { addr, authArgs: ['--private-key', key] };
}

function sendTx(authArgs, to, sig, args, valueWei = 0n, feeArgs = []) {
  const cmdArgs = ['send', to];
  if (sig) cmdArgs.push(sig, ...args);
  if (valueWei > 0n) cmdArgs.push('--value', valueWei.toString());
  cmdArgs.push('--rpc-url', RPC_URL, '--json', ...feeArgs, ...authArgs);
  const out = castCmd(cmdArgs);
  const rc = JSON.parse(out);
  if (Number(rc.status) !== 1) throw new Error(`Tx reverted: ${rc.transactionHash}`);
  return rc;
}

function fmtOkb(wei) {
  return (Number(wei) / 1e18).toFixed(6).replace(/0+$/, '').replace(/\.$/, '') + ' OKB';
}

async function findCpuIndex(rpcUrls, targetProc) {
  const count = Number(decodeUintResult(await ethCall(rpcUrls, FACTORY, S.cpuCount)));
  if (DEFAULT_PROCESSOR.toLowerCase() === targetProc && DEFAULT_PROCESSOR_INDEX < count) {
    const a = decodeAddressResult(await ethCall(rpcUrls, FACTORY, S.cpuAt + encUint(DEFAULT_PROCESSOR_INDEX)));
    if (a === targetProc) return DEFAULT_PROCESSOR_INDEX;
  }
  for (let i = count - 1; i >= 0; i--) {
    const a = decodeAddressResult(await ethCall(rpcUrls, FACTORY, S.cpuAt + encUint(i)));
    if (a === targetProc) return i;
  }
  throw new Error(`Processor ${targetProc} not found in factory`);
}

async function findExistingCircuit(rpcUrls, proc, owner, netlistHex) {
  const nextId = Number(decodeUintResult(await ethCall(rpcUrls, proc, S.nextId)));
  const want = netlistHex.toLowerCase();
  for (let id = nextId - 1; id >= Math.max(1, nextId - 50); id--) {
    try {
      const nl = '0x' + Array.from(decodeBytesResult(await ethCall(rpcUrls, proc, SEL.netlist + encUint(id))), (b) => b.toString(16).padStart(2, '0')).join('');
      if (nl !== want) continue;
      const curOwner = decodeAddressResult(await ethCall(rpcUrls, proc, S.ownerOf + encUint(id)));
      if (curOwner === owner) return id;
    } catch {
      // ignore missing IDs
    }
  }
  return null;
}

async function ethCallRetry(rpcUrls, to, data, attempts = 5) {
  let lastErr;
  for (let i = 0; i < attempts; i++) {
    try {
      return await ethCall(rpcUrls, to, data);
    } catch (e) {
      lastErr = e;
      await new Promise((r) => setTimeout(r, 250 * (i + 1)));
    }
  }
  throw lastErr;
}

async function verifyAll1024OnChain(rpcUrls, proc, circuitId, netlistHex) {
  const readRpcs = rpcUrls[0].includes('127.0.0.1') || rpcUrls[0].includes('localhost')
    ? rpcUrls
    : [...new Set([...rpcUrls, 'https://xlayerrpc.okx.com'])];

  const nlBytes = decodeBytesResult(await ethCallRetry(readRpcs, proc, SEL.netlist + encUint(circuitId)));
  const storedHex = '0x' + Array.from(nlBytes, (b) => b.toString(16).padStart(2, '0')).join('');
  if (storedHex !== netlistHex.toLowerCase()) {
    throw new Error(`On-chain netlist mismatch for circuit #${circuitId}`);
  }
  const info = decodeCircuitInfo(await ethCallRetry(readRpcs, proc, SEL.circuitInfo + encUint(circuitId)));
  if (info.nIn !== 10 || info.nOut !== 4 || info.nState !== 0 || info.gateCount !== 26) {
    throw new Error(`Unexpected circuitInfo: ${JSON.stringify(info)}`);
  }

  const batch = 8;
  for (let start = 0; start < 1024; start += batch) {
    const checks = [];
    for (let m = start; m < Math.min(1024, start + batch); m++) {
      const packed = new Uint8Array([m & 0xff, (m >> 8) & 0xff]);
      const data = encodeCall(SEL.eval, [encUint(circuitId), { dyn: encDynBytes(packed) }]);
      checks.push(
        ethCallRetry(readRpcs, proc, data).then((ret) => {
          const out = decodeBytesResult(ret);
          const local = evalTap02Local(m, netlistHex);
          if (out.length !== 1 || out[0] !== local.outByte) {
            throw new Error(`On-chain eval mismatch at mask=${m}: got ${out[0]} expected ${local.outByte}`);
          }
        })
      );
    }
    await Promise.all(checks);
  }
}

async function main() {
  const circuitSpec = JSON.parse(fs.readFileSync(path.join(ROOT, 'circuit', 'device-grading.json'), 'utf8'));
  const netlistHex = circuitSpec.netlist;
  const expectedNetlistHash = keccakHex(Uint8Array.from(Buffer.from(netlistHex.slice(2), 'hex')));
  const rpcUrls = [RPC_URL];

  // Local exhaustive sanity check before touching RPC
  for (let m = 0; m < 1024; m++) evalTap02Local(m, netlistHex);

  const chainIdHex = await rpcRequest(rpcUrls, 'eth_chainId', []);
  const chainId = parseInt(chainIdHex, 16);
  const clientVersion = await rpcRequest(rpcUrls, 'web3_clientVersion', []).catch(() => 'unknown');
  const isAnvil = /anvil/i.test(clientVersion) && isLoopback(RPC_URL);
  const network = isAnvil ? 'fork' : `xlayer-${chainId}`;
  const statePath = path.join(ROOT, 'deployments', isAnvil ? 'fork.json' : 'xlayer.json');
  const state = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, 'utf8')) : {};

  const { addr: deployer, authArgs } = getSigner();
  const [balanceHex, gasPriceHex, prioHex] = await Promise.all([
    rpcRequest(rpcUrls, 'eth_getBalance', [deployer, 'latest']),
    rpcRequest(rpcUrls, 'eth_gasPrice', []),
    rpcRequest(rpcUrls, 'eth_maxPriorityFeePerGas', []).catch(() => '0x1'),
  ]);
  const balanceWei = BigInt(balanceHex);
  const gasPriceWei = BigInt(gasPriceHex);
  const prioWei = BigInt(prioHex || '0x1');
  const maxFeeWei = (gasPriceWei * 125n) / 100n + prioWei;
  const feeArgs = ['--gas-price', maxFeeWei.toString(), '--priority-gas-price', prioWei.toString()];
  const isCpu = decodeUintResult(await ethCall(rpcUrls, FACTORY, S.isCPU + encAddr(PROCESSOR))) !== 0n;
  if (!isCpu) throw new Error(`${PROCESSOR} is not a registered TapeOut processor`);

  const cpuIndex = await findCpuIndex(rpcUrls, PROCESSOR);
  const transistors = decodeAddressResult(await ethCall(rpcUrls, PROCESSOR, S.transistors));
  const tapeoutFee = decodeUintResult(await ethCall(rpcUrls, PROCESSOR, S.TAPEOUT_FEE));
  const mintPrice = decodeUintResult(await ethCall(rpcUrls, transistors, S.mintPrice));
  const protocolFee = decodeUintResult(await ethCall(rpcUrls, transistors, S.protocolFee).catch(() => '0x0'));
  const nandHave = decodeUintResult(await ethCall(rpcUrls, transistors, S.balanceOf1155 + encAddr(deployer) + encUint(0)));

  let circuitId = state.circuitId ? Number(state.circuitId) : await findExistingCircuit(rpcUrls, PROCESSOR, deployer, netlistHex);
  const needNand = circuitId ? 0n : (BigInt(circuitSpec.gateCount) > nandHave ? BigInt(circuitSpec.gateCount) - nandHave : 0n);
  const mintValue = needNand > 0n ? needNand * mintPrice + protocolFee : 0n;
  const tapeValue = circuitId ? 0n : tapeoutFee;
  const totalFee = mintValue + tapeValue;

  console.log(`Network:         ${network} (chainId=${chainId}, client=${clientVersion})`);
  console.log(`Deployer:        ${deployer} (balance=${fmtOkb(balanceWei)})`);
  console.log(`Processor:       ${PROCESSOR} (index=${cpuIndex}, transistors=${transistors})`);
  console.log(`Circuit:         ${circuitSpec.gateCount} NAND, netlistKeccak=${expectedNetlistHash}`);
  console.log(`Existing ID:     ${circuitId ? '#' + circuitId : 'none (will mint & tapeout)'}`);
  console.log(`Need NAND:       ${needNand} (have ${nandHave}), mintValue=${fmtOkb(mintValue)}`);
  console.log(`TapeOut Fee:     ${fmtOkb(tapeValue)}`);
  console.log(`Total Direct:    ${fmtOkb(totalFee)} + gas`);
  console.log(`DeviceLedger:    ${state.deviceLedger || 'will deploy'}`);

  if (!SEND) {
    console.log('\nDRY RUN ONLY — nothing was sent or written. Set SEND=1 (plus CONFIRM_MAINNET=yes on mainnet) to execute.');
    return;
  }

  if (!isAnvil && process.env.CONFIRM_MAINNET !== 'yes') {
    throw new Error('Mainnet/live deployment requires CONFIRM_MAINNET=yes in addition to SEND=1');
  }
  if (balanceWei <= totalFee) {
    throw new Error(`Insufficient OKB balance: need > ${fmtOkb(totalFee)}, have ${fmtOkb(balanceWei)}`);
  }

  const save = () => {
    fs.mkdirSync(path.dirname(statePath), { recursive: true });
    fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n');
  };

  Object.assign(state, {
    network,
    chainId,
    rpcUrl: isAnvil ? RPC_URL : 'https://rpc.xlayer.tech',
    processor: PROCESSOR,
    processorIndex: cpuIndex,
    transistors,
    expectedNetlistHash,
    deployer,
    shopName: SHOP_NAME,
    txs: state.txs || {},
  });

  if (needNand > 0n) {
    console.log(`\n[1/3] Minting ${needNand} NAND transistors (${fmtOkb(mintValue)})...`);
    const rc = sendTx(authArgs, transistors, 'mint(uint256,uint256)', ['0', needNand.toString()], mintValue, feeArgs);
    state.txs.mintNand = rc.transactionHash;
    save();
    console.log(`  tx=${rc.transactionHash}`);
  }

  if (!circuitId) {
    console.log(`\n[2/3] Taping out grading circuit (${fmtOkb(tapeValue)})...`);
    const rc = sendTx(authArgs, PROCESSOR, 'tapeout(bytes,uint32,uint32)', [netlistHex, '10', '4'], tapeValue, feeArgs);
    state.txs.tapeout = rc.transactionHash;
    const transferTopic = keccakHex('Transfer(address,address,uint256)').toLowerCase();
    const log = (rc.logs || []).find((l) => l.address.toLowerCase() === PROCESSOR && l.topics?.[0]?.toLowerCase() === transferTopic);
    if (log) {
      circuitId = Number(BigInt(log.topics[3]));
    } else {
      circuitId = await findExistingCircuit(rpcUrls, PROCESSOR, deployer, netlistHex);
    }
    if (!circuitId) throw new Error('Could not resolve taped-out circuitId');
    state.circuitId = String(circuitId);
    state.tapeName = `${circuitId}.${AREA_XLAYER}.${cpuIndex}.tape`;
    state.dewebPublished = false;
    state.dewebUrl = '';
    save();
    console.log(`  circuitId=#${circuitId} (${state.tapeName}), tx=${rc.transactionHash}`);
  }

  console.log(`\nVerifying all 1,024 inputs against on-chain processor.eval(${circuitId}, ...)...`);
  await verifyAll1024OnChain(rpcUrls, PROCESSOR, circuitId, netlistHex);
  console.log('  PASS: 1024/1024 on-chain evals match local TAP-02 netlist!');

  if (!state.deviceLedger) {
    console.log('\n[3/3] Deploying DeviceLedger.sol via forge create...');
    const createOut = execFileSync(
      'forge',
      [
        'create',
        'src/DeviceLedger.sol:DeviceLedger',
        '--rpc-url',
        RPC_URL,
        '--broadcast',
        '--json',
        ...feeArgs,
        ...authArgs,
        '--constructor-args',
        PROCESSOR,
        String(circuitId),
        expectedNetlistHash,
        deployer,
        SHOP_NAME,
      ],
      { cwd: ROOT, encoding: 'utf8' }
    ).trim();
    const deployed = JSON.parse(createOut);
    state.deviceLedger = deployed.deployedTo.toLowerCase();
    state.txs.deployDeviceLedger = deployed.transactionHash;
    save();
    console.log(`  DeviceLedger=${state.deviceLedger}, tx=${deployed.transactionHash}`);
  }

  console.log(`\nDeployment complete -> ${path.relative(ROOT, statePath)}`);
}

main().catch((err) => {
  console.error('\nFAILED: ' + err.message);
  process.exit(1);
});
