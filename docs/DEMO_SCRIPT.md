# DeviceLedger — 3-Minute Demo Video Script

**Target duration:** 2 minutes 45 seconds (under the 3:00 limit).
**Setup before recording:**
- Phone #1 on desk (physical demo smartphone, e.g., iPhone 13 Pro) + Phone #2 ready to scan QR.
- Browser open to Shop Inspection tab (`#inspect`) with registered shop wallet connected on X Layer.
- Second tab ready for the Buyer Passport view.

---

## [0:00 – 0:25] The Problem
- **Visual:** Hold up a used smartphone next to a screen showing a typical classified listing saying *"Clean UK used, never opened, original screen."*
- **Voiceover:**
  > "Buying a used phone in markets like Nigeria's Computer Village is a blind gamble. Sellers claim 'original, never repaired', and while Nigeria's NCC device checker confirms regulatory approval and network status, it tells you nothing about the phone's physical condition, battery health, or replacement parts. You only find out the screen was swapped or the battery is dying after you've paid."

## [0:25 – 1:10] Guided Shop Inspection & Live Circuit Grade
- **Visual:** Switch to **Shop Inspection** (`#inspect`). Enter device model (`iPhone 13 Pro 256GB`), type an IMEI (highlight the live `deviceIdHash` updating below and note raw IMEI never leaves the browser), set battery health to `91%` (`battery_ok = 1`), toggle the 9 checks (e.g., toggle `Screen is original = NO` and `Repairs disclosed = YES`), attach a quick inspection photo (show the `evidenceHash` computed locally), and point at the live preview: **Grade B · Warranty Eligible**.
- **Voiceover:**
  > "With DeviceLedger, a registered repair or resale shop runs a 30-second guided inspection. The phone's IMEI is hashed right in the browser—never stored raw on-chain. Inspection photos stay off-chain and only their cryptographic evidence hash is anchored. Before submitting, the shop sees a live preview computed by our 26-NAND TapeOut circuit: because the screen was replaced and honestly disclosed, the published rule assigns Grade B with Warranty Eligibility."

## [1:10 – 1:45] Write Record on X Layer & Generate QR
- **Visual:** Click **Submit Record to X Layer**, approve the transaction in the wallet, wait ~2 seconds for confirmation, and show the **QR Code** appearing on screen.
- **Voiceover:**
  > "When the shop submits, `DeviceLedger.sol` on X Layer calls the TapeOut grading circuit directly on-chain via `processor.eval()`. The contract stores the resulting grade, warranty flag, shop address, timestamp, evidence hash, and append-only event history. Instantly, it generates a passport QR code."

## [1:45 – 2:25] Buyer Scans QR → Passport Opens (No Wallet) → Replay Circuit
- **Visual:** Scan the QR code with Phone #2 (or open the DeWEB `?device=0x...` URL in an incognito browser with **no wallet installed**). Scroll through the **Buyer Passport**: Model, Grade B, Warranty status, Disclosed repairs, Shop name, History timeline, and the **Honest Verification Notice**. Click **Replay Circuit** and toggle a switch (e.g., uncheck `Repairs disclosed`) to show the grade immediately flip to **Grade C · Not Eligible** in both the local TAP-02 netlist and live X Layer `eval()`.
- **Voiceover:**
  > "Now the buyer scans the QR code on the phone—no wallet needed, hosted directly on DeWEB. They see the device's model, Grade B, warranty status, disclosed repairs, shop, date, and full append-only repair history. Best of all, anyone can click **Replay this grade**: DeviceLedger re-runs the exact 26-NAND TapeOut circuit on X Layer with the recorded inputs so the buyer verifies the rule was applied honestly and the record wasn't altered afterwards."

## [2:25 – 2:50] Business Model & Wrap-Up
- **Visual:** Show the README / architecture summary slide (Shop subscription + per-passport fee, free for buyers).
- **Voiceover:**
  > "Buyers always scan and verify for free. Used-phone shops, refurbishers, and repair centers pay a small per-passport fee plus a monthly shop subscription—turning transparent inspection into higher resale trust and fewer warranty disputes. That's DeviceLedger: verifiable device condition on X Layer and TapeOut."
