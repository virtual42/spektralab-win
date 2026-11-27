"""The desktop pacing control must leave both tiers' deterministic pixels intact."""
import argparse
import tempfile
from pathlib import Path

from host_smoke import Host, write_tiff16


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--host", required=True)
    parser.add_argument("--resources", required=True)
    args = parser.parse_args()
    host = Host([args.host, "--resources", args.resources])

    def call(method, params=None):
        header, pixels = host.call(method, params or {})
        assert header["ok"], (method, header)
        return header["result"], pixels

    try:
        assert "set_preview_workload" in call("hello")[0]["methods"]
        bad, _ = host.call("set_preview_workload", {"mode": "unknown"})
        assert not bad["ok"] and bad["error"]["code"] == "bad_request", bad
        with tempfile.TemporaryDirectory() as directory:
            photo = Path(directory) / "chart.tif"
            write_tiff16(str(photo), 1001, 707)
            reference = []
            for mode in ("full", "low", "balanced"):
                call("set_preview_workload", {"mode": mode})
                opened, _ = call("open", {"path": str(photo), "params": {
                    "preview_long_edge": 800, "grain_active": False, "glare_active": False}})
                sid = opened["session"]
                for index, tier in enumerate(("live", "full")):
                    result, pixels = call("render_view", {"session": sid, "tier": tier, "long_edge": 640,
                                                           "display": "srgb", "format": "rgba16"})
                    assert pixels and len(set(pixels[::307])) > 6
                    if mode == "full":
                        assert result["timings_ms"]["yield"] == 0
                        reference.append(pixels)
                    else:
                        assert pixels == reference[index], (mode, tier)
                        if tier == "full":
                            assert result["timings_ms"]["yield"] > 0, result["timings_ms"]
                call("close", {"session": sid})
        call("shutdown")
    finally:
        if host.p.poll() is None:
            host.p.terminate()
        host.p.wait()


if __name__ == "__main__":
    main()
