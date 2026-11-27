"""Exercise rejected edits, unchanged edits and RAW reselection against the host."""
import argparse
import os
from pathlib import Path
import tempfile
import unittest

from host_proof import good
from host_smoke import Host, write_png
from host_source import write_wb_chart


class EditReuse(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.png = self.root / "chart.png"
        write_png(str(self.png), 128, 96)
        self.host = Host([args.host, "--resources", args.resources])
        self.addCleanup(self.host.p.stdout.close)
        self.addCleanup(self.host.p.stderr.close)
        self.addCleanup(self.host.p.wait, 30)
        self.addCleanup(self.host.p.stdin.close)
        self.quiet = dict(auto_exposure=False, grain_active=False, glare_active=False)

    def opened(self, path=None, **kw):
        return good(self.host, "open", dict(path=str(path or self.png), params=self.quiet, **kw))[0]

    def view(self, sid):
        return good(self.host, "render_view", dict(session=sid, tier="full", display="srgb", format="rgba16"))

    def update(self, sid, delta):
        return self.host.call("set_params", dict(session=sid, delta=delta))[0]

    @staticmethod
    def knees(prefix, shadow=3):
        return {prefix + key: value for key, value in dict(active=True, shadow_room=2,
                highlight_room=2, shadow_knee=shadow, highlight_knee=2).items()}

    def test_rejected_edit_is_atomic(self):
        opened = self.opened()
        sid = opened["session"]
        _, before = self.view(sid)
        for extra in ({}, {"print_stock": "kodak_ektacolor_edge"}):
            with self.subTest(extra=extra):
                result = self.update(sid, dict(self.knees("scene_latitude_"), print_exposure=1.4, **extra))
                self.assertFalse(result["ok"])
                self.assertEqual(good(self.host, "get_params", {"session": sid})[0]["params"], opened["params"])
                result, after = self.view(sid)
                self.assertTrue(result["print_cached"])
                self.assertEqual(before, after)
                self.assertTrue(self.update(sid, {"grain_active": True})["ok"])
                self.assertTrue(self.update(sid, {"grain_active": False})["ok"])
                self.view(sid)

    def test_both_active_halves_validate_at_open_and_edit(self):
        for prefix in ("scene_latitude_", "scene_latitude_b_"):
            for knee in (2, 3):
                with self.subTest(prefix=prefix, knee=knee):
                    delta = dict(self.knees(prefix, knee), scene_latitude_split=.5)
                    reply, _ = self.host.call("open", dict(path=str(self.png), params=delta))
                    self.assertFalse(reply["ok"])
                    sid = self.opened()["session"]
                    self.assertFalse(self.update(sid, delta)["ok"])
                    delta[prefix + "shadow_room"] = 0
                    self.assertTrue(self.update(sid, delta)["ok"])
                    good(self.host, "close", dict(session=sid))
        sid = self.opened()["session"]
        self.assertTrue(self.update(sid, self.knees("scene_latitude_b_"))["ok"])
        self.assertFalse(self.update(sid, {"scene_latitude_split": .5})["ok"])

    def test_only_changed_fields_invalidate(self):
        opened = self.opened()
        sid, params = opened["session"], opened["params"]
        _, before = self.view(sid)
        for key in ("print_exposure", "exposure_compensation_ev", "film_stock"):
            with self.subTest(key=key):
                self.assertTrue(self.update(sid, {key: params[key]})["ok"])
                reply, after = self.view(sid)
                self.assertTrue(reply["print_cached"])
                self.assertEqual(before, after)
        mixed = self.update(sid, dict(film_stock=params["film_stock"], print_exposure=1.4))
        self.assertEqual(mixed["result"]["invalidated"], "print")
        reply, after = self.view(sid)
        self.assertFalse(reply["print_cached"])
        self.assertNotEqual(before, after)

    def test_integer_rejects_fractions_at_open_and_edit(self):
        opened = self.opened()
        sid = opened["session"]
        for value in (1080.5, True):
            self.assertFalse(self.update(sid, dict(preview_long_edge=value))["ok"])
            reply, _ = self.host.call("open", dict(path=str(self.png), params=dict(preview_long_edge=value)))
            self.assertFalse(reply["ok"])
        self.assertEqual(good(self.host, "get_params", dict(session=sid))[0]["params"], opened["params"])
        self.assertTrue(self.update(sid, dict(preview_long_edge=1080.0))["ok"])

    def test_raw_reselection_uses_exact_source(self):
        raw = self.root / "camera.dng"
        write_wb_chart(raw)
        def close(opened, keep=True):
            good(self.host, "close", dict(session=opened["session"], keep_source=keep))
        first = self.opened(raw)
        _, before = self.view(first["session"])
        close(first)
        close(self.opened())
        warm = self.opened(raw)
        self.assertTrue(warm["timings_ms"].get("source_reused"))
        self.assertEqual(warm["timings_ms"]["decode"], 0)
        self.assertNotIn("raw", warm["timings_ms"])
        self.assertEqual(self.view(warm["session"])[1], before)
        self.assertTrue(self.update(warm["session"], {"print_exposure": 1.4})["ok"])
        self.assertNotEqual(self.view(warm["session"])[1], before)
        close(warm)
        custom = dict(white_balance=dict(mode="custom", temperature_k=3200, tint=5))
        changed = self.opened(raw, decode=custom)
        self.assertFalse(changed["timings_ms"].get("source_reused"))
        self.assertNotEqual(self.view(changed["session"])[1], before)
        close(changed)
        stat = raw.stat()
        os.utime(raw, ns=(stat.st_atime_ns, stat.st_mtime_ns + 2_000_000_000))
        modified = self.opened(raw, decode=custom)
        self.assertFalse(modified["timings_ms"].get("source_reused"))
        close(modified)
        if os.name == "nt":
            replacement = self.root / "replacement.dng"
            write_wb_chart(replacement)
            stat = raw.stat()
            os.utime(replacement, ns=(stat.st_atime_ns, stat.st_mtime_ns))
            os.replace(replacement, raw)
            modified = self.opened(raw, decode=custom)
            self.assertFalse(modified["timings_ms"].get("source_reused"))
        else:
            modified = self.opened(raw, decode=custom)
        close(modified, keep=False)
        self.assertFalse(self.opened(raw, decode=custom)["timings_ms"].get("source_reused"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--host", required=True)
    parser.add_argument("--resources", required=True)
    args = parser.parse_args()
    unittest.main(argv=[__file__], verbosity=2)
