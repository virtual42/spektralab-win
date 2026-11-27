"""Recover a known D65 patch through LibRaw's selected embedded DNG transform."""
import argparse
from pathlib import Path
import struct
import tempfile

from host_proof import good
from host_smoke import Host, write_dng_without_preview


def rationals(values, signed=False):
    fmt = "<ii" if signed else "<II"
    return (10 if signed else 5, len(values),
            b"".join(struct.pack(fmt, round(value * 100000), 100000) for value in values))


def check_chart(host, path, dual):
    matrix = [.72, .18, .10, .15, .80, .05, .05, .15, .80]
    calibration = [.85, 0, 0, 0, 1., 0, 0, 0, 1.1]
    analog = [1.2, 1., .9]
    xyz = [.95047, 1., 1.08883]
    neutral = [analog[c] * calibration[4*c] *
               sum(matrix[3*c+k] * xyz[k] for k in range(3)) for c in range(3)]
    tags = {50721: rationals(matrix, True), 50723: rationals(calibration, True),
            50727: rationals(analog), 50728: rationals(neutral)}
    if dual:
        # Deliberately different A and D65 calibrations. LibRaw selects D65.
        tags.update({50778: (3, 1, struct.pack("<H", 17)), 50779: (3, 1, struct.pack("<H", 21)),
                     50721: rationals([.3,0,0,0,1,0,0,0,1.8], True),
                     50722: rationals(matrix, True), 50724: rationals(calibration, True)})
    samples = b"".join(struct.pack("<H", round(14000 * neutral[(x % 2) + (y % 2)]))
                       for y in range(96) for x in range(128))
    write_dng_without_preview(path, extra_tags=tags, cfa_samples=samples)
    probe, _ = good(host, "probe", {"path": str(path)})
    as_shot = probe["metadata"]["as_shot"]
    def check_wb(wb):
        assert abs(wb["temperature_k"] - 6504) < 35 and abs(wb["tint"] - 9.8) < 1.5, (path.name, wb)
    check_wb(as_shot)
    for mode in ("compatible16", "headroom"):
        for white in ({"mode": "as_shot"}, {"mode": "custom", **as_shot}):
            session, _ = good(host, "open", {"path": str(path), "decode": {"raw_mode": mode, "white_balance": white}})
            sid = session["session"]
            try:
                pick, _ = good(host, "pick_neutral", {"session": sid, "x": .5, "y": .5})
                assert not pick.get("limited", False), pick
                check_wb(pick)
            finally:
                good(host, "close", {"session": sid})


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", required=True)
    parser.add_argument("--resources", required=True)
    args = parser.parse_args()
    host = Host([args.host, "--resources", args.resources])
    try:
        with tempfile.TemporaryDirectory() as directory:
            for dual in (False, True):
                check_chart(host, Path(directory) / ("dual.dng" if dual else "single.dng"), dual)
        print("D65 recovered with embedded calibration and analog balance in both decode modes")
    finally:
        if host.p.poll() is None:
            good(host, "shutdown")
            host.p.wait(timeout=20)
