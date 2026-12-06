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
  decodeDeviceHistory,
  decodeDeviceRecord,
  decodeStringResult,
  ethCall,
  rpcRequest,
  getInjectedWallet,
} from './chain.js';

const EVENT_NAMES = ['Inspection', 'Repair', 'Resale'];

const SHORT_LABELS = ['BAT>=85', 'OEM SCR', 'DISPLAY', 'CAMERA', 'BIOMETR', 'NETWORK', 'CHARGNG', 'NO H2O*', 'OTHR MOD*', 'DISCLOS'];

const DEMO_PASSPORT = {
  isDemo: true,
  deviceIdHash: '0x6a9d82f1b43e0c7f5194d08c28a51f7b9e63d2c4a10873b6f9d1245c7e8031a2',
  record: {
    exists: true,
    grade: 2,
    warranty: true,
    inputsMask: 0x27d,
    updatedAt: 1796472000,
    lastShop: '0x1111111111111111111111111111111111111111',
    lastShopName: 'DEMO Shop · Ikeja Certified Mobile Hub',
    circuitId: '33',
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
      circuitId: '33',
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
      circuitId: '33',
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

function copyChip(value, label = shortHex(value, 10, 8)) {
  if (!value) return '<span class="muted">—</span>';
  return `<span class="mono" title="${esc(value)}">${esc(label)}</span><button type="button" class="btn-copy" data-copy="${esc(value)}">Copy</button>`;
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

function plateIconSvg(letter) {
  if (letter === 'A') {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2l8 3.5v6c0 5.3-3.4 9.6-8 11-4.6-1.4-8-5.7-8-11v-6L12 2z"></path><path d="M8.5 12.2l2.3 2.3 4.8-5"></path></svg>`;
  }
  if (letter === 'B') {
    return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2l8 3.5v6c0 5.3-3.4 9.6-8 11-4.6-1.4-8-5.7-8-11v-6L12 2z"></path><path d="M12 8v5"></path><circle cx="12" cy="16.5" r="1" fill="currentColor"></circle></svg>`;
  }
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2l8 3.5v6c0 5.3-3.4 9.6-8 11-4.6-1.4-8-5.7-8-11v-6L12 2z"></path><path d="M9.5 9.5l5 5M14.5 9.5l-5 5"></path></svg>`;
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
  walletListenersAttached: false,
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
    throw new Error('DeviceLedger contract address is not configured.');
  }
  const rpc = state.cfg.rpcUrls;
  const ledger = state.cfg.deviceLedger;
  const recHex = await ethCall(rpc, ledger, encodeCall(SEL.getDevice, [encBytes32(deviceIdHash)]));
  const rec = decodeDeviceRecord(recHex);
  if (!rec.exists) return { notFound: true, deviceIdHash };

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

  return { isDemo: false, deviceIdHash, record: rec, history, pinOk };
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

function bindCopyButtons() {
  document.querySelectorAll('[data-copy]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const val = btn.dataset.copy;
      if (!val) return;
      try {
        await navigator.clipboard?.writeText(val);
        const old = btn.textContent;
        btn.textContent = 'Copied!';
        setTimeout(() => { btn.textContent = old; }, 1400);
      } catch { /* clipboard denied */ }
    });
  });
}

function renderReplayOutput() {
  const el = $('#replay-output');
  if (!el || !state.replayResult) return;
  const { mask, local, onChain, onChainError } = state.replayResult;
  const rec = state.passport?.record;
  const recordedMatchesLocal = rec && rec.inputsMask === mask
    ? (rec.grade === local.gradeCode && rec.warranty === local.warranty)
    : null;

  let chainText = '<span class="muted">Live circuit not configured</span>';
  let exactMatch = false;
  if (onChain) {
    exactMatch = onChain.outByte === local.outByte;
    chainText = `<b>Grade ${onChain.grade}</b> · ${onChain.warranty ? 'Warranty Eligible' : 'No Warranty'} · <code>0x${onChain.outByte.toString(16).padStart(2, '0')}</code> · ${
      exactMatch ? '<span class="text-ok">Exact match</span>' : '<span class="text-bad">MISMATCH</span>'
    }`;
  } else if (onChainError) {
    chainText = `<span class="text-warn">X Layer eval error: ${esc(onChainError)}</span>`;
  }

  el.innerHTML = `
    <div class="replay-verdict ${exactMatch ? 'match' : ''}">
      <div>
        <div class="small muted">Replayed Verdict (mask <code>0x${mask.toString(16).padStart(3, '0')}</code>)</div>
        <div class="card-title mt-1">
          ${gradeBadge(local.gradeCode)}
          <span class="badge">${local.warranty ? 'Warranty Eligible' : 'No Warranty'}</span>
        </div>
      </div>
      <div class="small">
        <div>Local TAP-02 (${local.gateCount} NAND): <code>0x${local.outByte.toString(16).padStart(2, '0')}</code></div>
        <div>X Layer <code>eval(${esc(state.cfg.circuitId || '?')})</code>: ${chainText}</div>
        ${recordedMatchesLocal !== null ? `<div>Stored Record: ${recordedMatchesLocal ? '<span class="text-ok">Matches replayed output</span>' : '<span class="text-bad">Differs from replayed output</span>'}</div>` : ''}
      </div>
    </div>
  `;
}

function factPillClass(inp, val) {
  if (inp.key === 'repairs_disclosed') return val ? 'warn' : 'neutral';
  if (inp.negative) return val ? 'bad' : 'ok';
  if (!val && inp.key === 'screen_original') return 'warn';
  if (!val && inp.key === 'battery_ok') return 'warn';
  return val ? 'ok' : 'bad';
}

function renderSidebarProvenance(passport) {
  const r = passport?.record;
  const qrBlock = passport && !passport.notFound
    ? (() => {
        const url = buildPassportUrl(passport.deviceIdHash);
        return `
          <section class="card">
            <div class="card-head">
              <h3 class="card-title"><span class="uid">QR</span> Device Passport Tag</h3>
            </div>
            <div class="qr-card">
              <div class="qr-frame">${renderQrSvg(url)}</div>
              <div class="small muted">Scan in any phone camera — no wallet needed</div>
              <button type="button" class="btn secondary btn-sm full-w" data-copy="${esc(url)}">Copy Passport URL</button>
            </div>
          </section>
        `;
      })()
    : '';

  return qrBlock + `
    <section class="card">
      <div class="card-head">
        <h3 class="card-title"><span class="uid">TAP-02</span> Published Rule</h3>
        <span class="chip chip-circuit">Published, verifiable</span>
      </div>
      <dl class="kv-list">
        <div class="kv-row"><dt>Chain</dt><dd class="mono">X Layer (${esc(state.cfg.chainId)})</dd></div>
        <div class="kv-row"><dt>Processor</dt><dd>${copyChip(state.cfg.processor, shortHex(toChecksumAddress(state.cfg.processor), 8, 6))}</dd></div>
        <div class="kv-row"><dt>Circuit ID</dt><dd class="mono">#${esc(r?.circuitId || state.cfg.circuitId || '33')} (26 NAND)</dd></div>
        <div class="kv-row"><dt>DeviceLedger</dt><dd>${copyChip(state.cfg.deviceLedger, shortHex(toChecksumAddress(state.cfg.deviceLedger), 8, 6))}</dd></div>
        ${passport && passport.pinOk !== undefined ? `<div class="kv-row"><dt>Netlist Pin</dt><dd>${passport.pinOk ? '<span class="text-ok">Verified match</span>' : '<span class="text-bad">Mismatch</span>'}</dd></div>` : ''}
      </dl>
    </section>

    <section class="card">
      <h3 class="card-title">How verification works</h3>
      <ol class="how-list">
        <li>Shop enters checklist answers; raw IMEI &amp; photos are hashed locally and never stored on-chain.</li>
        <li><code>DeviceLedger.sol</code> calls TapeOut Circuit #33 directly on X Layer to assign Grade A/B/C &amp; Warranty.</li>
        <li>Events append to an unalterable history timeline (Inspection → Repair → Resale).</li>
        <li>Any buyer scans the QR code with zero wallet and replays the circuit independently.</li>
      </ol>
    </section>
  `;
}

function renderPassportView() {
  const root = $('#view');
  const p = state.passport;

  const lookupCard = `
    <section class="card">
      <div class="card-head">
        <h2 class="card-title">Buyer Device Passport</h2>
        <button type="button" class="btn secondary btn-sm" id="btn-demo">Load Sample Passport (DEMO DATA)</button>
      </div>
      <p class="small muted mb-2">Scan a phone QR tag, or paste its <code>0x</code> device hash or IMEI/serial (hashed in your browser — raw IDs never leave your device).</p>
      <div class="search-row">
        <input id="lookup-input" class="search-input" type="text" placeholder="Enter 0x deviceIdHash or IMEI / Serial number..." value="${esc(p?.deviceIdHash || '')}" />
        <button type="button" class="btn" id="btn-lookup">Verify Passport</button>
      </div>
      <div id="lookup-status" class="status-log"></div>
    </section>
  `;

  if (!p) {
    root.innerHTML = `
      <div class="page-grid">
        <div class="col-stack">
          ${lookupCard}
          <section class="card">
            <div class="card-head">
              <h3 class="card-title">No device loaded yet</h3>
              <span class="badge">Wallet-free read</span>
            </div>
            <p class="muted">Open a passport QR link (<code>?device=0x...</code>), verify an IMEI/hash above, or click <b>Load Sample Passport (DEMO DATA)</b> to inspect a phone timeline and replay the 26-NAND TapeOut circuit.</p>
            <div class="notice warn mt-2">
              <b>Honest Verification Notice:</b> This record proves the grading rule was applied and the record was not altered. It does not prove the inspector was honest.
            </div>
          </section>
        </div>
        <aside class="side-rail">${renderSidebarProvenance(null)}</aside>
      </div>
    `;
    bindLookupEvents();
    bindCopyButtons();
    return;
  }

  if (p.notFound) {
    root.innerHTML = `
      <div class="page-grid">
        <div class="col-stack">
          ${lookupCard}
          <section class="card">
            <h3 class="card-title">No passport found on X Layer</h3>
            <p class="muted mt-1">Device hash ${copyChip(p.deviceIdHash)} has no events recorded on contract ${copyChip(state.cfg.deviceLedger)}.</p>
          </section>
        </div>
        <aside class="side-rail">${renderSidebarProvenance(null)}</aside>
      </div>
    `;
    bindLookupEvents();
    bindCopyButtons();
    return;
  }

  const r = p.record;
  const letter = r.grade === 1 ? 'A' : r.grade === 2 ? 'B' : 'C';
  const gradeSummary = letter === 'A'
    ? 'Original parts · Full function · Battery >= 85%'
    : letter === 'B'
      ? 'Functional · Disclosed modification or battery < 85%'
      : 'Failed core function, water damage, or undisclosed parts';

  const factPills = CIRCUIT_INPUTS.map((inp, idx) => {
    const val = (r.inputsMask >> idx) & 1;
    const cls = factPillClass(inp, val);
    return `
      <div class="fact-pill ${cls}">
        <span class="fact-pill-left"><span class="fact-dot"></span><span>${esc(inp.label)}</span></span>
        <span class="fact-val">${val ? 'YES' : 'NO'}</span>
      </div>
    `;
  }).join('');

  const replayTiles = CIRCUIT_INPUTS.map((inp, idx) => {
    const on = ((state.replayMask >> idx) & 1) === 1;
    const cls = ['xbit', on ? 'on' : '', inp.negative ? 'neg' : ''].filter(Boolean).join(' ');
    return `
      <button type="button" class="${cls}" data-bit="${idx}" title="${esc(inp.label)}: ${esc(inp.help)}">
        <span class="xbit-idx">b${idx}</span>
        <span class="xbit-val">${on ? '1' : '0'}</span>
        <span class="xbit-lbl">${esc(SHORT_LABELS[idx])}</span>
      </button>
    `;
  }).join('');

  const timelineHtml = p.history.map((ev, i) => {
    const evLetter = ev.grade === 1 ? 'A' : ev.grade === 2 ? 'B' : 'C';
    return `
      <li class="route-step grade-${evLetter}">
        <div class="route-dot" aria-hidden="true"></div>
        <div class="route-box">
          <div class="row-between">
            <div class="row">
              <span class="badge">#${i + 1} ${esc(EVENT_NAMES[ev.eventType] || 'Event')}</span>
              ${gradeBadge(ev.grade)}
              <span class="badge">${ev.warranty ? 'Warranty Eligible' : 'No Warranty'}</span>
            </div>
            <span class="small muted">${esc(fmtDate(ev.timestamp))}</span>
          </div>
          <p class="route-note">${esc(ev.note || 'No note recorded.')}</p>
          <div class="small muted">
            Shop: ${ev.shopName ? `<b>${esc(ev.shopName)}</b> ` : ''}${copyChip(toChecksumAddress(ev.shop), shortHex(toChecksumAddress(ev.shop), 8, 6))}
            · Evidence: ${copyChip(ev.evidenceHash, shortHex(ev.evidenceHash, 8, 6))}
            · Circuit #${esc(ev.circuitId)}
          </div>
        </div>
      </li>
    `;
  }).join('');

  root.innerHTML = `
    <div class="page-grid">
      <div class="col-stack">
        ${lookupCard}

        <section class="card">
          <div class="device-header">
            <div>
              <div class="row mb-2">
                ${p.isDemo ? '<span class="badge demo">DEMO DATA</span>' : '<span class="badge live">ON-CHAIN X LAYER RECORD</span>'}
                <span class="badge">Published, verifiable rule</span>
              </div>
              <h2 class="device-model">${esc(r.model)}</h2>
            </div>
            <span class="small muted">${esc(fmtDate(r.updatedAt))}</span>
          </div>

          <div class="verdict-plate grade-${letter}">
            <div class="plate-icon" aria-hidden="true">${plateIconSvg(letter)}</div>
            <div>
              <div class="plate-kicker">DeviceLedger Condition Verdict</div>
              <div class="plate-grade">GRADE ${letter} · ${r.warranty ? 'WARRANTY ELIGIBLE' : 'NO WARRANTY'}</div>
            </div>
            <div class="plate-sub">${esc(gradeSummary)}</div>
          </div>

          <dl class="kv-list">
            <div class="kv-row"><dt>Device ID Hash</dt><dd>${copyChip(p.deviceIdHash)}</dd></div>
            <div class="kv-row"><dt>Latest Shop</dt><dd>${r.lastShopName ? `<b>${esc(r.lastShopName)}</b> · ` : ''}${copyChip(toChecksumAddress(r.lastShop), shortHex(toChecksumAddress(r.lastShop), 8, 6))}</dd></div>
            <div class="kv-row"><dt>Disclosed Repairs</dt><dd>${((r.inputsMask >> 9) & 1) ? '<span class="text-warn">Yes (disclosed on-chain)</span>' : 'None / undisclosed'}</dd></div>
            <div class="kv-row"><dt>Evidence Hash</dt><dd>${copyChip(r.evidenceHash)}</dd></div>
            <div class="kv-row"><dt>Last Updated</dt><dd>${esc(fmtDate(r.updatedAt))}</dd></div>
          </dl>

          <div class="mt-2">
            <div class="small muted"><b>Recorded Inspection Facts</b> (10 circuit inputs)</div>
            <div class="fact-grid">${factPills}</div>
          </div>

          <div class="notice warn mt-2">
            <b>Honest Verification Notice:</b> This record proves the grading rule was applied and the record was not altered. It does not prove the inspector was honest.
          </div>
        </section>

        <section class="card">
          <div class="card-head">
            <h3 class="card-title"><span class="uid">REPLAY</span> Replay This Grade</h3>
            <div class="row">
              <button type="button" class="btn secondary btn-sm" id="btn-reset-replay">Reset to Recorded</button>
              <button type="button" class="btn btn-sm" id="btn-run-replay">Run X Layer eval()</button>
            </div>
          </div>
          <p class="small muted">Tap any of the 10 condition bits below to test what-if inputs against both the local 26-NAND netlist and X Layer <code>eval(#${esc(state.cfg.circuitId || '33')})</code>. (* = negative condition flag)</p>
          <div class="xbits">${replayTiles}</div>
          <div id="replay-output"></div>
        </section>

        <section class="card">
          <div class="card-head">
            <h3 class="card-title"><span class="uid">HISTORY</span> Append-Only Timeline (${p.history.length})</h3>
          </div>
          <ol class="route-timeline">${timelineHtml}</ol>
        </section>
      </div>

      <aside class="side-rail">${renderSidebarProvenance(p)}</aside>
    </div>
  `;

  bindLookupEvents();
  bindCopyButtons();
  document.querySelectorAll('.xbit').forEach((el) => {
    el.addEventListener('click', () => {
      const bit = Number(el.dataset.bit);
      state.replayMask ^= 1 << bit;
      el.classList.toggle('on', ((state.replayMask >> bit) & 1) === 1);
      el.querySelector('.xbit-val').textContent = ((state.replayMask >> bit) & 1) ? '1' : '0';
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
    $('#lookup-status').textContent = `Querying ${shortHex(h)} on X Layer...`;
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
  if (hashEl) {
    hashEl.textContent = deviceHash ? `deviceIdHash: ${deviceHash}` : 'Enter IMEI or Serial — hashed client-side, never sent raw';
  }

  const { mask, batPct } = getInspectMaskFromForm();
  const batBadge = $('#battery-bit-badge');
  if (batBadge) {
    batBadge.textContent = `battery_ok = ${batPct >= 85 ? '1 (>=85%)' : '0 (<85%)'}`;
    batBadge.className = `badge ${batPct >= 85 ? 'grade-A' : 'grade-B'}`;
  }

  const res = evalTap02Local(mask, GRADING_NETLIST_HEX);
  const prevEl = $('#inspect-grade-preview');
  if (prevEl) {
    prevEl.innerHTML = `
      <div class="verdict-plate grade-${res.grade}">
        <div class="plate-icon" aria-hidden="true">${plateIconSvg(res.grade)}</div>
        <div>
          <div class="plate-kicker">Pre-Submit Circuit Preview (26 NAND)</div>
          <div class="plate-grade">GRADE ${res.grade} · ${res.warranty ? 'WARRANTY' : 'NO WARRANTY'}</div>
        </div>
        <div class="plate-sub">Input mask <code>0x${mask.toString(16).padStart(3, '0')}</code> · Output byte <code>0x${res.outByte.toString(16).padStart(2, '0')}</code></div>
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
        <span class="toggle-text">
          <div class="toggle-title">${esc(inp.label)}</div>
          <div class="toggle-help">${esc(inp.help)}</div>
        </span>
        <input type="checkbox" class="inspect-bit" data-bit="${idx}" ${defaultChecked} />
      </label>
    `;
  }).join('');

  const walletStatus = state.account
    ? `
      <dl class="kv-list">
        <div class="kv-row"><dt>Connected</dt><dd>${copyChip(toChecksumAddress(state.account), shortHex(toChecksumAddress(state.account), 8, 6))}</dd></div>
        <div class="kv-row"><dt>Shop Status</dt><dd>${state.isRegisteredShop ? `<span class="badge grade-A">Registered${state.shopName ? ': ' + esc(state.shopName) : ''}</span>` : '<span class="badge grade-C">Not Registered</span>'}</dd></div>
      </dl>
    `
    : '<p class="small muted">Connect a registered shop wallet (OKX Wallet / MetaMask) to record passports on X Layer.</p>';

  const submittedCard = state.lastSubmittedDeviceHash
    ? (() => {
        const url = buildPassportUrl(state.lastSubmittedDeviceHash);
        return `
          <section class="card">
            <div class="card-head">
              <h3 class="card-title"><span class="uid">SAVED</span> Passport Recorded On-Chain</h3>
              <span class="badge live">Confirmed on X Layer</span>
            </div>
            <div class="qr-card">
              <div class="qr-frame">${renderQrSvg(url)}</div>
              <div class="small muted break">Tx: ${copyChip(state.lastTxHash)}</div>
              <div class="small muted break">ID: ${copyChip(state.lastSubmittedDeviceHash)}</div>
              <div class="row full-w">
                <button type="button" class="btn full-w" id="btn-open-submitted">Open Buyer Passport</button>
                <button type="button" class="btn secondary btn-sm full-w" data-copy="${esc(url)}">Copy QR URL</button>
              </div>
            </div>
          </section>
        `;
      })()
    : '';

  root.innerHTML = `
    <div class="page-grid">
      <div class="col-stack">
        <section class="card">
          <div class="card-head">
            <h2 class="card-title"><span class="uid">SHOP</span> Guided Device Inspection</h2>
            <span class="badge">Chain 196 · No funds held</span>
          </div>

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
              <label for="inp-device-id">IMEI / Serial Number</label>
              <input id="inp-device-id" type="text" placeholder="e.g. 356938035643809" />
              <div id="computed-device-hash" class="mono muted break mt-1"></div>
            </div>
            <div class="field">
              <label for="inp-battery-pct">
                <span>Battery Health (%)</span>
                <span id="battery-bit-badge" class="badge"></span>
              </label>
              <input id="inp-battery-pct" type="number" min="0" max="100" value="91" />
            </div>
          </div>

          <div class="field">
            <label>Guided Inspection Checklist (9 remaining inputs)</label>
            <div class="toggle-list">${toggleHtml}</div>
          </div>

          <div class="field">
            <label for="inp-note">Disclosed Repairs / Inspection Notes</label>
            <textarea id="inp-note" placeholder="e.g. Original OLED, battery 91%, no liquid damage"></textarea>
          </div>

          <div class="field">
            <label>Inspection Photos / Evidence (hashed locally, kept off-chain)</label>
            <label class="file-drop">
              <input id="inp-files" class="file-input-hidden" type="file" multiple accept="image/*,.pdf,.json" />
              <span><b>Choose photos or PDF evidence</b> · hashed via SHA-256 in browser</span>
              <span class="btn secondary btn-sm">Browse Files</span>
            </label>
            <div id="files-list" class="file-chips"></div>
            <div class="small muted break mt-1">Evidence Hash: <span id="computed-evidence-hash" class="mono"></span></div>
            <button type="button" class="btn secondary btn-sm mt-1" id="btn-download-evidence">Download Off-Chain Evidence JSON</button>
          </div>
        </section>

        ${state.isOwner ? `
          <section class="card">
            <details>
              <summary>Contract Owner: Register / Revoke Shop Address</summary>
              <div class="grid-2 mt-2">
                <div class="field">
                  <label for="adm-shop-addr">Shop Wallet Address</label>
                  <input id="adm-shop-addr" type="text" placeholder="0x..." value="${esc(state.account || '')}" />
                </div>
                <div class="field">
                  <label for="adm-shop-name">Shop Display Name</label>
                  <input id="adm-shop-name" type="text" placeholder="e.g. Ikeja Certified Mobile Hub" />
                </div>
              </div>
              <div class="row">
                <button type="button" class="btn secondary btn-sm" id="btn-adm-reg">Register Shop</button>
                <button type="button" class="btn secondary btn-sm" id="btn-adm-rev">Revoke Shop</button>
              </div>
              <div id="adm-status" class="status-log"></div>
            </details>
          </section>
        ` : ''}
      </div>

      <aside class="side-rail">
        ${submittedCard}

        <section class="card">
          <div class="card-head">
            <h3 class="card-title">Shop Wallet</h3>
            <button type="button" class="btn secondary btn-sm" id="btn-connect-wallet">${state.account ? 'Refresh' : 'Connect Wallet'}</button>
          </div>
          ${walletStatus}
        </section>

        <section class="card">
          <div id="inspect-grade-preview"></div>
          <button type="button" class="btn full-w" id="btn-submit-record">Submit Record to X Layer</button>
          <div id="submit-status" class="status-log"></div>
        </section>
      </aside>
    </div>
  `;

  bindCopyButtons();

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
    $('#files-list').innerHTML = state.inspectFiles.length
      ? state.inspectFiles.map((f) => `<span class="badge">${esc(f.name)} (${f.size} B · ${esc(f.sha256.slice(0, 12))}…)</span>`).join('')
      : '<span class="small muted">No files attached.</span>';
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
        // fallback to wallet defaults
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
  const hostBadge = $('#host-badge');
  if (hostBadge) {
    if (state.cfg.dewebUrl) {
      hostBadge.textContent = 'DeWEB Verified';
      hostBadge.className = 'chip chip-deweb';
    } else {
      hostBadge.textContent = 'Static Fallback Host';
      hostBadge.className = 'chip chip-host';
    }
  }
  const foot = $('#footer-contracts');
  if (foot) {
    foot.textContent = `Ledger ${shortHex(state.cfg.deviceLedger, 8, 6)} · Processor ${shortHex(state.cfg.processor, 8, 6)} #${state.cfg.circuitId || '?'}`;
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
