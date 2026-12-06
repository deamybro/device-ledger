# DeviceLedger

**A verifiable condition passport for used smartphones on X Layer & TapeOut.**

Someone buying a used phone has no reliable way to verify its physical condition or repair history. Nigeria's NCC device checker confirms a phone's regulatory approval and network status, **not** its battery health, screen originality, water damage, or disclosed repairs.

DeviceLedger turns a shop's guided inspection into a **published, verifiable grading decision** computed on-chain by a TapeOut NAND circuit on X Layer (chain `196`) and anchored with an append-only repair/resale history. Buyers scan a QR code on the phone to open its self-contained DeWEB passport in any normal browser—no wallet required—and replay the circuit on the recorded inputs themselves.

> **Honest verification scope:** This record proves the grading rule was applied and the record was not altered. It does not prove the inspector was honest.

---

## TapeOut & X Layer Pieces Used (and Why)

| Component | How DeviceLedger Uses It | Why |
|---|---|---|
| **TAP-02 NAND Circuit** (`circuit/device-grading.json`) | 10 yes/no inspection inputs → 4 outputs (`gradeA`, `gradeB`, `gradeC`, `warranty`) compiled into **26 NAND gates (182 bytes)** on `Genesis CPU X` (processor #101). | Separates the grading rule from shop or app code so nobody can quietly loosen or alter Grade A/B/C criteria. |
| **On-chain `processor.eval()`** (`src/DeviceLedger.sol`) | `DeviceLedger.recordEvent()` packs the 10-bit checklist mask and calls `ITapeOutProcessor(processor).eval(circuitId, packed)` inside the transaction to compute `grade` and `warranty`. | Enforces that every stored passport record matches the published TapeOut circuit at write time, while verifying the circuit's pinned netlist hash at deployment. |
| **DeWEB / TapeKit** (`dist/deweb/index.html`) | Single self-contained HTML bundle (~65 KB, zero external CDNs or fonts, passes TapeKit static purity checks) stored in the circuit's ERC-6551 container (`SiteRegistry` + `DomainBinding`). | Lets buyers inspect a phone's passport and replay the TapeOut circuit from a QR code without trusting a centralized web host that could tamper with the UI. |

---

## Deployment Status & Addresses (X Layer Chain 196)

> **Live on X Layer Mainnet (Chain ID 196):** Circuit `#33` and `DeviceLedger` are deployed and verified (`1,024/1,024` on-chain `eval()` checks passed + Sourcify exact match). DeWEB on-chain hosting (`33.2.101.tape`) was rehearsed end-to-end on an X Layer Anvil fork, while live DeWEB publication is **not deployed** on mainnet (due to the `0.08 OKB` one-time container opener fee); the self-contained static bundle (`dist/deweb/index.html`) serves as a normal static web fallback.

| Artifact | Value |
|---|---|
| **Network** | X Layer Mainnet (Chain ID `196`) |
| **TapeOut Processor (`Genesis CPU X`, #101)** | `0x73153e5fd2Acac604D49d6ca9fea27b750718F22` |
| **Circuit ID** | `33` (`33.2.101`) |
| **Circuit Netlist Keccak-256** | `0x43f5072daebf3ccfe52417acfd674c7ad752b72ba94813e660a2a326316cf9c2` |
| **Circuit Netlist SHA-256** | `0xcd498c0ca8643a9d96f5f100b52be608d9c6350c1c09afee2b9f632b1d13b4fa` |
| **`DeviceLedger` Contract Address** | `0xf079d310c774385222f2347b3d70d980c1d7ba9e` ([Sourcify exact match](https://repo.sourcify.dev/196/0xF079d310C774385222F2347B3D70D980C1D7BA9e)) |
| **Mint 26 NAND Tx** | `0x644723c188961ec67d62bcea4b303faf13a6ee9ec9c11833ac2c3ad6b5b16072` |
| **TapeOut Circuit #33 Tx** | `0xfaf677968c9981221322f4c72ad12bb3f4e4cdb37cf73c44d2d96dbbf8a22287` |
| **Deploy `DeviceLedger` Tx** | `0x066ae4f787db25adaff884d2fd3228a9c99c65fa5f1255cf53be6e9939a8ba14` |
| **DeWEB / Web App Link** | **Static fallback host:** [https://device-ledger-brown.vercel.app](https://device-ledger-brown.vercel.app) *(DeWEB `33.2.101.tape` skipped mainnet `0.08 OKB` opener fee; fork-rehearsed & self-contained bundle at `dist/deweb/index.html`)* |
| **GitHub Repository** | [https://github.com/deamybro/device-ledger](https://github.com/deamybro/device-ledger) |

---

## Grading Rule (10 Inputs → 4 Outputs)

Inputs (1 bit each, LSB-first, `1 = yes`):
0. `battery_ok` — battery health ≥ 85% (threshold applied before the circuit)
1. `screen_original` — screen is original
2. `display_works`
3. `camera_ok`
4. `biometric_ok` — Face ID or fingerprint
5. `network_ok` — calls, data, Wi-Fi
6. `charging_ok`
7. `water_damage` — water damage detected
8. `other_nonoriginal` — other non-original parts present
9. `repairs_disclosed` — shop disclosed all repairs/replacements

Logic:
```text
functional_ok = display_works AND camera_ok AND biometric_ok AND network_ok AND charging_ok
modified      = (NOT screen_original) OR other_nonoriginal
gradeC        = (NOT functional_ok) OR water_damage OR (modified AND NOT repairs_disclosed)
gradeA        = (NOT gradeC) AND battery_ok AND (NOT modified)
gradeB        = (NOT gradeC) AND (NOT gradeA)
warranty      = NOT gradeC
```

---

## Quick Start & Verification

### 1. Verify all 1,024 circuit cases (offline)
```bash
npm run circuit:build
npm run circuit:verify
python circuit/verify_tap02.py
```

### 2. Run Solidity tests (Foundry) & web module tests
```bash
forge test -vv
node test/web.test.mjs
```

### 3. Run the local web app (Shop Inspection + Buyer Passport)
```bash
node scripts/dev-server.mjs
# Open http://127.0.0.1:4173/ (Buyer Passport + clearly labelled DEMO DATA)
# Open http://127.0.0.1:4173/#inspect (Shop Inspection form)
```

### 4. Rehearse full X Layer pipeline on local Anvil fork (zero real funds)
```bash
node scripts/rehearse-fork.mjs
```

### 5. Build self-contained DeWEB bundle
```bash
node scripts/build-web.mjs
# Outputs dist/deweb/index.html and dist/deweb.manifest.json
```

### 6. Mainnet deployment & DeWEB publish (dry run first!)
Copy `.env.example` to `.env` (never commit keys), review fees with a dry run first:
```bash
DEPLOYER_KEY=0x... node scripts/deploy.mjs
DEPLOYER_KEY=0x... node scripts/publish-deweb.mjs
```
When ready to send real transactions on X Layer mainnet (`chainId 196`):
```bash
DEPLOYER_KEY=0x... SEND=1 CONFIRM_MAINNET=yes node scripts/deploy.mjs
DEPLOYER_KEY=0x... SEND=1 CONFIRM_MAINNET=yes node scripts/publish-deweb.mjs
```

---

## Repository Structure

```text
circuit/
  build.mjs              # Builds the 26-NAND TAP-02 netlist
  verify.mjs             # Tests all 1,024 input cases against reference logic
  verify_tap02.py        # Independent Python TAP-02 cross-check
  device-grading.json    # Circuit metadata + hex netlist
  device-grading.hex     # Raw netlist hex bytes
src/
  DeviceLedger.sol       # Non-upgradeable, no-funds X Layer passport registry
test/
  DeviceLedger.t.sol     # Foundry tests (all 1,024 EVM cases, shop auth, append-only history)
  web.test.mjs           # Web crypto, TAP-02 evaluator, QR SVG, and ABI codec tests
web/
  index.html             # Self-contained Shop Inspection + Buyer Passport UI
  config.json            # Network & contract configuration
  src/                   # Zero-dependency JS modules (keccak, tap02, qr, chain, app, styles)
scripts/
  build-web.mjs          # Single-file DeWEB bundler + TapeKit static purity checker
  dev-server.mjs         # Local static preview server
  deploy.mjs             # Dry-run/fork/mainnet circuit tapeout + DeviceLedger deploy
  publish-deweb.mjs      # Dry-run/fork/mainnet DeWEB container open, upload, and bind
  rehearse-fork.mjs      # Automated local Anvil fork rehearsal of the full stack
docs/
  DEMO_SCRIPT.md         # 3-minute hackathon demo video script
  SUBMISSION.md          # Hackathon submission narrative & business model
```
