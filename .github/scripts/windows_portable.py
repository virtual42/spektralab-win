"""Build and independently audit both classic ZIPs. Only explicitly listed payload files are read."""
import argparse
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tempfile
import tarfile
import base64
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parents[2]
HERE = Path(__file__).resolve().parent
CATALOG = ROOT / "engine/host/models/windows-smart-masks.json"
MODELS = {m["path"]: m for m in json.loads(CATALOG.read_text(encoding="utf8"))["models"]}
FIXED = set((HERE / "windows-classic-files.txt").read_text(encoding="utf8").splitlines())
NOTICE_PIN = "468d839a16ea8fa7bb83fa119d3d636f9f059df590bc841b55f58a6a80b21793"
MANIFEST = "BUILD-MANIFEST.json"
OWNED_PE = {"spektralab.exe", "spektralab-host.exe", "host/engine/codecs/spk_hdr_codecs.dll"}
VERSION = json.loads((ROOT / "desktop/package.json").read_text(encoding="utf8"))["version"]
EDITIONS = ("standard", "offline")
ROOT_NAMES = {e: f"SpektraLab-{VERSION}-windows-x64-classic" + ("-offline" if e == "offline" else "") + "-portable" for e in EDITIONS}
CHUNK = 1024 * 1024

def digest(data):
    return hashlib.sha256(data).hexdigest()

def check(condition, message):
    if not condition:
        raise ValueError(message)

def safe_name(name):
    parts = name.split("/")
    return all(p and p not in (".", "..") and p == p.rstrip(". ") and not re.search(r'[:\\\x00-\x1f]', p)
               and not re.fullmatch(r'(?i)(CON|PRN|AUX|NUL|COM\d|LPT\d)(\..*)?', p) for p in parts)

def notices():
    pin = json.loads((ROOT / "license/windows-runtime-notices.json").read_text(encoding="utf8"))
    for name, want in pin["locks"].items():
        content = (ROOT / name).read_text(encoding="utf8").replace(VERSION, pin["baseline_version"])
        check(digest(content.encode()) == want, "Dependency licenses need review for " + name)
    entries = {}
    for name, want in [("windows-runtime-notices.zip", pin["archive_sha256"]), ("windows-classic-notices.zip", NOTICE_PIN)]:
        blob = (ROOT / "license" / name).read_bytes()
        check(digest(blob) == want, "Notice archive checksum changed")
        with zipfile.ZipFile(io.BytesIO(blob)) as z:
            for item in z.infolist():
                if item.is_dir():
                    continue
                key = item.filename.replace("\\", "/")
                check(safe_name(key) and key not in entries, "Unexpected notice name")
                entries[key] = z.read(item)
    return entries

def reference_content():
    files = notices()
    # Ship the current attribution even when reusing a previously staged host.
    profile_licenses = ROOT / "modern_UI/Spektrafilm/Spektrafilm/Resources/Licenses"
    for dest, source in {
        "Models/models.json": CATALOG, "Models/NOTICE.md": ROOT / "architecture/windows-offline-models.md",
        "licenses/Cargo.lock": ROOT / "desktop/src-tauri/Cargo.lock", "licenses/Cargo.toml": ROOT / "desktop/src-tauri/Cargo.toml",
        "licenses/Node-LICENSE.txt": ROOT / "desktop/agent/licenses/node-v24.19.0-LICENSE.txt",
        "licenses/package-lock.json": ROOT / "desktop/package-lock.json",
        "licenses/project/LICENSE": ROOT / "license/LICENSE", "licenses/project/SPEKTRAFILM_LICENSE.txt": ROOT / "license/SPEKTRAFILM_LICENSE.txt",
        "host/licenses/Profiles-and-LUTs-CHANGELOG.txt": profile_licenses / "Profiles-and-LUTs-CHANGELOG.txt",
        "host/licenses/Windows-alignment-NOTICE.txt": ROOT / "desktop/src-tauri/licenses/Windows-alignment-NOTICE.txt",
        "host/licenses/Product-profiles-NOTICE.md": ROOT / "engine/resources_product/NOTICE.md",
        "host/engine/Product-profiles-NOTICE.md": ROOT / "engine/resources_product/NOTICE.md",
        "README.txt": ROOT / "desktop/docs/windows-portable.txt",
    }.items():
        files[dest] = source.read_text(encoding="utf-8-sig").encode("utf8")
    files["portable.json"] = b'{"version":1}\n'
    files["spektralab-cli.cmd"] = b'@echo off\r\n"%~dp0agents\\node.exe" "%~dp0agents\\agent.mjs" %*\r\n'
    return files

def git(*args):
    return subprocess.check_output(["git", *args], cwd=ROOT)
def source_record():
    commit = git("rev-parse", "HEAD").decode().strip()
    diff = git("diff", "--binary", "--no-ext-diff", "HEAD", "--")
    untracked = sorted(filter(None, git("ls-files", "--others", "--exclude-standard", "-z").split(b"\0")))
    fingerprint = hashlib.sha256(diff)
    for raw in untracked:
        path = ROOT / os.fsdecode(raw)
        fingerprint.update(raw + b"\0")
        if path.is_symlink():
            fingerprint.update(os.readlink(path).encode())
        else:
            with path.open("rb") as f:
                fingerprint.update(hashlib.file_digest(f, "sha256").digest())
    return {"commit": commit, "source_state": "local" if diff or untracked else "clean", "workspace_diff_sha256": fingerprint.hexdigest()}

def allowed(edition, reference):
    return FIXED | METADATA_FILES.keys() | reference.keys() | (MODELS.keys() if edition == "offline" else set())

def candidate_directory(state):
    return ROOT / "desktop/release/windows" / VERSION / (state["commit"][:12] + "-" + state["workspace_diff_sha256"][:12])

def from_directory(root, name):
    if root is None:
        return None
    target = root / name
    # Resolve only allowlisted payload paths. Never follow links into a user profile.
    for candidate in (target, *target.parents):
        if candidate == root.parent:
            break
        if candidate.is_symlink() or (candidate.exists() and getattr(candidate.lstat(), "st_file_attributes", 0) & 0x400):
            raise ValueError("Linked payload path: " + name)
    return target if target.is_file() else None

def needles():
    texts = {str(ROOT), str(Path.home()), os.environ.get("GITHUB_WORKSPACE", ""), os.environ.get("USERPROFILE", "")}
    return {v.encode(enc).lower() for s in texts if len(s) > 5 for v in (s.replace("\\","/"), s.replace("/","\\")) for enc in ("utf8","utf-16-le")}

def audit_bytes(stream, name, private_paths):
    hash_object = hashlib.sha256()
    size = 0
    tail = b""
    profile = re.compile(rb"(?i)(?:[A-Z]:[/\\](?:users|documents and settings)[/\\][\w.-]+[/\\]|/(?:home|Users)/[^/\s]{1,80}/)")
    while chunk := stream.read(CHUNK):
        size += len(chunk)
        hash_object.update(chunk)
        content = (tail + chunk).lower()
        if any(marker in content for marker in private_paths):
            raise ValueError("Local build/profile path in " + name)
        if name in OWNED_PE and (profile.search(content) or profile.search(content.replace(b"\0", b""))):
            raise ValueError("User-profile path embedded in " + name)
        tail = content[-1024:]
    return size, hash_object.hexdigest()

METADATA_FILES = json.loads((HERE / "windows-metadata-files.json").read_text(encoding="utf8"))
METADATA_ARCHIVE = "exiftool-vendored.exe-13.64.0.tgz"
METADATA_INTEGRITY = "lHfNsnUytT2Yf5LMYjBosVN+HkpVtXsBi8jq9LN8vlb/c11yS5xY7l6pwG1RcRebuBD06AOLZ9RCCcAFJb+m2A=="

def metadata_content():
    cached = ROOT / ".local/deps" / METADATA_ARCHIVE
    if cached.is_file():
        blob = cached.read_bytes()
    else:
        url = "https://registry.npmjs.org/exiftool-vendored.exe/-/" + METADATA_ARCHIVE
        with urllib.request.urlopen(url, timeout=60) as response:
            blob = response.read(12 * 1024 * 1024)
    check(hashlib.sha512(blob).digest() == base64.b64decode(METADATA_INTEGRITY), "Metadata reader archive checksum mismatch")
    files = {}
    with tarfile.open(fileobj=io.BytesIO(blob), mode="r:gz") as archive:
        for name, expected in METADATA_FILES.items():
            member = "package/bin/" + name.removeprefix("tools/metadata/") if name.startswith("tools/metadata/") else "package/LICENSE"
            content = archive.extractfile(member).read()
            check(digest(content) == expected, "Invalid metadata reader payload")
            files[name] = content
    return files

def build_zip(path, edition, stage, models, reference, state):
    prefix = ROOT_NAMES[edition] + "/"
    rows = []
    with zipfile.ZipFile(path, "x", compression=zipfile.ZIP_DEFLATED, compresslevel=6, allowZip64=True) as z:
        for name in sorted(allowed(edition, reference)):
            if name in reference:
                stream = io.BytesIO(reference[name])
            else:
                if name in MODELS:
                    file = from_directory(models, name) or from_directory(models, MODELS[name]["file"])
                else:
                    file = from_directory(stage, name)
                check(file, "Required classic payload is missing: " + name)
                stream = file.open("rb")
            h = hashlib.sha256()
            size = 0
            with stream, z.open(prefix + name, "w") as output:
                while block := stream.read(CHUNK):
                    output.write(block)
                    h.update(block)
                    size += len(block)
            rows.append({"path": name, "bytes": size, "sha256": h.hexdigest()})
        manifest = dict(version=VERSION, edition=edition, **state, files=rows)
        z.writestr(prefix + MANIFEST, json.dumps(manifest, indent=2) + "\n")

def verify(path, edition, reference, expected_commit=None, require_clean=False):
    prefix = ROOT_NAMES[edition] + "/"
    names = allowed(edition, reference)
    private_paths = needles()
    with zipfile.ZipFile(path) as z:
        entries = z.infolist()
        check(len(entries) == len(names)+1 and {i.filename for i in entries} == {prefix+n for n in names | {MANIFEST}},
              "Missing, duplicate or unapproved ZIP member in " + edition)
        for info in entries:
            check(safe_name(info.filename) and not stat.S_ISLNK(info.external_attr >> 16) and not info.flag_bits & 1, "Unsafe ZIP entry")
        meta = z.read(prefix + MANIFEST)
        audit_bytes(io.BytesIO(meta), MANIFEST, private_paths)
        record = json.loads(meta)
        check(set(record) == {"version","edition","commit","source_state","workspace_diff_sha256","files"}, "Unexpected manifest metadata")
        check(record["version"] == VERSION and record["edition"] == edition and re.fullmatch(r"[0-9a-f]{40}", record["commit"]), "Wrong build identity")
        check(record["source_state"] in ("local","clean") and re.fullmatch(r"[0-9a-f]{64}", record["workspace_diff_sha256"]), "Invalid source state")
        if require_clean:
            check(record["source_state"] == "clean" and record["workspace_diff_sha256"] == digest(b""), "Local working build cannot be published")
        if expected_commit:
            check(record["commit"] == expected_commit, "Wrong source commit")
        files = {row["path"]: row for row in record["files"]}
        check(len(record["files"]) == len(names) and set(files) == names, "Invalid manifest membership")
        for name in sorted(names):
            with z.open(prefix+name) as f:
                size, actual = audit_bytes(f, name, private_paths)
            check(files[name] == {"path":name,"bytes":size,"sha256":actual}, "Checksum or length mismatch: " + name)
            if name in reference:
                check(actual == digest(reference[name]), "Wrong published license, catalog or documentation: " + name)
            if name in METADATA_FILES:
                check(actual == METADATA_FILES[name], "Wrong offline metadata reader: " + name)
            if name in MODELS:
                check(actual == MODELS[name]["sha256"] and size == MODELS[name]["bytes"], "Wrong pinned model: " + name)
    return record

def verify_pair(paths, reference, commit=None, clean=False, current_source=None):
    standard, offline = [verify(p,e,reference,commit,clean) for e,p in zip(EDITIONS, paths)]
    if current_source is not None:
        check(all(standard[k] == v for k, v in current_source.items()), "ZIP source identity differs from the current checkout")
    common = {r["path"]:r for r in offline["files"] if r["path"] not in MODELS}
    check(common == {r["path"]:r for r in standard["files"]}, "Common files differ between editions")
    check(all(offline[k] == standard[k] for k in ("version","commit","source_state","workspace_diff_sha256")), "Different source identities")

def publish_pair(temps, paths):
    created = []
    try:
        for temp, path in zip(temps, paths):
            if os.name == "nt":
                temp.rename(path)  # exclusive on Windows, including FAT/exFAT
            else:
                os.link(temp, path)  # exclusive, same filesystem as the scratch directory
            created.append(path)
    except OSError:
        for path in created:
            path.unlink()
        raise


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    commands=parser.add_subparsers(dest="command",required=True)
    notices_cmd=commands.add_parser("model-notices")
    notices_cmd.add_argument("--output",type=Path,required=True)
    audit_cmd = commands.add_parser("audit-binary", help="check a built Windows binary for private build paths")
    audit_cmd.add_argument("file", type=Path)
    assemble=commands.add_parser("build")
    assemble.add_argument("--stage",type=Path,required=True)
    assemble.add_argument("--models",type=Path,required=True)
    verify_cmd = commands.add_parser("verify")
    verify_cmd.add_argument("--current-source", action="store_true", help="also compare the ZIP identity to this working tree")
    for cmd in (assemble, verify_cmd):
        cmd.add_argument("--output",type=Path,help="ZIP directory (defaults to the candidate for this exact checkout)")
        cmd.add_argument("--commit")
        cmd.add_argument("--require-clean",action="store_true")
    args=parser.parse_args()
    if args.command == "audit-binary":
        check(args.file.name in {"spektralab-host.exe", "spektralab.exe", "spk_hdr_codecs.dll"}, "Unknown Windows binary")
        name = "host/engine/codecs/spk_hdr_codecs.dll" if args.file.name == "spk_hdr_codecs.dll" else args.file.name
        with args.file.open("rb") as stream:
            audit_bytes(stream, name, needles())
        return
    ref=reference_content()
    if args.command=="model-notices":
        for name,content in ref.items():
            if name.startswith(("Models/","host/licenses/")):
                dest=args.output/name
                dest.parent.mkdir(parents=True,exist_ok=True)
                dest.write_bytes(content)
        return
    state = source_record() if args.command == "build" or args.output is None or args.current_source else None
    output = args.output if args.output is not None else candidate_directory(state)
    paths=[output/(ROOT_NAMES[e]+".zip") for e in EDITIONS]
    if args.command=="verify":
        verify_pair(paths,ref,args.commit,args.require_clean,state)
    else:
        output.mkdir(parents=True,exist_ok=True)
        check(not any(p.exists() for p in paths), "A destination ZIP already exists")
        ref.update(metadata_content())
        with tempfile.TemporaryDirectory(dir=output) as scratch:
            temps=[Path(scratch)/p.name for p in paths]
            for e,p in zip(EDITIONS,temps):
                build_zip(p,e,args.stage.resolve(),args.models.resolve(),ref,state)
            verify_pair(temps,ref,args.commit,args.require_clean,source_record())
            publish_pair(temps, paths)
    for p in paths:
        print(p.resolve(),p.stat().st_size,"bytes verified")
if __name__ == "__main__":
    main()
