# Windows x64 portable releases

Windows ships two application ZIPs per version. Extract the whole ZIP into a writable directory and open `spektralab.exe`. Both editions need Microsoft Edge WebView2 Evergreen Runtime (x64) for the UI and a Vulkan-capable GPU and driver for rendering.

| Edition | Filename | Mask models |
|---|---|---|
| Standard portable | `SpektraLab-<version>-windows-x64-classic-portable.zip` | CPU inference runtime and catalog. Download weights as needed or import locally. |
| Full portable (offline) | `SpektraLab-<version>-windows-x64-classic-offline-portable.zip` | Same application and runtime plus all six pinned weights. |

The Windows development plan retired installer maintenance, testing and publication on 2026-11-25. Both ZIPs come directly from the same desktop executable and staged host in a single build. [Windows development plan](../../engine/WINDOWS_FULL_MIGRATION_PLAN.md)

## Build and verify

Run these commands from the repository root with Node 24.19.0, Python 3.11+ and the Windows x64 Rust target. Run `npm ci` in `desktop/` first. Stage `spektralab-host.exe`, the engine resources, the x64 inference and codec DLLs and their licenses in `build/host-win-x64/`. The Windows CI job shows where to obtain the licensed Visual Studio redistributables. The metadata reader and model weights are verified against their pinned digests.

```sh
node desktop/scripts/stage-offline-models.mjs build/windows-models build/windows-models --fetch
node desktop/scripts/package.mjs windows --host-dir build/host-win-x64 --models build/windows-models --output build/windows-artifacts
python .github/scripts/windows_portable.py verify --output build/windows-artifacts --current-source
```

Without `--output`, a local build places both ZIPs in `desktop/release/windows/<version>/<commit-prefix>-<workspace-diff-prefix>/`. Run `python .github/scripts/windows_portable.py verify` from the same checkout to locate that pair and check both full source identities. The command prints the verified absolute paths. For an explicitly selected output directory, pass `--current-source` when checking the build against the checkout. Each build requires unused destination filenames.

Use `--models` or `SPEKTRALAB_MODELS_DIR` to reuse verified local weights. For a native GNU build set `SPEKTRALAB_WIN_TOOLCHAIN=gnu`. Cross-building from macOS or Linux uses rustup's `x86_64-pc-windows-gnu` target, MinGW-w64 GCC and windres. The build stages the pinned Windows Node runtime and x64 WebView2 loader for the portable app.

CI unpacks each final ZIP on Windows and queries the extracted host. The archive verifier checks the allowed files, source identity and SHA-256, including each model in the full edition. Before release, exercise preview and export from both extracted directories on a Windows GPU.

## Edit-data compatibility

Extract each beta to a fresh directory and retain the previous executable and its data. The first stable Windows release establishes the baseline for future migrations. For a beta-to-beta or beta-to-stable migration, list the exact source and destination versions in the destination release notes only after testing the path on a copy of the old data. Check saved adjustments, mask assets, presets and an export. If the format changes, identify the affected data and explain how to open or export it in the old version. Previews in `Cache/` can be rebuilt.

## Source files and privacy

The release publisher archives the selected Git commit. Include application and engine sources, shaders, build and test scripts, dependency locks and patches, baked spectral resources, the model catalog with its hashes, and the two audited `license/windows-*-notices.zip` archives. The standard and offline application ZIPs belong in the release assets.

Keep private photos, exports, XMP and edit sidecars, catalogs, portable `Data/`, diagnostic bundles, local agent instructions and signing credentials outside the source archive. Put working photos in `samples-local/` and reports or test extractions in `work/`. Check `git diff --cached --name-status` and `git diff --cached` before committing. Ignore rules apply to untracked files. Files already committed remain in Git history. [Shared ignore rules](../../.gitignore) · [Licences and source attribution](../../THIRD-PARTY.md)

## Publish

The Windows product branch is `spektralab-win`. Once it is published, select it as the GitHub default branch so the repository homepage shows the Chinese Windows README with a link to the English edition.

1. On the reviewed `spektralab-win` sources, set the same version in `desktop/package.json`, both root entries of `desktop/package-lock.json`, the Tauri configuration, and the app entries in `Cargo.toml` and `Cargo.lock`. Add the short prerelease notes under `desktop/docs/releases/`. For example, version `1.3.4-beta.4` uses tag `spektralab-windows-v1.3.4-beta.4` and title `beta.4`.
2. Pushes and pull requests run checks. To publish, explicitly enable `publish_windows` on the **Desktop (Linux, Windows)** workflow from `spektralab-win` after reviewing the candidate. The release job waits for the Linux, Windows cross-build, native MSVC, frontend and packaging checks.
3. The publisher accepts exactly the two version-matched portable ZIPs as binary inputs. It verifies their manifests against the clean source commit and adds the corresponding source archive, build manifest and SHA-256 file. The release becomes public only after the uploaded digests match.

Published portable assets are immutable. A retry can resume a draft with the same commit and matching assets. A replacement build for a public version gets a new version and tag. [Windows releases](https://github.com/virtual42/spektralab-win/releases)

For a local Windows release, build both editions from the clean, published commit and run the archive verifier with `--commit <full-commit> --require-clean`. Extract each package and test its host on Windows. Create a draft prerelease in `virtual42/spektralab-win` targeting that exact commit. Attach the two tested ZIPs, a source ZIP from `git archive`, a build manifest identifying the local build and a SHA-256 file. Compare the uploaded digests with the local files before publishing the draft.
