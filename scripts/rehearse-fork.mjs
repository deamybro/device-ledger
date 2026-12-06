/**
 * End-to-end X Layer mainnet fork rehearsal (zero real funds spent).
 * Spawns a local Anvil fork of X Layer (chain 196), runs:
 *   1. Mint 26 NAND + tapeout on real Genesis CPU X + verify all 1,024 eval() calls
 *   2. Deploy DeviceLedger.sol
 *   3. Record Inspection (A) -> Repair (B) -> Resale (C) and decode via web/src/chain.js
 *   4. Publish dist/deweb/index.html to SiteRegistry + DomainBinding via Opener
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { keccakHex } from '../web/src/keccak.js';
import {
  SEL,
  encBytes32,
  encodeCall,
  decodeDeviceRecord,
  decodeDeviceHistory,
  ethCall,
  rpcRequest,
} from '../web/src/chain.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 18549;
const FORK_RPC = `http://127.0.0.1:${PORT}`;
const UPSTREAM = process.env.XLAYER_UPSTREAM_RPC || 'https://rpc.xlayer.tech';
// Anvil public deterministic test account #2 (never used on mainnet)
const TEST_ADDR = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
const TEST_KEY = '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a';

async function waitForAnvil() {
  for (let i = 0; i < 60; i++) {
    try {
      const id = await rpcRequest([FORK_RPC], 'eth_chainId', []);
      if (parseInt(id, 16) === 196) return;
    } catch {
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  throw new Error('Anvil fork did not become ready in time');
}

async function main() {
  const forkState = path.join(ROOT, 'deployments', 'fork.json');
  if (fs.existsSync(forkState)) fs.unlinkSync(forkState);

  console.log(`Starting local Anvil fork of X Layer (${UPSTREAM}) on ${FORK_RPC}...`);
  const anvil = spawn('anvil', ['--fork-url', UPSTREAM, '--chain-id', '196', '--port', String(PORT), '--no-rate-limit', '--silent'], {
    cwd: ROOT,
    stdio: 'ignore',
  });

  try {
    await waitForAnvil();
    // Fund test account #2 with 1.0 OKB on the local fork
    await rpcRequest([FORK_RPC], 'anvil_setBalance', [TEST_ADDR, '0xDE0B6B3A7640000']);
    const startBal = BigInt(await rpcRequest([FORK_RPC], 'eth_getBalance', [TEST_ADDR, 'latest']));

    const env = { ...process.env, RPC_URL: FORK_RPC, DEPLOYER_KEY: TEST_KEY, SEND: '1' };
    console.log('\n=== Step 1: deploy.mjs (circuit + 1024 evals + DeviceLedger) ===');
    execFileSync(process.execPath, ['scripts/deploy.mjs'], { cwd: ROOT, env, stdio: 'inherit' });

    const dep = JSON.parse(fs.readFileSync(forkState, 'utf8'));
    const ledger = dep.deviceLedger;
    const deviceHash = keccakHex('DeviceLedger:device:v1:356938035643809');

    console.log('\n=== Step 2: Record Inspection (A) -> Repair (B) -> Resale (C) ===');
    const evArgs = [
      ['0', 'iPhone 13 Pro 256GB', String(0x07f), keccakHex('ev1'), 'Initial inspection: all OEM'],
      ['1', '', String(0x27d), keccakHex('ev2'), 'Disclosed aftermarket OLED screen'],
      ['2', '', String(0x2fd), keccakHex('ev3'), 'Resale check: water damage found'],
    ];
    for (const [evType, model, mask, evHash, note] of evArgs) {
      execFileSync(
        'cast',
        [
          'send',
          ledger,
          'recordEvent(bytes32,uint8,string,uint16,bytes32,string)',
          deviceHash,
          evType,
          model,
          mask,
          evHash,
          note,
          '--rpc-url',
          FORK_RPC,
          '--private-key',
          TEST_KEY,
        ],
        { cwd: ROOT, stdio: 'inherit' }
      );
    }

    // Verify web/src/chain.js ABI decoding against live forked EVM
    const rec = decodeDeviceRecord(await ethCall([FORK_RPC], ledger, encodeCall(SEL.getDevice, [encBytes32(deviceHash)])));
    const hist = decodeDeviceHistory(await ethCall([FORK_RPC], ledger, encodeCall(SEL.getHistory, [encBytes32(deviceHash)])));
    if (!rec.exists || rec.grade !== 3 || rec.warranty !== false || hist.length !== 3) {
      throw new Error(`ABI check failed: rec=${JSON.stringify(rec)} histLen=${hist.length}`);
    }
    if (hist[0].grade !== 1 || hist[1].grade !== 2 || hist[2].grade !== 3) {
      throw new Error(`History grades mismatch: ${hist.map((h) => h.grade)}`);
    }
    console.log(`  Verified frontend ABI decoder on fork: model="${rec.model}", grades=[${hist.map((h) => h.grade).join(',')}], final warranty=${rec.warranty}`);

    console.log('\n=== Step 3: publish-deweb.mjs (Opener + SiteRegistry + DomainBinding) ===');
    execFileSync(process.execPath, ['scripts/publish-deweb.mjs'], { cwd: ROOT, env, stdio: 'inherit' });

    const endBal = BigInt(await rpcRequest([FORK_RPC], 'eth_getBalance', [TEST_ADDR, 'latest']));
    const spent = startBal - endBal;
    console.log(`\n=== FORK REHEARSAL PASSED ===`);
    console.log(`Total OKB spent (circuit + contract + 3 events + DeWEB open/upload/bind): ${(Number(spent) / 1e18).toFixed(6)} OKB`);
  } finally {
    anvil.kill();
  }
}

main().catch((err) => {
  console.error('\nREHEARSAL FAILED:', err);
  process.exit(1);
});
