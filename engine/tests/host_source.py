#!/usr/bin/env python3
"""Current decoded original and source-neutral wire regression; owned copies."""
import argparse
from pathlib import Path
import shutil
import tempfile
import struct

from host_smoke import Host, write_png, write_dng_without_preview
from host_proof import good


def source(host, sid, display="srgb", edge=512):
    reply, pixels = good(host, "render_source", {"session": sid, "display": display,
                                               "long_edge": edge, "generation": 19})
    image = reply["image"]
    assert reply["generation"] == 19 and reply["source"] == "decoded"
    assert len(pixels) == image["width"] * image["height"] * 4
    assert max(image["width"], image["height"]) <= edge
    assert image["color_space"] == ("sRGB" if display == "srgb" else "Display P3")
    return pixels


def write_wb_chart(path):
    # Synthetic Bayer samples for two neutral surfaces under different illuminants,
    # plus black and clipped white. The XYZ->camera matrix is LibRaw's DC-S5 row.
    matrix = (9744,-3905,-779, -4899,12807,2324, -798,1630,5827)
    def camera(white):
        return [sum(matrix[3*r+c]*white[c] for c in range(3))/10000 for r in range(3)]
    daylight = camera((.95047,1,1.08883))
    warm = camera((1.3064,1,.1262))
    tags = {}
    for key, name in [(271, "Panasonic"), (272, "DC-S5"), (50708, "Panasonic DC-S5")]:
        data = name.encode() + bytes(1)
        tags[key] = (2, len(data), data)
    tags[50721] = (10,9,b"".join(struct.pack("<ii",v,10000) for v in matrix))
    tags[50728] = (5,3,b"".join(struct.pack("<II",round(v*100000),100000) for v in daylight))
    w,h = 384,256
    patches = [[round(v*14000) for v in light] for light in (daylight,warm)] + [[0]*3,[65535]*3]
    pixels = b"".join(struct.pack("<H",patches[4*x//w][(y%2)+(x%2)]) for y in range(h) for x in range(w))
    write_dng_without_preview(path,w,h,extra_tags=tags,cfa_samples=pixels)


def exercise_chart(host, folder):
    path = folder / "neutral-chart.dng"
    write_wb_chart(path)
    for mode in ("compatible16", "headroom"):
        opened, _ = good(host, "open", {"path": str(path), "decode": {"raw_mode": mode}})
        sid, width, height = opened["session"], opened["width"], opened["height"]

        def pick(x):
            return host.call("pick_neutral", {"session": sid, "x": x, "y": .5})[0]

        def set_wb(kelvin, tint):
            good(host, "redecode", {"session": sid, "decode": {"raw_mode": mode, "white_balance": {
                "mode": "custom", "temperature_k": kelvin, "tint": tint}}})

        def channel_spread(x):
            pixels = source(host, sid)
            assert len(pixels) == width * height * 4
            offset = ((height // 2) * width + int(x * width)) * 4
            rgb = pixels[offset:offset + 3]
            return max(rgb) - min(rgb)

        set_wb(4500, 35)
        assert channel_spread(.125) > 30, "fixture must have a visible initial cast"
        daylight = pick(.125)
        assert daylight["ok"] and not daylight["result"].get("limited"), daylight
        wb = daylight["result"]
        assert 6000 < wb["temperature_k"] < 7000
        set_wb(wb["temperature_k"], wb["tint"])
        assert channel_spread(.125) <= 2, "sampled grey is not neutral in the decoded image"

        before = channel_spread(.375)
        warm = pick(.375)
        assert warm["ok"] and warm["result"].get("limited"), warm
        wb = warm["result"]
        assert wb["temperature_k"] == 2000
        set_wb(wb["temperature_k"], wb["tint"])
        assert channel_spread(.375) < before / 4, "bounded correction did not reduce the colour cast"
        for x in (.625, .875):
            assert not pick(x)["ok"], "black or clipped white accepted"
        good(host, "close", {"session": sid})


def exercise(host, folder, raw):
    hello, _ = good(host, "hello")
    assert {"render_source", "pick_neutral"} <= set(hello["methods"])
    png = folder / "普通图像.png"
    write_png(str(png), 96, 64)
    opened, _ = good(host, "open", {"path": str(png)})
    sid = opened["session"]
    before = source(host, sid)
    assert source(host, sid, "display-p3") != before
    good(host, "set_params", {"session": sid, "delta": {"exposure_compensation_ev": 2}})
    assert source(host, sid) == before, "film edits contaminated the original"
    h, p = host.call("pick_neutral", {"session": sid, "x": .5, "y": .5})
    assert not h["ok"] and not p and h["error"]["code"] == "unsupported"
    good(host, "close", {"session": sid})
    exercise_chart(host, folder)
    if not raw:
        print("decoded source: PNG and calibrated Bayer chart in both RAW modes passed; external RAW not requested")
        return
    owned = folder / ("中性点原图" + raw.suffix)
    shutil.copyfile(raw, owned)
    for mode in ("compatible16", "headroom"):
        opened, _ = good(host, "open", {"path": str(owned), "decode": {"raw_mode": mode}})
        sid = opened["session"]
        original = source(host, sid)
        assert len(original) <= 512 * 512 * 4
        for point in ((-.1,.5), (1.1,.5), (.5,-.1), (.5,1.1)):
            h,p = host.call("pick_neutral", {"session": sid, "x": point[0], "y": point[1]})
            assert not h["ok"] and not p
        found = None
        for y in (.3,.5,.7):
            for x in (.3,.5,.7):
                h,p = host.call("pick_neutral", {"session": sid, "x": x, "y": y})
                if h["ok"]:
                    assert not p
                    found = (x,y,h["result"])
                    break
            if found:
                break
        assert found, f"{mode}: no valid calibrated patch in fixture"
        x,y,wb = found
        # The target illuminant is independent of the current decode WB.
        good(host, "redecode", {"session": sid, "decode": {"raw_mode": mode, "white_balance": {"mode": "custom", "temperature_k": 4500., "tint": 5.}}})
        changed = source(host, sid)
        assert changed != original, "decoded original did not reflect custom WB"
        picked, _ = good(host, "pick_neutral", {"session": sid, "x": x, "y": y})
        assert abs(picked["temperature_k"] - wb["temperature_k"]) / wb["temperature_k"] < .025
        assert abs(picked["tint"] - wb["tint"]) < 2
        good(host, "redecode", {"session": sid, "decode": {"raw_mode": mode}})
        assert source(host, sid) == original, "as-shot restore changed original pixels"
        good(host, "close", {"session": sid})
    print("decoded source and neutral picker: PNG, both full RAW decode modes, custom WB, calibration invariance, bounds, source isolation and exact as-shot restoration passed")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", required=True)
    parser.add_argument("--resources", required=True)
    parser.add_argument("--raw", type=Path)
    args = parser.parse_args()
    host = Host([args.host,"--resources",args.resources])
    try:
        with tempfile.TemporaryDirectory(prefix="spektralab-source-") as tmp:
            exercise(host,Path(tmp),args.raw)
    finally:
        if host.p.poll() is None:
            good(host,"shutdown")
            host.p.wait(timeout=20)


if __name__ == "__main__":
    main()
