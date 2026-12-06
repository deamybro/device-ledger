import { keccakHex, toChecksumAddress } from './keccak.js';
import { CIRCUIT_INPUTS, GRADING_NETLIST_HEX, evalTap02Local, packMaskToBytes } from './tap02.js';
import { renderQrSvg } from './qr.js';
import {
  SEL,
  encUint,
  encBool,
  encAddr,
  encBytes32,
  encDynBytes,
  encDynString,
  encodeCall,
  decodeAddressResult,
  decodeBoolResult,
  decodeBytesResult,
  decodeCircuitInfo,
  decodeDeviceHistory,
  decodeDeviceRecord,
  decodeStringResult,
  decodeUintResult,
  ethCall,
  rpcRequest,
  getInjectedWallet,
} from './chain.js';

const EVENT_NAMES = ['Inspection', 'Repair', 'Resale'];

const DEMO_PASSPORT = {
  isDemo: true,
  deviceIdHash: '0x6a9d82f1b43e0c7f5194d08c28a51f7b9e63d2c4a10873b6f9d1245c7e8031a2',
  record: {
    exists: true,
    grade: 2,
    warranty: true,
    inputsMask: 0x27d, // battery=1(>=85), screen_original=0, display=1, camera=1, bio=1, net=1, chg=1, water=0, other_nonorig=0, repairs_disclosed=1
    updatedAt: 1796472000,
    lastShop: '0x1111111111111111111111111111111111111111',
    lastShopName: 'DEMO Shop · Ikeja Certified Mobile Hub',
    circuitId: 'DEMO',
    evidenceHash: '0x94c3102b8e2f4a7180c39e14f2d987b56b13c40d291a8b6f750e319ca820f4e1',
    model: 'iPhone 13 Pro 256GB (DEMO DATA)',
  },
  history: [
    {
      eventType: 0,
      shop: '0x1111111111111111111111111111111111111111',
      shopName: 'DEMO Shop · Ikeja Certified Mobile Hub',
      grade: 1,
      warranty: true,
      inputsMask: 0x07f,
      timestamp: 1793880000,
      circuitId: 'DEMO',
      evidenceHash: '0x4120a7c9e6d812340987fedcba65432100112233445566778899aabbccddeeff',
      note: 'Initial trade-in inspection: all OEM parts, battery 91%. (DEMO)',
    },
    {
      eventType: 1,
      shop: '0x2222222222222222222222222222222222222222',
      shopName: 'DEMO Shop · Computer Village Repair Lab',
      grade: 2,
      warranty: true,
      inputsMask: 0x27d,
      timestamp: 1796472000,
      circuitId: 'DEMO',
      evidenceHash: '0x94c3102b8e2f4a7180c39e14f2d987b56b13c40d291a8b6f750e319ca820f4e1',
      note: 'Disclosed replacement OLED screen after drop; Face ID & TrueTone tested OK. (DEMO)',
    },
  ],
};

const $ = (sel) => document.querySelector(sel);
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function shortHex(h, head = 10, tail = 8) {
  if (!h || h.length <= head + tail + 2) return h || '';
  return `${h.slice(0, head)}…${h.slice(-tail)}`;
}

function fmtDate(ts) {
  if (!ts) return '—';
  try {
    return new Date(Number(ts) * 1000).toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
  } catch {
    return String(ts);
  }
}

export function hashDeviceIdentifier(raw) {
  const clean = String(raw || '').trim();
  if (/^0x[0-9a-fA-F]{64}$/.test(clean)) return clean.toLowerCase();
  if (!clean) return '';
  return keccakHex('DeviceLedger:device:v1:' + clean.toUpperCase());
}

async function sha256FileHex(file) {
  const buf = await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buf);
  return '0x' + Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

const state = {
  cfg: null,
  tab: 'passport',
  passport: null,
  replayMask: 0x07f,
  replayResult: null,
  wallet: null,
  account: null,
  isRegisteredShop: false,
  shopName: '',
  isOwner: false,
  inspectFiles: [],
  evidenceBundle: null,
  evidenceHash: '0x' + '0'.repeat(64),
  lastSubmittedDeviceHash: null,
  lastTxHash: null,
};

async function loadConfig() {
  const cfg = await (await fetch('./config.json', { cache: 'no-store' })).json();
  const params = new URLSearchParams(location.search);
  const rpcOverride = params.get('rpc');
  if (rpcOverride && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?/.test(rpcOverride)) {
    cfg.rpcUrls = [rpcOverride];
  }
  const ledgerOverride = params.get('ledger');
  if (ledgerOverride && /^0x[0-9a-fA-F]{40}$/.test(ledgerOverride)) {
    cfg.deviceLedger = ledgerOverride;
  }
  state.cfg = cfg;
}

function getDeviceParam() {
  const q = new URLSearchParams(location.search).get('device');
  if (q && /^0x[0-9a-fA-F]{64}$/.test(q)) return q.toLowerCase();
  const hash = location.hash || '';
  const m = hash.match(/device=(0x[0-9a-fA-F]{64})/i);
  return m ? m[1].toLowerCase() : null;
}

function buildPassportUrl(deviceHash) {
  const base = state.cfg?.dewebUrl ? state.cfg.dewebUrl.replace(/\/$/, '') : `${location.origin}${location.pathname}`;
  return `${base}?device=${deviceHash}`;
}

function hasLiveContract() {
  return /^0x[0-9a-fA-F]{40}$/.test(state.cfg?.deviceLedger || '');
}

function hasLiveCircuit() {
  return /^0x[0-9a-fA-F]{40}$/.test(state.cfg?.processor || '') && /^[1-9][0-9]*$/.test(String(state.cfg?.circuitId || ''));
}

async function fetchPassportFromChain(deviceIdHash) {
  if (!hasLiveContract()) {
    throw new Error('DeviceLedger contract address is not configured for this build yet. Load Demo Data or configure deployment.');
  }
  const rpc = state.cfg.rpcUrls;
  const ledger = state.cfg.deviceLedger;
  const recHex = await ethCall(rpc, ledger, encodeCall(SEL.getDevice, [encBytes32(deviceIdHash)]));
  const rec = decodeDeviceRecord(recHex);
  if (!rec.exists) {
    return { notFound: true, deviceIdHash };
  }
  const [histHex, pinHex, lastShopNameHex] = await Promise.all([
    ethCall(rpc, ledger, encodeCall(SEL.getHistory, [encBytes32(deviceIdHash)])),
    ethCall(rpc, ledger, SEL.verifyCircuitPin),
    ethCall(rpc, ledger, encodeCall(SEL.shopNames, [encAddr(rec.lastShop)])),
  ]);
  const history = decodeDeviceHistory(histHex);
  const pinOk = decodeBoolResult(pinHex);
  const lastShopName = decodeStringResult(lastShopNameHex);
  const uniqueShops = [...new Set(history.map((h) => h.shop))];
  const shopNameMap = { [rec.lastShop]: lastShopName };
  await Promise.all(
    uniqueShops
      .filter((s) => !(s in shopNameMap))
      .map(async (s) => {
        const res = await ethCall(rpc, ledger, encodeCall(SEL.shopNames, [encAddr(s)]));
        shopNameMap[s] = decodeStringResult(res);
      })
  );
  for (const h of history) h.shopName = shopNameMap[h.shop] || '';
  rec.lastShopName = lastShopName;

  return {
    isDemo: false,
    deviceIdHash,
    record: rec,
    history,
    pinOk,
  };
}

async function runReplay(mask) {
  const local = evalTap02Local(mask, GRADING_NETLIST_HEX);
  let onChain = null;
  let onChainError = null;
  if (hasLiveCircuit()) {
    try {
      const packed = packMaskToBytes(mask);
      const calldata = encodeCall(SEL.eval, [encUint(state.cfg.circuitId), { dyn: encDynBytes(packed) }]);
      const ret = await ethCall(state.cfg.rpcUrls, state.cfg.processor, calldata);
      const outBytes = decodeBytesResult(ret);
      if (outBytes.length > 0) {
        const b = outBytes[0];
        onChain = {
          grade: (b & 1) ? 'A' : (b & 2) ? 'B' : 'C',
          gradeCode: (b & 1) ? 1 : (b & 2) ? 2 : 3,
          warranty: (b & 8) !== 0,
          outByte: b,
        };
      }
    } catch (e) {
      onChainError = e.message;
    }
  }
  state.replayResult = { mask, local, onChain, onChainError };
  renderReplayOutput();
}

function gradeBadge(gradeCode) {
  const letter = gradeCode === 1 ? 'A' : gradeCode === 2 ? 'B' : 'C';
  return `<span class="badge grade-${letter}">Grade ${letter}</span>`;
}

function renderReplayOutput() {
  const el = $('#replay-output');
  if (!el || !state.replayResult) return;
  const { mask, local, onChain, onChainError } = state.replayResult;
  const rec = state.passport?.record;
  const recordedMatchesLocal = rec && rec.inputsMask === mask
    ? (rec.grade === local.gradeCode && rec.warranty === local.warranty)
    : null;

  let chainHtml = '<span class="muted">Live circuit replay unavailable (circuit not deployed/configured in this build)</span>';
  if (onChain) {
    const match = onChain.outByte === local.outByte;
    chainHtml = `<b>Grade ${onChain.grade}</b> · Warranty: <b>${onChain.warranty ? 'Eligible' : 'Not Eligible'}</b> · Raw byte <code>0x${onChain.outByte.toString(16).padStart(2, '0')}</code> · ${
      match ? '<span style="color:var(--grade-a)">Matches local TAP-02 netlist</span>' : '<span style="color:var(--grade-c)">MISMATCH</span>'
    }`;
  } else if (onChainError) {
    chainHtml = `<span style="color:var(--grade-b)">X Layer eval error: ${esc(onChainError)}</span>`;
  }

  el.innerHTML = `
    <div class="kv-table" style="margin-top:10px">
      <div class="kv-k">Input Mask</div>
      <div class="mono">0x${mask.toString(16).padStart(3, '0')} (${mask} / 1023)</div>
      <div class="kv-k">Local TAP-02 (${local.gateCount} NAND)</div>
      <div><b>Grade ${local.grade}</b> · Warranty: <b>${local.warranty ? 'Eligible' : 'Not Eligible'}</b> · Byte <code>0x${local.outByte.toString(16).padStart(2, '0')}</code></div>
      <div class="kv-k">On-Chain Processor eval()</div>
      <div>${chainHtml}</div>
      ${recordedMatchesLocal !== null ? `
        <div class="kv-k">Stored Record Check</div>
        <div>${recordedMatchesLocal ? '<span style="color:var(--grade-a)">Stored DeviceLedger grade &amp; warranty match replayed circuit output.</span>' : '<span style="color:var(--grade-c)">Stored record differs from replayed circuit!</span>'}</div>
      ` : ''}
    </div>
  `;
}

function renderPassportView() {
  const root = $('#view');
  const p = state.passport;

  const lookupBar = `
    <div class="card">
      <div class="row" style="justify-content:space-between">
        <h2 style="margin:0">Buyer Device Passport</h2>
        <button class="btn secondary" id="btn-demo">Load Sample Passport (DEMO DATA)</button>
      </div>
      <p class="small muted" style="margin:6px 0 12px">Scan a device QR code, or enter its device hash or IMEI/serial (hashed locally in your browser; raw identifiers are never sent on-chain).</p>
      <div class="row">
        <input id="lookup-input" type="text" placeholder="Enter 0x deviceIdHash or IMEI / Serial number..." style="flex:1;min-width:220px" value="${esc(p?.deviceIdHash || '')}" />
        <button class="btn" id="btn-lookup">Verify Passport</button>
      </div>
      <div id="lookup-status" class="status-log"></div>
    </div>
  `;

  if (!p) {
    root.innerHTML = lookupBar + `
      <div class="card">
        <h3>No device selected yet</h3>
        <p class="muted">Open a QR link (<span class="mono">?device=0x...</span>), search above, or click <b>Load Sample Passport (DEMO DATA)</b> to inspect the verification and circuit replay flow.</p>
        <div class="notice" style="margin-top:12px">
          <b>Verification scope:</b> This record proves the grading rule was applied and the record was not altered. It does not prove the inspector was honest.
        </div>
      </div>
    `;
    bindLookupEvents();
    return;
  }

  if (p.notFound) {
    root.innerHTML = lookupBar + `
      <div class="card">
        <h3>No passport found on X Layer</h3>
        <p class="muted">Device hash <span class="mono">${esc(p.deviceIdHash)}</span> has no inspection events recorded on <span class="mono">${esc(state.cfg.deviceLedger)}</span>.</p>
      </div>
    `;
    bindLookupEvents();
    return;
  }

  const r = p.record;
  const letter = r.grade === 1 ? 'A' : r.grade === 2 ? 'B' : 'C';
  const qrUrl = buildPassportUrl(p.deviceIdHash);
  const qrSvg = renderQrSvg(qrUrl);

  const checklistChips = CIRCUIT_INPUTS.map((inp, idx) => {
    const val = (r.inputsMask >> idx) & 1;
    const isGood = inp.negative ? val === 0 : val === 1;
    return `<span class="badge" style="border-color:${isGood ? 'rgba(34,197,94,0.4)' : 'rgba(245,158,11,0.4)'}">${esc(inp.label)}: <b>${val ? 'YES' : 'NO'}</b></span>`;
  }).join('');

  const replayToggles = CIRCUIT_INPUTS.map((inp, idx) => {
    const checked = (state.replayMask >> idx) & 1 ? 'checked' : '';
    return `
      <label class="toggle-item">
        <div>
          <div class="toggle-title">${esc(inp.label)}</div>
          <div class="toggle-help">${esc(inp.help)}</div>
        </div>
        <input type="checkbox" class="replay-bit" data-bit="${idx}" ${checked} />
      </label>
    `;
  }).join('');

  const timelineHtml = p.history.map((ev, i) => `
    <div class="timeline-item">
      <div class="row" style="justify-content:space-between">
        <div class="row">
          <span class="badge">#${i + 1} ${esc(EVENT_NAMES[ev.eventType] || 'Event')}</span>
          ${gradeBadge(ev.grade)}
          <span class="badge">${ev.warranty ? 'Warranty Eligible' : 'No Warranty'}</span>
        </div>
        <span class="small muted">${esc(fmtDate(ev.timestamp))}</span>
      </div>
      <div style="margin-top:8px">${esc(ev.note || 'No note recorded.')}</div>
      <div class="small muted" style="margin-top:6px">
        Shop: ${ev.shopName ? `<b>${esc(ev.shopName)}</b> ` : ''}<span class="mono">${esc(toChecksumAddress(ev.shop))}</span><br/>
        Evidence Hash: <span class="mono">${esc(ev.evidenceHash)}</span> · Circuit ID: <span class="mono">#${esc(ev.circuitId)}</span>
      </div>
    </div>
  `).join('');

  root.innerHTML = lookupBar + `
    <div class="card">
      <div class="row" style="justify-content:space-between;margin-bottom:12px">
        <div class="row">
          ${p.isDemo ? '<span class="badge demo">DEMO DATA</span>' : '<span class="badge" style="color:var(--grade-a)">ON-CHAIN RECORD</span>'}
          <span class="badge">Published, verifiable rule</span>
        </div>
        <span class="small muted">${esc(fmtDate(r.updatedAt))}</span>
      </div>

      <div class="grade-hero">
        <div>
          <div class="muted small">Device Model</div>
          <div style="font-size:22px;font-weight:800">${esc(r.model)}</div>
          <div class="mono muted" style="margin-top:4px">ID Hash: ${esc(p.deviceIdHash)}</div>
        </div>
        <div style="text-align:right">
          <div class="grade-big" style="color:var(--grade-${letter})">GRADE ${letter}</div>
          <div style="font-weight:700;margin-top:4px">${r.warranty ? 'Warranty Eligible' : 'Warranty Not Eligible'}</div>
        </div>
      </div>

      <div class="grid-2" style="margin-top:16px">
        <div>
          <div class="kv-table">
            <div class="kv-k">Latest Shop</div>
            <div>${r.lastShopName ? `<b>${esc(r.lastShopName)}</b><br/>` : ''}<span class="mono">${esc(toChecksumAddress(r.lastShop))}</span></div>
            <div class="kv-k">Last Updated</div>
            <div>${esc(fmtDate(r.updatedAt))}</div>
            <div class="kv-k">Evidence Hash</div>
            <div class="mono">${esc(r.evidenceHash)}</div>
            <div class="kv-k">Processor Address</div>
            <div class="mono">${esc(state.cfg.processor || 'Not set')}</div>
            <div class="kv-k">Circuit ID</div>
            <div class="mono">#${esc(r.circuitId)} ${p.pinOk === true ? '· Netlist pin verified' : p.pinOk === false ? '· Pin mismatch!' : ''}</div>
            <div class="kv-k">Disclosed Repairs</div>
            <div>${((r.inputsMask >> 9) & 1) ? 'Yes (disclosed)' : 'None / undisclosed'}</div>
          </div>
        </div>
        <div style="display:flex;flex-direction:column;align-items:flex-end;gap:8px">
          <div class="qr-box">${qrSvg}</div>
          <button class="btn secondary" id="btn-copy-qr-link" style="font-size:12px;padding:6px 10px">Copy Passport URL</button>
        </div>
      </div>

      <div style="margin-top:14px">
        <div class="small muted" style="margin-bottom:6px;font-weight:600">Recorded Inspection Facts (10 circuit inputs)</div>
        <div class="pill-list">${checklistChips}</div>
      </div>

      <div class="notice warn" style="margin-top:16px">
        <b>Honest Verification Notice:</b> This record proves the grading rule was applied and the record was not altered. It does not prove the inspector was honest.
      </div>
    </div>

    <div class="card">
      <div class="row" style="justify-content:space-between">
        <h3>Replay This Grade (TapeOut TAP-02 Circuit)</h3>
        <div class="row">
          <button class="btn secondary" id="btn-reset-replay">Reset to Recorded Inputs</button>
          <button class="btn" id="btn-run-replay">Replay Circuit</button>
        </div>
      </div>
      <p class="small muted" style="margin:6px 0 12px">Toggle any condition bit to verify how the published 26-NAND TapeOut circuit computes Grade A/B/C and Warranty.</p>
      <div class="toggle-list">${replayToggles}</div>
      <div id="replay-output"></div>
    </div>

    <div class="card">
      <h3>Append-Only History Timeline (${p.history.length})</h3>
      <div class="timeline">${timelineHtml}</div>
    </div>
  `;

  bindLookupEvents();
  $('#btn-copy-qr-link')?.addEventListener('click', async () => {
    await navigator.clipboard?.writeText(qrUrl);
    $('#btn-copy-qr-link').textContent = 'Copied!';
  });
  document.querySelectorAll('.replay-bit').forEach((el) => {
    el.addEventListener('change', () => {
      const bit = Number(el.dataset.bit);
      if (el.checked) state.replayMask |= 1 << bit;
      else state.replayMask &= ~(1 << bit);
      runReplay(state.replayMask);
    });
  });
  $('#btn-reset-replay')?.addEventListener('click', () => {
    state.replayMask = r.inputsMask;
    renderPassportView();
  });
  $('#btn-run-replay')?.addEventListener('click', () => runReplay(state.replayMask));
  runReplay(state.replayMask);
}

function bindLookupEvents() {
  $('#btn-demo')?.addEventListener('click', () => {
    state.passport = DEMO_PASSPORT;
    state.replayMask = DEMO_PASSPORT.record.inputsMask;
    renderPassportView();
  });
  $('#btn-lookup')?.addEventListener('click', async () => {
    const raw = $('#lookup-input').value.trim();
    const h = hashDeviceIdentifier(raw);
    if (!h) {
      $('#lookup-status').textContent = 'Enter a 0x deviceIdHash or an IMEI/serial number.';
      return;
    }
    $('#lookup-status').textContent = `Looking up ${h} on X Layer...`;
    try {
      const res = await fetchPassportFromChain(h);
      state.passport = res;
      if (!res.notFound) state.replayMask = res.record.inputsMask;
      renderPassportView();
    } catch (e) {
      $('#lookup-status').textContent = `Lookup failed: ${e.message}`;
    }
  });
}

function getInspectMaskFromForm() {
  const batPct = Number($('#inp-battery-pct')?.value ?? 90);
  let mask = batPct >= 85 ? 1 : 0;
  for (let i = 1; i < CIRCUIT_INPUTS.length; i++) {
    const el = document.querySelector(`.inspect-bit[data-bit="${i}"]`);
    if (el?.checked) mask |= 1 << i;
  }
  return { mask, batPct };
}

function updateInspectPreview() {
  const rawId = $('#inp-device-id')?.value || '';
  const deviceHash = hashDeviceIdentifier(rawId);
  const hashEl = $('#computed-device-hash');
  if (hashEl) hashEl.textContent = deviceHash || 'Enter IMEI or Serial to hash client-side';

  const { mask, batPct } = getInspectMaskFromForm();
  const batBadge = $('#battery-bit-badge');
  if (batBadge) {
    batBadge.textContent = `battery_ok = ${batPct >= 85 ? '1 (>= 85%)' : '0 (< 85%)'}`;
  }

  const res = evalTap02Local(mask, GRADING_NETLIST_HEX);
  const prevEl = $('#inspect-grade-preview');
  if (prevEl) {
    prevEl.innerHTML = `
      <div class="row" style="justify-content:space-between">
        <div>
          <div class="small muted">Circuit Preview (26 NAND · TAP-02)</div>
          <div style="font-size:24px;font-weight:800;color:var(--grade-${res.grade})">Grade ${res.grade} · ${res.warranty ? 'Warranty Eligible' : 'No Warranty'}</div>
        </div>
        <div class="mono small">mask=0x${mask.toString(16).padStart(3, '0')}</div>
      </div>
    `;
  }
  rebuildEvidenceBundle(deviceHash, mask, batPct);
}

function rebuildEvidenceBundle(deviceHash, mask, batPct) {
  const bundle = {
    version: 1,
    deviceIdHash: deviceHash || null,
    model: ($('#inp-model')?.value || '').trim(),
    eventType: EVENT_NAMES[Number($('#inp-event-type')?.value || 0)],
    batteryPct: batPct,
    inputsMask: mask,
    note: ($('#inp-note')?.value || '').trim(),
    files: state.inspectFiles,
  };
  const canonical = JSON.stringify(bundle);
  state.evidenceBundle = canonical;
  state.evidenceHash = keccakHex(canonical);
  const evEl = $('#computed-evidence-hash');
  if (evEl) evEl.textContent = state.evidenceHash;
}

async function connectWallet() {
  const w = getInjectedWallet();
  if (!w) throw new Error('No browser wallet found. Open in OKX Wallet or MetaMask.');
  state.wallet = w;
  const accts = await w.request({ method: 'eth_requestAccounts' });
  state.account = String(accts[0]).toLowerCase();

  const targetChain = Number(state.cfg.chainId || 196);
  const currentHex = await w.request({ method: 'eth_chainId' });
  if (parseInt(currentHex, 16) !== targetChain) {
    const chainHex = '0x' + targetChain.toString(16);
    try {
      await w.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: chainHex }] });
    } catch (e) {
      if (e.code === 4902) {
        await w.request({
          method: 'wallet_addEthereumChain',
          params: [{
            chainId: chainHex,
            chainName: state.cfg.chainName || 'X Layer',
            nativeCurrency: { name: 'OKB', symbol: 'OKB', decimals: 18 },
            rpcUrls: [state.cfg.rpcUrls[0]],
          }],
        });
      } else throw e;
    }
  }

  if (!state.walletListenersAttached) {
    state.walletListenersAttached = true;
    w.on?.('accountsChanged', () => location.reload());
    w.on?.('chainChanged', () => location.reload());
  }

  if (hasLiveContract()) {
    const rpc = state.cfg.rpcUrls;
    const ledger = state.cfg.deviceLedger;
    const [regHex, nameHex, ownerHex] = await Promise.all([
      ethCall(rpc, ledger, encodeCall(SEL.registeredShops, [encAddr(state.account)])),
      ethCall(rpc, ledger, encodeCall(SEL.shopNames, [encAddr(state.account)])),
      ethCall(rpc, ledger, SEL.owner),
    ]);
    state.isRegisteredShop = decodeBoolResult(regHex);
    state.shopName = decodeStringResult(nameHex);
    state.isOwner = decodeAddressResult(ownerHex) === state.account;
  }
}

async function waitForReceipt(txHash) {
  for (let i = 0; i < 60; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    const rc = await rpcRequest(state.cfg.rpcUrls, 'eth_getTransactionReceipt', [txHash]).catch(() => null);
    if (rc) {
      if (rc.status !== '0x1') throw new Error('Transaction reverted on-chain');
      return rc;
    }
  }
  throw new Error(`Timed out waiting for ${txHash}`);
}

function renderInspectView() {
  const root = $('#view');
  const toggleHtml = CIRCUIT_INPUTS.slice(1).map((inp, i) => {
    const idx = i + 1;
    const defaultChecked = idx >= 1 && idx <= 6 ? 'checked' : '';
    return `
      <label class="toggle-item">
        <div>
          <div class="toggle-title">${esc(inp.label)}</div>
          <div class="toggle-help">${esc(inp.help)}</div>
        </div>
        <input type="checkbox" class="inspect-bit" data-bit="${idx}" ${defaultChecked} />
      </label>
    `;
  }).join('');

  const walletInfo = state.account
    ? `<span class="badge">${esc(shortHex(toChecksumAddress(state.account), 8, 6))}</span> ${
        state.isRegisteredShop
          ? `<span class="badge" style="color:var(--grade-a)">Registered Shop${state.shopName ? ': ' + esc(state.shopName) : ''}</span>`
          : '<span class="badge grade-C">Not Registered Shop</span>'
      }`
    : '<span class="small muted">Connect a registered shop wallet to write records on X Layer.</span>';

  const submittedQr = state.lastSubmittedDeviceHash
    ? (() => {
        const url = buildPassportUrl(state.lastSubmittedDeviceHash);
        return `
          <div class="card">
            <h3>Passport Recorded On-Chain</h3>
            <div class="grid-2">
              <div>
                <p class="small muted">Transaction: <span class="mono">${esc(state.lastTxHash)}</span></p>
                <p class="small muted">Device ID Hash: <span class="mono">${esc(state.lastSubmittedDeviceHash)}</span></p>
                <div class="row" style="margin-top:12px">
                  <button class="btn" id="btn-open-submitted">Open Buyer Passport</button>
                  <button class="btn secondary" id="btn-copy-submitted">Copy QR URL</button>
                </div>
              </div>
              <div style="display:flex;justify-content:flex-end">
                <div class="qr-box">${renderQrSvg(url)}</div>
              </div>
            </div>
          </div>
        `;
      })()
    : '';

  root.innerHTML = submittedQr + `
    <div class="card">
      <div class="row" style="justify-content:space-between">
        <h2 style="margin:0">Shop Inspection Form</h2>
        <div class="row">
          ${walletInfo}
          <button class="btn secondary" id="btn-connect-wallet">${state.account ? 'Refresh Wallet' : 'Connect Wallet'}</button>
        </div>
      </div>
      ${!hasLiveContract() ? '<div class="notice warn" style="margin-top:10px">No DeviceLedger contract configured in this build yet. Preview &amp; evidence hashing work offline; configure contract to submit.</div>' : ''}
    </div>

    <div class="card">
      <div class="grid-2">
        <div class="field">
          <label for="inp-event-type">Event Type</label>
          <select id="inp-event-type">
            <option value="0">Inspection (Initial / Full Check)</option>
            <option value="1">Repair (Append Repair Update)</option>
            <option value="2">Resale (Append Resale Check)</option>
          </select>
        </div>
        <div class="field">
          <label for="inp-model">Device Model</label>
          <input id="inp-model" type="text" placeholder="e.g. iPhone 13 Pro 256GB" />
        </div>
      </div>

      <div class="grid-2">
        <div class="field">
          <label for="inp-device-id">IMEI / Serial Number (hashed in browser, never stored raw)</label>
          <input id="inp-device-id" type="text" placeholder="e.g. 356938035643809" />
          <div id="computed-device-hash" class="mono muted" style="margin-top:4px"></div>
        </div>
        <div class="field">
          <label for="inp-battery-pct">Battery Health (%) <span id="battery-bit-badge" class="badge" style="margin-left:6px"></span></label>
          <input id="inp-battery-pct" type="number" min="0" max="100" value="91" />
        </div>
      </div>

      <div class="field">
        <label>Guided Inspection Checklist</label>
        <div class="toggle-list">${toggleHtml}</div>
      </div>

      <div class="field">
        <label for="inp-note">Disclosed Repairs / Inspection Notes</label>
        <textarea id="inp-note" placeholder="e.g. Original OLED, battery 91%, no liquid damage"></textarea>
      </div>

      <div class="field">
        <label for="inp-files">Inspection Photos / Evidence Files (hashed locally, kept off-chain)</label>
        <input id="inp-files" type="file" multiple accept="image/*,.pdf,.json" />
        <div id="files-list" class="small muted" style="margin-top:6px">No files attached yet (evidence bundle still hashes metadata).</div>
        <div class="small muted" style="margin-top:6px">Evidence Hash: <span id="computed-evidence-hash" class="mono"></span></div>
        <button class="btn secondary" id="btn-download-evidence" style="margin-top:8px;font-size:12px;padding:7px 12px">Download Off-Chain Evidence JSON</button>
      </div>

      <div id="inspect-grade-preview" class="grade-hero" style="margin-bottom:14px"></div>

      <div class="row">
        <button class="btn" id="btn-submit-record">Submit Record to X Layer</button>
      </div>
      <div id="submit-status" class="status-log"></div>
    </div>

    ${state.isOwner ? `
      <div class="card">
        <details>
          <summary>Contract Owner: Register / Revoke Shop Address</summary>
          <div class="grid-2" style="margin-top:12px">
            <div class="field">
              <label for="adm-shop-addr">Shop Wallet Address</label>
              <input id="adm-shop-addr" type="text" placeholder="0x..." value="${esc(state.account || '')}" />
            </div>
            <div class="field">
              <label for="adm-shop-name">Shop Display Name</label>
              <input id="adm-shop-name" type="text" placeholder="e.g. Ikeja Certified Hub" />
            </div>
          </div>
          <div class="row">
            <button class="btn secondary" id="btn-adm-reg">Register Shop</button>
            <button class="btn secondary" id="btn-adm-rev">Revoke Shop</button>
          </div>
          <div id="adm-status" class="status-log"></div>
        </details>
      </div>
    ` : ''}
  `;

  ['#inp-event-type', '#inp-model', '#inp-device-id', '#inp-battery-pct', '#inp-note'].forEach((id) => {
    $(id)?.addEventListener('input', updateInspectPreview);
    $(id)?.addEventListener('change', updateInspectPreview);
  });
  document.querySelectorAll('.inspect-bit').forEach((el) => el.addEventListener('change', updateInspectPreview));

  $('#inp-files')?.addEventListener('change', async (e) => {
    const files = [...(e.target.files || [])];
    state.inspectFiles = await Promise.all(
      files.map(async (f) => ({ name: f.name, size: f.size, sha256: await sha256FileHex(f) }))
    );
    $('#files-list').textContent = state.inspectFiles.length
      ? state.inspectFiles.map((f) => `${f.name} (${f.size} B, sha256=${f.sha256.slice(0, 14)}...)`).join(' | ')
      : 'No files attached.';
    updateInspectPreview();
  });

  $('#btn-download-evidence')?.addEventListener('click', () => {
    updateInspectPreview();
    const blob = new Blob([state.evidenceBundle], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `evidence-${state.evidenceHash.slice(0, 10)}.json`;
    a.click();
  });

  $('#btn-connect-wallet')?.addEventListener('click', async () => {
    try {
      await connectWallet();
      renderInspectView();
    } catch (e) {
      $('#submit-status').textContent = `Wallet error: ${e.message}`;
    }
  });

  $('#btn-submit-record')?.addEventListener('click', async () => {
    const logEl = $('#submit-status');
    try {
      if (!hasLiveContract()) throw new Error('DeviceLedger contract address is not configured.');
      if (!state.account) await connectWallet();
      if (!state.isRegisteredShop) throw new Error('Connected wallet is not a registered shop on DeviceLedger.');
      const model = $('#inp-model').value.trim();
      const rawId = $('#inp-device-id').value.trim();
      const deviceHash = hashDeviceIdentifier(rawId);
      if (!deviceHash) throw new Error('Device IMEI / Serial is required.');
      const eventType = Number($('#inp-event-type').value);
      if (eventType === 0 && !model) throw new Error('Device model is required.');
      const { mask } = getInspectMaskFromForm();
      const note = $('#inp-note').value.trim();
      updateInspectPreview();

      const data = encodeCall(SEL.recordEvent, [
        encBytes32(deviceHash),
        encUint(eventType),
        { dyn: encDynString(model) },
        encUint(mask),
        encBytes32(state.evidenceHash),
        { dyn: encDynString(note) },
      ]);

      const tx = { from: state.account, to: state.cfg.deviceLedger, data };
      logEl.textContent = 'Dry-running recordEvent on X Layer...';
      await rpcRequest(state.cfg.rpcUrls, 'eth_call', [tx, 'latest']);
      try {
        const [gasHex, gpHex, prioHex] = await Promise.all([
          rpcRequest(state.cfg.rpcUrls, 'eth_estimateGas', [tx]),
          rpcRequest(state.cfg.rpcUrls, 'eth_gasPrice', []),
          rpcRequest(state.cfg.rpcUrls, 'eth_maxPriorityFeePerGas', []).catch(() => '0x1'),
        ]);
        const gasLimit = (BigInt(gasHex) * 125n) / 100n;
        const prio = BigInt(prioHex || '0x1') || 1n;
        const maxFee = BigInt(gpHex) * 2n + prio;
        tx.gas = '0x' + gasLimit.toString(16);
        tx.maxFeePerGas = '0x' + maxFee.toString(16);
        tx.maxPriorityFeePerGas = '0x' + prio.toString(16);
      } catch {
        // fallback to wallet defaults if gas RPC helper fails
      }
      logEl.textContent = 'Confirm transaction in your wallet...';
      const txHash = await state.wallet.request({ method: 'eth_sendTransaction', params: [tx] });
      logEl.textContent = `Sent ${txHash}. Waiting for confirmation...`;
      await waitForReceipt(txHash);

      state.lastSubmittedDeviceHash = deviceHash;
      state.lastTxHash = txHash;
      renderInspectView();
    } catch (e) {
      logEl.textContent = `Submit error: ${e.message}`;
    }
  });

  $('#btn-open-submitted')?.addEventListener('click', async () => {
    state.tab = 'passport';
    updateTabs();
    state.passport = await fetchPassportFromChain(state.lastSubmittedDeviceHash);
    if (!state.passport.notFound) state.replayMask = state.passport.record.inputsMask;
    renderPassportView();
  });

  $('#btn-copy-submitted')?.addEventListener('click', async () => {
    await navigator.clipboard?.writeText(buildPassportUrl(state.lastSubmittedDeviceHash));
    $('#btn-copy-submitted').textContent = 'Copied!';
  });

  const adminSetShop = async (reg) => {
    const admLog = $('#adm-status');
    try {
      const shop = $('#adm-shop-addr').value.trim();
      const name = $('#adm-shop-name').value.trim();
      const data = encodeCall(SEL.setShop, [encAddr(shop), encBool(reg), { dyn: encDynString(name) }]);
      const tx = { from: state.account, to: state.cfg.deviceLedger, data };
      admLog.textContent = 'Confirm setShop in wallet...';
      const txHash = await state.wallet.request({ method: 'eth_sendTransaction', params: [tx] });
      await waitForReceipt(txHash);
      await connectWallet();
      renderInspectView();
    } catch (e) {
      admLog.textContent = `Admin error: ${e.message}`;
    }
  };
  $('#btn-adm-reg')?.addEventListener('click', () => adminSetShop(true));
  $('#btn-adm-rev')?.addEventListener('click', () => adminSetShop(false));

  updateInspectPreview();
}

function updateTabs() {
  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === state.tab);
  });
}

async function boot() {
  await loadConfig();
  const sub = $('.brand-sub');
  if (sub) {
    sub.textContent = state.cfg.dewebUrl
      ? `Verifiable Smartphone Passport · X Layer · DeWEB (${state.cfg.dewebUrl})`
      : 'Verifiable Smartphone Passport · X Layer · Static Fallback Host (DeWEB not published)';
  }
  $('#tab-passport')?.addEventListener('click', () => {
    state.tab = 'passport';
    updateTabs();
    renderPassportView();
  });
  $('#tab-inspect')?.addEventListener('click', () => {
    state.tab = 'inspect';
    updateTabs();
    renderInspectView();
  });

  const dev = getDeviceParam();
  if (dev) {
    state.tab = 'passport';
    updateTabs();
    $('#view').innerHTML = `<div class="card"><p>Loading passport <span class="mono">${esc(dev)}</span> from X Layer...</p></div>`;
    try {
      state.passport = await fetchPassportFromChain(dev);
      if (!state.passport.notFound) state.replayMask = state.passport.record.inputsMask;
    } catch (e) {
      state.passport = null;
      renderPassportView();
      $('#lookup-status').textContent = `RPC error: ${e.message}`;
      return;
    }
    renderPassportView();
  } else if (location.hash === '#inspect') {
    state.tab = 'inspect';
    updateTabs();
    renderInspectView();
  } else {
    state.tab = 'passport';
    updateTabs();
    renderPassportView();
  }
}

boot().catch((e) => {
  $('#view').innerHTML = `<div class="card"><div class="notice err">Failed to initialize DeviceLedger: ${esc(e.message)}</div></div>`;
});
