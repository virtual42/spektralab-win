"""Negative tests for the shipping allowlist, independent ZIP inspection and path scanning."""
import hashlib
import io
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import zipfile
import windows_portable as pkg

class SourcePrivacyTest(unittest.TestCase):
    def test_fresh_checkout_excludes_private_files_and_keeps_build_inputs(self):
        private = [
            "AGENTS.md", ".local/results.json", "work/window.png", "samples-local/index.json",
            "Data/History/edits.json", "Cache/WebView2/Cookies", "photos/portrait.NEF",
            "photos/print.tIfF", "photos/portrait.xmp", "photos/portrait.spektra.json",
            "travel.spkcatalog/catalog.sqlite", "SpektraLab-diagnostics.zip",
            "SpektraLab-1.0-windows-x64-classic-portable/Data/Agents/permissions.json",
            ".env.production", "signing.pfx", "Models/weight.onnx", "screenshots/private-session.png",
        ]
        public = [
            ".env.example", "engine/resources/profiles/kodak_portra_400.json",
            "engine/resources/spektrafilm_constants.bin", "engine/host/models/windows-smart-masks.json",
            "desktop/package-lock.json", "desktop/src-tauri/Cargo.lock",
            "desktop/src-tauri/icons/32x32.png", "screenshots/Screenshot_English.png",
            "screenshots/windows-editor-split-view.png",
            "license/windows-classic-notices.zip", "license/windows-runtime-notices.zip",
        ]
        with tempfile.TemporaryDirectory() as tmp:
            checkout = Path(tmp)
            subprocess.run(["git", "init", "-q", tmp], check=True)
            (checkout / ".gitignore").write_bytes((pkg.ROOT / ".gitignore").read_bytes())
            empty_excludes = checkout / ".git/info/exclude"
            empty_excludes.write_text("", encoding="utf8")
            result = subprocess.run(
                ["git", "-c", "core.ignoreCase=false", "-c", f"core.excludesFile={empty_excludes}",
                 "check-ignore", "--no-index", "--", *private, *public],
                cwd=checkout, text=True, capture_output=True,
            )
        self.assertIn(result.returncode, (0, 1), result.stderr)
        self.assertCountEqual(result.stdout.splitlines(), private)


class PortableTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.reference = {"portable.json": b'{"version":1}\n'}
        self.state = dict(commit="1"*40,source_state="local",workspace_diff_sha256="2"*64)
        self.weight = "Models/pinned.onnx"
        for key,value in {"METADATA_FILES":{"tools/metadata/reader":hashlib.sha256(b"reader").hexdigest()},"FIXED":{"spektralab.exe","portable.json"},"MODELS":{self.weight:{"file":"pinned.onnx","bytes":1,"sha256":hashlib.sha256(b"m").hexdigest()}}}.items():
            patcher=patch.object(pkg,key,value)
            patcher.start()
            self.addCleanup(patcher.stop)
        for name,content in {"tools/metadata/reader":b"reader","spektralab.exe":b"exe",self.weight:b"m","Data/Sidecars/private.json":b"PRIVATE-EDIT",
                             "Cache/WebView2/Cookies":b"PRIVATE-COOKIE","Models/debug.log":b"PRIVATE-LOG"}.items():
            dest=self.root/name
            dest.parent.mkdir(parents=True,exist_ok=True)
            dest.write_bytes(content)

    def build(self,edition):
        dest=self.root/(edition+".zip")
        pkg.build_zip(dest,edition,self.root,self.root,self.reference,self.state)
        return dest

    def test_default_candidate_changes_with_commit_and_working_source(self):
        old = pkg.candidate_directory(self.state)
        for key, replacement in (("commit", "3"*40), ("workspace_diff_sha256", "4"*64)):
            state = dict(self.state, **{key: replacement})
            self.assertNotEqual(old, pkg.candidate_directory(state))
        paths = [self.build(e) for e in pkg.EDITIONS]
        with self.assertRaisesRegex(ValueError, "current checkout"):
            pkg.verify_pair(paths, self.reference, current_source=state)

    def test_failure_on_second_zip_preserves_existing_files_and_rolls_back_first(self):
        temps = [self.build(edition) for edition in pkg.EDITIONS]
        paths = [self.root / 'out-standard.zip', self.root / 'out-offline.zip']
        paths[1].write_bytes(b'previous full edition')
        with self.assertRaises(FileExistsError):
            pkg.publish_pair(temps, paths)
        self.assertFalse(paths[0].exists())
        self.assertEqual(paths[1].read_bytes(), b'previous full edition')

    def test_positive_pair_excludes_user_files_and_has_same_common_bytes(self):
        paths=[self.build(e) for e in pkg.EDITIONS]
        pkg.verify_pair(paths,self.reference)
        for path in paths:
            with zipfile.ZipFile(path) as z:
                self.assertFalse(any(b"PRIVATE-" in z.read(n) for n in z.namelist()))
        with self.assertRaisesRegex(ValueError,"Local working build"):
            pkg.verify(paths[0],"standard",self.reference,require_clean=True)

    def test_extra_missing_and_tampered_members_fail_even_with_new_manifest(self):
        clean=self.build("standard")
        prefix=pkg.ROOT_NAMES["standard"]+"/"
        for case in ("extra","missing","checksum","relabel"):
            with self.subTest(case=case):
                dest=self.root/(case+".zip")
                with zipfile.ZipFile(clean) as old,zipfile.ZipFile(dest,"w") as new:
                    for name in old.namelist():
                        data=old.read(name)
                        if case=="missing" and name.endswith(".exe"):continue
                        if case=="checksum" and name.endswith(".exe"):data=b"changed"
                        if case=="relabel" and name==prefix+pkg.MANIFEST:
                            m=json.loads(data)
                            m["files"].append(dict(path="Data/user.json",bytes=0,sha256=hashlib.sha256(b"").hexdigest()))
                            data=json.dumps(m).encode()
                        new.writestr(name,data)
                    if case=="extra":new.writestr(prefix+"Cache/secret.json",b"")
                with self.assertRaises(ValueError):pkg.verify(dest,"standard",self.reference)

    def test_wrong_model_rejected_even_when_manifest_matches_actual_bytes(self):
        (self.root/self.weight).write_bytes(b"x")
        with self.assertRaisesRegex(ValueError,"Wrong pinned model"):
            pkg.verify(self.build("offline"),"offline",self.reference)

    def test_builder_paths_across_chunk_boundary_ascii_and_wide(self):
        for encoding in ("utf8","utf-16-le"):
            secret="C:\\Users\\release-canary\\private\\file.cpp".encode(encoding)
            with self.assertRaisesRegex(ValueError,"User-profile path"):
                pkg.audit_bytes(io.BytesIO(b"x"*(pkg.CHUNK-4)+secret),"spektralab.exe",set())

    def test_common_executables_must_match(self):
        light=self.build("standard")
        (self.root/"spektralab.exe").write_bytes(b"other-build")
        with self.assertRaisesRegex(ValueError,"Common files differ"):
            pkg.verify_pair([light,self.build("offline")],self.reference)

if __name__=="__main__":
    unittest.main()
