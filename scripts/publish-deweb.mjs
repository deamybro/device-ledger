/**
 * Publishes dist/deweb/index.html to TapeOut DeWEB on X Layer (or local Anvil fork).
 *
 * Dry run (checks pinned implementations, reads Opener.FEE/monthlyFee, prints cost):
 *   DEPLOYER_KEY=0x... node scripts/publish-deweb.mjs
 *
 * Local fork publish:
 *   RPC_URL=http://127.0.0.1:8549 DEPLOYER_KEY=0x... SEND=1 node scripts/publish-deweb.mjs
 *
 * Mainnet publish:
 *   DEPLOYER_KEY=0x... SEND=1 CONFIRM_MAINNET=yes node scripts/publish-deweb.mjs
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadDotEnv } from './lib-env.mjs';
import { keccakHex } from '../web/src/keccak.js';
import {
  encUint,
  encAddr,
  encDynString,
  encodeCall,
  decodeAddressResult,
  decodeBoolResult,
  decodeBytesResult,
  decodeUintResult,
  ethCall,
  rpcRequest,
} from '../web/src/chain.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
loadDotEnv(ROOT);
const OPENER = '0x536adD8F30f03b69f6fbF29d425A816A0dC50106'.toLowerCase();
const SITES = '0xd6EFb7adCc9c83dC4924Ad56f6a8E4e969b9ADB6'.toLowerCase();
const BINDING = '0x68809Fd2fb343aA57D0aeB7f33Defe477c9666f9'.toLowerCase();
const IMPL_SLOT = '0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc';
const PINNED_IMPL = {
  [SITES]: '0xa85c4143d1d4a77f54b8e4ecc9e6d1418afea45f',
  [BINDING]: '0x5ebf29b80789e548907c707530c3c7607c4347df',
};
// Keep chunks <= 12,000 bytes (24,000 hex chars) so Windows CreateProcess 32,767-char limit is never hit by cast send.
const CHUNK_SIZE = 12_000;
const MONTHS = BigInt(process.env.MONTHS || 3);
const RPC_URL = process.env.RPC_URL || process.env.XLAYER_RPC_URL || 'https://rpc.xlayer.tech';
const SEND = process.env.SEND === '1';

const S = {
  ownerOf: keccakHex('ownerOf(uint256)').slice(0, 10),
  openFee: keccakHex('FEE()').slice(0, 10),
  accountOf: keccakHex('accountOf(address,uint256)').slice(0, 10),
  isOpened: keccakHex('isOpened(address,uint256)').slice(0, 10),
  fileInfo: keccakHex('fileInfo(address,string)').slice(0, 10),
  read: keccakHex('read(address,string)').slice(0, 10),
  fallbackPath: keccakHex('fallbackPath(address)').slice(0, 10),
  monthlyFee: keccakHex('monthlyFee()').slice(0, 10),
  isLive: keccakHex('isLive(string,address)').slice(0, 10),
  isContainerLive: keccakHex('isContainerLive(address)').slice(0, 10),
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

function sendTx(authArgs, to, sig, args, valueWei = 0n) {
  const cmdArgs = ['send', to, sig, ...args];
  if (valueWei > 0n) cmdArgs.push('--value', valueWei.toString());
  cmdArgs.push('--rpc-url', RPC_URL, '--json', ...authArgs);
  const rc = JSON.parse(castCmd(cmdArgs));
  if (Number(rc.status) !== 1) throw new Error(`Tx reverted: ${rc.transactionHash}`);
  return rc;
}

const fmtOkb = (wei) => (Number(wei) / 1e18).toFixed(6).replace(/0+$/, '').replace(/\.$/, '') + ' OKB';

async function main() {
  const rpcUrls = [RPC_URL];
  const clientVersion = await rpcRequest(rpcUrls, 'web3_clientVersion', []).catch(() => 'unknown');
  const isAnvil = /anvil/i.test(clientVersion) && isLoopback(RPC_URL);
  const target = isAnvil ? 'fork' : 'xlayer';
  const depPath = path.join(ROOT, 'deployments', `${target}.json`);
  if (!fs.existsSync(depPath)) {
    throw new Error(`Missing ${path.relative(ROOT, depPath)}. Run scripts/deploy.mjs first.`);
  }
  const dep = JSON.parse(fs.readFileSync(depPath, 'utf8'));
  if (!dep.processor || !dep.circuitId || !dep.deviceLedger) {
    throw new Error('Deployment file missing processor, circuitId, or deviceLedger');
  }

  // Rebuild dist/deweb embedding this deployment
  execFileSync(process.execPath, ['scripts/build-web.mjs'], {
    cwd: ROOT,
    env: { ...process.env, DEPLOYMENT: target },
    stdio: 'inherit',
  });

  const htmlBytes = fs.readFileSync(path.join(ROOT, 'dist', 'deweb', 'index.html'));
  const shaHex = '0x' + crypto.createHash('sha256').update(htmlBytes).digest('hex');
  const chunks = [];
  for (let i = 0; i < htmlBytes.length; i += CHUNK_SIZE) {
    chunks.push('0x' + htmlBytes.subarray(i, i + CHUNK_SIZE).toString('hex'));
  }

  // Check pinned DeWEB contract implementations
  for (const addr of [SITES, BINDING]) {
    const slotVal = await rpcRequest(rpcUrls, 'eth_getStorageAt', [addr, IMPL_SLOT, 'latest']);
    const impl = '0x' + slotVal.slice(-40).toLowerCase();
    if (impl !== PINNED_IMPL[addr]) {
      throw new Error(`Contract ${addr} implementation is ${impl}, expected TapeKit pin ${PINNED_IMPL[addr]}`);
    }
  }

  const { addr: deployer, authArgs } = getSigner();
  const holder = decodeAddressResult(await ethCall(rpcUrls, dep.processor, S.ownerOf + encUint(dep.circuitId)));
  if (holder !== deployer) {
    throw new Error(`Circuit #${dep.circuitId} is owned by ${holder}, not signer ${deployer}`);
  }

  const container = decodeAddressResult(await ethCall(rpcUrls, OPENER, S.accountOf + encAddr(dep.processor) + encUint(dep.circuitId)));
  const opened = decodeBoolResult(await ethCall(rpcUrls, OPENER, S.isOpened + encAddr(dep.processor) + encUint(dep.circuitId)));
  const openFee = opened ? 0n : decodeUintResult(await ethCall(rpcUrls, OPENER, S.openFee));
  const monthlyFee = decodeUintResult(await ethCall(rpcUrls, BINDING, S.monthlyFee));
  const tapeName = dep.tapeName || `${dep.circuitId}.2.${dep.processorIndex}.tape`;
  const bindFee = monthlyFee * MONTHS;
  const totalFee = openFee + bindFee;

  console.log(`Target:          ${target} (${RPC_URL})`);
  console.log(`Circuit:         ${dep.processor} #${dep.circuitId} (${tapeName})`);
  console.log(`Container:       ${container} (opened=${opened})`);
  console.log(`Payload:         ${htmlBytes.length} bytes (${chunks.length} chunks), sha256=${shaHex}`);
  console.log(`Open Fee:        ${fmtOkb(openFee)}`);
  console.log(`Bind Fee:        ${fmtOkb(bindFee)} (${MONTHS} months)`);
  console.log(`DeWEB Gateway:   https://${dep.circuitId}-2-${dep.processorIndex}.tapekit.org/`);

  if (!SEND) {
    console.log('\nDRY RUN ONLY — nothing was sent. Set SEND=1 (plus CONFIRM_MAINNET=yes on mainnet) to publish.');
    return;
  }
  if (!isAnvil && process.env.CONFIRM_MAINNET !== 'yes') {
    throw new Error('Mainnet DeWEB publishing requires CONFIRM_MAINNET=yes in addition to SEND=1');
  }

  if (!opened) {
    console.log(`\n[1/4] Opening ERC-6551 container (${fmtOkb(openFee)})...`);
    const rc = sendTx(authArgs, OPENER, 'open(address,uint256)', [dep.processor, String(dep.circuitId)], openFee);
    dep.txs.openContainer = rc.transactionHash;
  }

  console.log(`\n[2/4] Uploading index.html in ${chunks.length} chunk(s) to SiteRegistry...`);
  const rc0 = sendTx(authArgs, SITES, 'putFile(address,string,string,bytes32,bytes)', [
    container,
    'index.html',
    'text/html; charset=utf-8',
    shaHex,
    chunks[0],
  ]);
  dep.txs.putFile = rc0.transactionHash;

  for (let i = 1; i < chunks.length; i++) {
    const rc = sendTx(authArgs, SITES, 'appendChunk(address,string,uint256,bytes)', [
      container,
      'index.html',
      String(i),
      chunks[i],
    ]);
    dep.txs[`appendChunk_${i}`] = rc.transactionHash;
  }

  console.log('\n[3/4] Setting SPA fallbackPath to index.html and verifying stored SHA-256...');
  const rcFb = sendTx(authArgs, SITES, 'setFallback(address,string)', [container, 'index.html']);
  dep.txs.setFallback = rcFb.transactionHash;

  const storedBytes = decodeBytesResult(
    await ethCall(rpcUrls, SITES, encodeCall(S.read, [encAddr(container), { dyn: encDynString('index.html') }]))
  );
  const storedSha = '0x' + crypto.createHash('sha256').update(storedBytes).digest('hex');
  if (storedSha !== shaHex || storedBytes.length !== htmlBytes.length) {
    throw new Error(`Stored DeWEB file mismatch: got sha=${storedSha} len=${storedBytes.length}`);
  }
  console.log(`  Verified SiteRegistry bytes match local SHA-256 (${storedSha})!`);

  console.log(`\n[4/4] Activating ${tapeName} for ${MONTHS} month(s) (${fmtOkb(bindFee)})...`);
  const rcBind = sendTx(
    authArgs,
    BINDING,
    'bind(string,address,uint256)',
    [tapeName, container, String(MONTHS)],
    bindFee
  );
  dep.txs.bindDomain = rcBind.transactionHash;

  const live = decodeBoolResult(
    await ethCall(rpcUrls, BINDING, encodeCall(S.isLive, [{ dyn: encDynString(tapeName) }, encAddr(container)]))
  );
  const cLive = decodeBoolResult(await ethCall(rpcUrls, BINDING, S.isContainerLive + encAddr(container)));
  if (!live || !cLive) {
    throw new Error(`DomainBinding check failed: isLive=${live}, isContainerLive=${cLive}`);
  }

  dep.container = container;
  dep.tapeName = tapeName;
  dep.dewebUrl = `https://${dep.circuitId}-2-${dep.processorIndex}.tapekit.org/`;
  dep.dewebSha256 = shaHex;
  fs.writeFileSync(depPath, JSON.stringify(dep, null, 2) + '\n');

  console.log(`\nDONE! DeWEB verified live -> ${dep.dewebUrl}`);
}

main().catch((err) => {
  console.error('\nFAILED: ' + err.message);
  process.exit(1);
});
