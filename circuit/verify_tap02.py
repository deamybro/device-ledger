"""Cross-checks circuit/device-grading.json using the TAP-02 reference evaluator semantics."""
import json
from pathlib import Path

NAND = 0x00


def reference_grade(bits: list[int]) -> list[int]:
    (
        battery_ok,
        screen_original,
        display_works,
        camera_ok,
        biometric_ok,
        network_ok,
        charging_ok,
        water_damage,
        other_nonoriginal,
        repairs_disclosed,
    ) = [bool(b) for b in bits]

    functional_ok = display_works and camera_ok and biometric_ok and network_ok and charging_ok
    modified = (not screen_original) or other_nonoriginal
    grade_c = (not functional_ok) or water_damage or (modified and (not repairs_disclosed))
    grade_a = (not grade_c) and battery_ok and (not modified)
    grade_b = (not grade_c) and (not grade_a)
    warranty = not grade_c
    return [int(grade_a), int(grade_b), int(grade_c), int(warranty)]


def tap02_eval(netlist: bytes, n_in: int, n_out: int, packed_in: bytes) -> list[int]:
    assert len(netlist) % 7 == 0
    sigs = [0, 1] + [
        (packed_in[i >> 3] >> (i & 7)) & 1 if (i >> 3) < len(packed_in) else 0
        for i in range(n_in)
    ]
    for off in range(0, len(netlist), 7):
        op = netlist[off]
        assert op == NAND, f"non-NAND opcode {op}"
        a = int.from_bytes(netlist[off + 1 : off + 4], "big")
        b = int.from_bytes(netlist[off + 4 : off + 7], "big")
        assert a < len(sigs) and b < len(sigs), "future signal"
        sigs.append(1 - (sigs[a] & sigs[b]))
    assert len(sigs) >= 2 + n_in + n_out
    return sigs[len(sigs) - n_out :]


def main() -> None:
    root = Path(__file__).resolve().parent
    spec = json.loads((root / "device-grading.json").read_text(encoding="utf-8"))
    netlist = bytes.fromhex(spec["netlist"][2:])
    assert len(netlist) == spec["byteLength"] == spec["gateCount"] * 7

    for mask in range(1 << spec["nIn"]):
        bits = [(mask >> i) & 1 for i in range(spec["nIn"])]
        packed_in = bytes([mask & 0xFF, (mask >> 8) & 0xFF])
        outs = tap02_eval(netlist, spec["nIn"], spec["nOut"], packed_in)
        exp = reference_grade(bits)
        assert outs == exp, f"Mismatch at {mask}: {outs} != {exp}"

    print(f"PASS (Python TAP-02 cross-check): 1024/1024 cases matched ({spec['gateCount']} NAND gates).")


if __name__ == "__main__":
    main()
