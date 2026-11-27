#!/usr/bin/env python3
"""Exercise a 12008 x 8008 photograph on the Windows Vulkan host.

Run independently of parallel CTest jobs. The default film, grain and glare
remain enabled. The temporary image and uncompressed export are synthetic.
"""
import argparse
from pathlib import Path
import struct
import tempfile
import zlib

from host_smoke import Host


def chart(path, width, height):
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    with path.open("wb") as output:
        output.write(b"\x89PNG\r\n\x1a\n")
        output.write(chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)))
        compressor = zlib.compressobj(2)
        for band in range(12):
            row = b"\0" + b"".join(bytes((18 + x * 14, 25 + band * 15, 20 + x * 7 + band * 4)) *
                                  ((x + 1) * width // 16 - x * width // 16) for x in range(16))
            for _ in range(band * height // 12, (band + 1) * height // 12):
                data = compressor.compress(row)
                if data:
                    output.write(chunk(b"IDAT", data))
        output.write(chunk(b"IDAT", compressor.flush()) + chunk(b"IEND", b""))


def check_tiff(path, width, height):
    with path.open("rb") as image:
        marker, version, offset = struct.unpack("<2sHI", image.read(8))
        assert (marker, version) == (b"II", 42)
        image.seek(offset)
        tags = {}
        for _ in range(struct.unpack("<H", image.read(2))[0]):
            tag, kind, count, value = struct.unpack("<HHII", image.read(12))
            if tag in (256, 257, 273, 278):
                assert kind in (3, 4)
                if count == 1:
                    tags[tag] = [value]
                else:
                    resume = image.tell()
                    image.seek(value)
                    size, code = (2, "H") if kind == 3 else (4, "I")
                    tags[tag] = struct.unpack("<" + code * count, image.read(size*count))
                    image.seek(resume)
        assert (tags[256][0], tags[257][0]) == (width, height)
        rows = tags[278][0]
        for y in (height//8, height//2, 7*height//8):
            samples = []
            for col in range(1, 16, 2):
                x = col * width // 16
                image.seek(tags[273][y//rows] + (y%rows*width+x)*3)
                samples.append(image.read(3))
            assert len(set(samples)) > 4, "unrendered scanline in full-size TIFF"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True)
    parser.add_argument("--resources", required=True)
    args = parser.parse_args()
    width, height = 12008, 8008
    with tempfile.TemporaryDirectory() as folder:
        source, target = Path(folder) / "large.png", Path(folder) / "native.tif"
        chart(source, width, height)
        host = Host([args.host, "--resources", args.resources, "--log-level", "error"])

        def call(method, params=None):
            reply, data = host.call(method, params)
            assert reply.get("ok"), (method, reply.get("error"))
            return reply["result"], data

        try:
            assert call("hello")[0]["backend"]["available"]
            opened, _ = call("open", {"path": str(source), "params": {"preview_long_edge": 1600}})
            sid = opened["session"]
            for tier in ("live", "full"):
                result, rgba = call("render_view", {"session": sid, "tier": tier, "long_edge": 1600, "display": "srgb"})
                info = result["image"]
                assert result["tier"] == tier
                if tier == "full":
                    assert (info["source_width"], info["source_height"]) == (width,height)
                assert info["width"] == 1600 and abs(info["height"] - 1600 * height / width) < 2
                assert len(rgba) == info["width"] * info["height"] * 4
                assert len(set(rgba[::257])) > 5
            result, _ = call("export_frame", {"session": sid, "path": str(target), "format": "tiff8", "color_space": "srgb"})
            assert (result["width"], result["height"]) == (width, height)
            check_tiff(target,width,height)
            assert target.stat().st_size >= width * height * 3
            call("close", {"session": sid})
            call("shutdown")
        finally:
            if host.p.poll() is None:
                host.p.terminate()
            host.p.wait()
    print("PASS 96 MP live view, native film render and original-size TIFF")


if __name__ == "__main__":
    main()
