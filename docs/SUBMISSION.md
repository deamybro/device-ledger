# DeviceLedger — Hackathon Submission Draft

## 1. Product Summary
**DeviceLedger** is a verifiable condition passport for used smartphones built on **X Layer (chain 196)** and **TapeOut**.

Used-phone buyers face an acute trust gap: sellers routinely claim devices are *"original, never opened"*, while national checks such as Nigeria's NCC device registry verify regulatory approval and network eligibility—not physical health or repair history. DeviceLedger lets registered phone shops and repair centers record guided inspection results on X Layer, graded deterministically by a published TapeOut NAND circuit, and lets any buyer scan a QR code on the device to view its append-only condition passport on DeWEB with zero wallet required.

---

## 2. Target Users & Go-to-Market
**Primary paying customers (B2B):**
- Independent used-smartphone dealers and refurbishers (starting in high-volume electronics hubs like Computer Village in Ikeja, Lagos, and similar regional refurbishment clusters).
- Authorized and independent smartphone repair shops issuing post-repair service warranties.

**End users (free):**
- Everyday used-smartphone buyers scanning QR tags in-store or online before paying.

**How we reach initial shops:**
1. Direct field onboarding in dense smartphone markets (e.g., Ikeja Computer Village) with zero-crypto-jargon mobile web forms and QR sticker sheets.
2. Partnering with multi-store refurbisher wholesalers who want standardized intake/resale grading across branches.
3. Co-marketing *"DeviceLedger Verified"* shop badges that buyers learn to look for before purchasing Grade A/B phones.

---

## 3. Revenue Model & Why Shops Keep Paying
- **Per-passport issuance fee:** small fee per new device passport / resale certification event (no payments or escrow handled on-chain by the protocol).
- **Monthly shop SaaS subscription:** gives registered shops branded shop names on buyer passports, batch/intake workflows, and evidence archiving tools.
- **Buyer verification is 100% free:** removes all friction for demand-side adoption.

**Why shops keep paying:**
- **Higher margin & faster turnover:** Verified Grade A/B phones backed by a public grading rule and warranty history sell faster and command a trust premium over unverified phones.
- **Lower dispute & return costs:** Timestamped, hashed evidence (`evidenceHash`) plus customer-visible disclosed repairs prevent post-sale *"you sold me a swapped screen"* or *"water damage happened after purchase"* disputes.
- **Portable shop reputation:** Every honest repair or resale event builds an auditable track record tied to the shop's registered X Layer address.

---

## 4. TapeOut Features Used
1. **TAP-02 NAND-only Grading Circuit (`circuit/device-grading.json`):**
   - Encodes the 10-input, 4-output grading and warranty rules into **26 NAND gates (182 bytes)**, verified exhaustively across all **1,024** input combinations in JavaScript, Python (`TAP-02 reference.py`), Foundry EVM tests, and live on-chain `eval()`.
2. **On-chain Circuit Evaluation (`DeviceLedger.sol`):**
   - Every `recordEvent()` transaction calls `ITapeOutProcessor(processor).eval(circuitId, packedInputs)` directly on X Layer so stored grades and warranty flags cannot diverge from the published circuit.
   - Constructor pins `(processor, circuitId, expectedNetlistHash)` and exposes `verifyCircuitPin()`.
3. **DeWEB / TapeKit Self-Contained Packaging (`dist/deweb/index.html`):**
   - Zero-external-host static bundle (~65 KB) with embedded TAP-02 netlist evaluator, pure-JS Keccak-256, pure-JS QR SVG generator, and wallet-free X Layer RPC verification + live **"Replay this grade"** panel.
   - Full `Opener` + `SiteRegistry` + `DomainBinding` publishing was rehearsed end-to-end on an X Layer Anvil fork; live mainnet DeWEB publication is skipped on our hackathon wallet due to the `0.08 OKB` one-time container opening fee, so the self-contained bundle runs via static fallback hosting while remaining 100% TapeKit-ready.

---

## 5. Honest Limitations & Scope Boundaries
- **Proves rule integrity, not inspector honesty:** As stated clearly on every passport page: *"This record proves the grading rule was applied and the record was not altered. It does not prove the inspector was honest."* Colluding or careless technicians can still enter false checklist inputs; economic reputation, shop registration gating, and off-chain photo evidence hashes mitigate—but do not eliminate—physical fraud.
- **No on-chain payments, escrow, or marketplace:** DeviceLedger deliberately avoids holding funds or mediating buyer-seller payments.
- **Off-chain evidence files:** Raw photos and IMEI/serial numbers stay off-chain for privacy and gas efficiency; only cryptographic hashes (`deviceIdHash`, `evidenceHash`) are stored on X Layer.
- **Circuit immutability status:** Described accurately as a **"published, verifiable rule"** while factory governance/upgrade status remains visible on-chain (though processor beacons on X Layer are frozen/ownerless).
- **Roadmap (not built for hackathon):** Batch wholesaler onboarding, repair-shop staking/slashing, automated diagnostic-app attestation (e.g., signed battery cycle readouts), and multi-device categories (laptops, tablets).
