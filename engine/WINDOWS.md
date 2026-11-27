# Windows build and validation

The Windows port uses the existing C++20 film/print pipeline with a Vulkan
compute backend. It includes a native RAW-to-TIFF command-line host and a
minimal Win32 viewer, plus a Qt Quick editor. These executables do not require Python at runtime. The
macOS `build.sh`, Metal implementation and Xcode frontend retain their own
build paths.

The port began at `8a3187434ced21253940f84c746b94128860a2f8` and is integrated
with the author's `Windows_Port` starting point, `61bfc49a38e92b9d7915754982de3af13245403f`.
Capabilities that have not been explicitly ported remain unsupported. Passing the local
tests does not establish whole-image equivalence with Metal or the external
Python film-model reference.

- [Native RAW and TIFF contracts](WINDOWS_NATIVE_RAW.md)
- [Minimal Win32 viewer](WINDOWS_DESKTOP.md)
- [Qt Quick editor and its separate build](../windows_UI/README.md)
- [Implemented and tested feature coverage](WINDOWS_FEATURE_COVERAGE.md)
- [ProPhoto preview, parallel RAW and direct-export validation](WINDOWS_WIDE_GAMUT.md)

## Requirements and build

The validated toolchain is 64-bit MinGW GCC 15.2 and CMake/CTest 3.25.0 on
Windows, with an NVIDIA GPU. MSVC and other GPU vendors have
not completed the same acceptance tests.

Install a C++20 MinGW compiler, CMake/CTest and Vulkan development tools. Put
the compiler and CMake tools on `PATH`; the build wrapper can find
`mingw32-make.exe` beside the compiler. Vulkan needs headers, a shader compiler
(`glslangValidator`) and an installed GPU driver. An installed Vulkan SDK can
be selected through `VULKAN_SDK`; every tool path can also be supplied
explicitly. With MinGW, the Windows Vulkan loader DLL can be used as linker
input when no SDK import library is supplied.

Run commands from the repository root:

```powershell
$build = Join-Path (Get-Location) 'build/windows'
$deps = Join-Path (Split-Path (Get-Location) -Parent) 'deps'
& .\engine\setup-libraw.ps1 -DependencyDirectory $deps
& .\engine\build-windows.ps1 `
    -BuildDirectory $build `
    -LibRawSourceDirectory (Join-Path $deps 'LibRaw-0.22.2')
```

`setup-libraw.ps1` downloads and verifies a fixed official source archive,
applies the tracked Sony ARW 6 / A7 V overlay from
`engine/third_party/libraw-arw6/`, and does not install a system-wide library.
It also upgrades an existing pristine 0.22.2 tree by applying the overlay;
CMake and the setup script reject a plain or locally patched LibRaw tree.
CMake itself does not download it. The wrapper builds, deploys adjacent MinGW
runtime DLLs, runs CTest, and writes `toolchain.json` containing source,
shader, dependency and executable hashes. A failed run records failure instead
of leaving an old success manifest.

The wrapper defaults to this checkout's `build/windows` directory. Use a
different `-BuildDirectory` when preserving an earlier baseline or building
another checkout. Do not reuse a CMake directory configured for another
source tree. `-Fresh` requires CMake 3.24 or newer; the project itself requires
CMake 3.20 or newer.

Useful options:

| Option | Effect |
|---|---|
| `-Desktop:$false` | Build the native RAW CLI and engine without the Win32 viewer |
| `-NativeRaw:$false` | Build the pixel-input engine and its tests; also disables the viewer |
| `-Compiler`, `-MakeExecutable` | Select the MinGW compiler and make program |
| `-CMakeExecutable`, `-CTestExecutable` | Select the configure/build and test tools |
| `-VulkanIncludeDirectory`, `-VulkanLibrary`, `-GlslangExecutable` | Select Vulkan development tools explicitly |
| `-LibRawSourceDirectory` | Use an already extracted, verified LibRaw 0.22.2 tree |

Direct CMake configuration supports `SPEKTRALAB_BUILD_NATIVE_RAW`,
`SPEKTRALAB_BUILD_DESKTOP` and `SPEKTRALAB_LIBRAW_SOURCE`.
`SPEKTRALAB_REQUIRE_VULKAN=ON` makes missing Vulkan tools a configuration
failure; without it, CMake can build only the portable core. The wrapper
always requires Vulkan. Generated SPIR-V and binaries stay in the build
directory; tracked baked resources do not need regeneration.

### Export, input and lens dependencies

The host links three further static dependency sets. Each is fetched and
verified by its own script; CMake never downloads them, and each script
refuses to overwrite a modified source tree. They install under `build/deps`
by default (`SPEKTRALAB_DEPS_DIR`), which is what the CMake cache uses.

```powershell
# Export codecs: libjpeg-turbo 3.2.0, libpng 1.6.59, zlib-ng 2.3.3, nasm 2.16.03
& .\engine\setup-codecs.ps1 -DependencyDirectory .\build\deps\export-codecs

# Input codecs: OpenEXR 3.5.2, Imath 3.2.3, libheif 1.23.6, libde265 1.1.3, Little CMS 2.19.1
python .\engine\setup-input-codecs.py `
    --sources .\build\deps\input-codecs `
    --build .\build\deps\input-codecs-build `
    --install .\build\deps\input-codecs\install `
    --generator "MinGW Makefiles" --cc gcc --cxx g++ --make mingw32-make --jobs 8

# Lens correction: Lensfun on a static GLib 2.86.5 (needs Meson 1.9.2 and Ninja)
python .\engine\setup-lens-codecs.py `
    --sources .\build\deps\lens-codecs `
    --build .\build\deps\lens-codecs-build `
    --install .\build\deps\lens-codecs\install `
    --generator "MinGW Makefiles" --cc gcc --cxx g++ --make mingw32-make --jobs 8
```

`setup-lens-codecs.py` also needs the PCRE2/zlib wrap archives in the GLib
`subprojects/packagecache` and two pinned subprojects (`libffi`,
`proxy-libintl`) cloned under `subprojects/`. It downloads and verifies them
itself; on a machine that cannot reach GitHub or gitlab.freedesktop.org, place
the verified archives and clones there first — the script reuses both instead
of fetching.

CMake finds the installations through their default paths
(`<deps>/export-codecs`, `<deps>/input-codecs/install`,
`<deps>/lens-codecs/install`); override with `SPEKTRALAB_CODECS_DIR`,
`SPEKTRALAB_INPUT_CODEC_PREFIX` and `SPEKTRALAB_LENS_PREFIX`.

MinGW GCC 16.2's `libgomp.a` references `dlopen`/`dlsym`, so a host link fails
with `undefined reference to 'dlopen'` unless libdl is linked **after** the
libraries. Configure the build directory once with:

```powershell
cmake -S . -B build/windows -DCMAKE_CXX_STANDARD_LIBRARIES=-ldl
```

The same flag is needed for the host-only directory used for packaging
(`SPEKTRALAB_BUILD_DESKTOP=OFF`). Putting `-ldl` in
`CMAKE_EXE_LINKER_FLAGS` is not enough: CMake emits it before the archives,
where it resolves nothing.

### Packaging the Windows portable editions

Build the standard and full offline ZIPs from one staged host. Rebuild and restage `build/host-win-x64` after engine changes (`engine/stage-host.sh` uses Git Bash on Windows and `SPEKTRALAB_DEPS_DIR` for the LibRaw and Vulkan-Headers trees). The CLI uses the pinned Windows x64 Node v24.19.0 runtime. The release guide covers the native and cross toolchains, model weights, output layout and archive checks. [Windows portable release guide](../desktop/docs/WINDOWS-RELEASES.md)

### TypeScript desktop shell

The current Windows/Linux editor is the Tauri application under `desktop/`.
Follow the [Windows build instructions](../desktop/docs/WINDOWS-RELEASES.md#build-and-verify) and build its web assets
before compiling with `tauri/custom-protocol`. Its Rust library is an `rlib`
used by the desktop executable and unit tests. It has no public Rust C ABI or
mobile library target, so the template's unused `staticlib`/`cdylib` outputs
are omitted. In particular, this prevents older MinGW linkers from attempting
to auto-export more than 65,535 symbols from an unused DLL when linking newer
Rust dependencies. No environment-specific export suppression flag is needed.

Host requests retain their workspace lease until the native response or a
confirmed child-process exit, even after the interface times out. Cancel and
ping remain available. Restart terminates and reaps the previous process
before launching its replacement; a late reply from an old host generation
cannot complete a new request or release that request's lease.
Pipe writes share the request's timeout budget and are bounded to 30 seconds;
a stalled or partial write terminates and reaps the matching host, so it
cannot indefinitely block the restart command or release a still-running job.

## Runtime and result ownership

Build outputs are in `build/windows/engine`. The native CLI is
`spk_raw_render.exe`, the minimal viewer is `SpektraLab.exe`, and regression
tools use `spektrafilm_engine.dll`. Keep each executable's adjacent runtime
DLLs, complete `resources` directory and licence notices when moving it.
The native hosts statically link the engine and LibRaw; the shared engine DLL
is still needed by tools that explicitly load it. Vulkan comes from the GPU
driver.

On Windows, `spk_result.rgba16` points to an independently owned CPU RGBA16
result. `texture` is its opaque ownership handle, **not a drawable Vulkan
image**. Respect `row_stride_px` and release with `spk_result_free`. Previously
returned results remain valid after further renders and after their session
or engine is destroyed. Existing public C API signatures are unchanged; the
three additional upstream entry points are exported, bringing the total to 28.

Compute planes and caches use device-local GPU memory. Explicit upload,
device-copy and readback operations use staging buffers; readback prefers
host-cached memory. Transfers and dispatches remain synchronous with explicit
dependencies. The original per-node flush policy remains in place. Staging
capacity is tracked separately from the engine's pool ledger; neither ledger
is a measurement of physical peak VRAM.

The October 18 memory follow-up bounds staging at 64 MiB per direction,
reclaims idle scratch, releases LibRaw earlier, streams TIFF output and saves
inactive editor caches exactly during private batch exports. See
[WINDOWS_MEMORY.md](WINDOWS_MEMORY.md) for lifetime rules, measured savings,
the disk-I/O tradeoff and regression commands.

## Reproduce the local gates

The integrated Win32 build passed **33 CTest tests** and the native RAW build
without desktop **45**; the backend-only configuration defines 26. These cover
schema, setup, GPU math and transfers, geometry, LUT/DI, C ABI ownership, TIFF,
RAW error handling, headroom math, metadata-only LibRaw linkage and desktop
conversion/viewport boundaries. The default desktop CTest does not open a
visible window or require a private RAW fixture.

```powershell
ctest --test-dir build/windows --output-on-failure
```

Python 3.11 or newer is optional test tooling. With NumPy and Pillow available, run the
portable tool tests and a generated deterministic engine fixture:

```powershell
python -m unittest discover -s engine/tests -p 'test_*.py'
python engine/tools/windows_fixture.py generate `
    --output-dir build/validation/fixture --size 180
python engine/tools/windows_fixture.py run `
    --driver build/windows/engine/spk_render_fixture.exe `
    --resources build/windows/engine/resources `
    --fixture-dir build/validation/fixture `
    --output-dir build/validation/fixture-run
python engine/tools/windows_features.py `
    --library build/windows/engine/spektrafilm_engine.dll `
    --resources build/windows/engine/resources `
    --output build/validation/features
```

The recorded Python tool gate passed 47 tests. Test outputs must use fresh
paths: the fixture and integration tools intentionally refuse overwrites.
Generated manifests bind inputs, resolved parameters, binaries, resources and
outputs by hash. Their reports explicitly distinguish local execution from
external parity.

For camera-input tests, supply your own supported RAW and follow
[WINDOWS_NATIVE_RAW.md](WINDOWS_NATIVE_RAW.md). Private RAWs and full-size
developer render outputs are not distributed with this repository.

## Correctness and performance boundaries

The Vulkan port contains 34 registered kernels, including two diagnostic
probes. The independent IIR, resample, geometry and LUT/DI tests compare with
analytic or float64 references. Grain tests check exact Philox integers and
distribution moments; they do not establish equality of every seeded Metal
Poisson draw. Exact repeated-image comparisons disable stochastic effects.
Default-effect rendering is exercised separately with grain, glare and
automatic exposure enabled.

A FIR boundary repair avoids GLSL signed remainder on negative coordinates.
The old implementation produced incorrect edge values in both whole frames
and stripes. Its output is deliberately **not** the current pixel baseline.
The corrected shader passes 144 exact boundary cases, 35 deterministic
whole/stripe/reprint combinations and a full-size ARW stripe comparison.
Material data and baked LUTs were unchanged. Stochastic stripe combinations
and external whole-image parity still need broader validation.

Recorded developer measurements on 2026-10-03 used a 4688×7028 (32.95 MP)
decoded ARW and default effects, across three processes with one first full
render, five warm full renders and five cached reprints each:

| Complete render call | Median | Range |
|---|---:|---:|
| First full | 871.41 ms | 864.83–873.88 ms |
| Warm full | 229.30 ms | 227.10–232.89 ms |
| Cached reprint | 66.72 ms | 65.33–73.46 ms |

These calls include negative-cache handling and owned CPU RGBA16 delivery.
They exclude RAW decoding, engine creation, input upload and file export.
They are historical measurements for that input and GPU, not a portable
performance guarantee or a matched 45 MP Nikon/Mac comparison. Use
`tools/windows_performance.py --help` to repeat the protocol on your own
decoded fixture. Native RAW timing is covered separately in the RAW guide.
Do not replace complete-call timing with a sum of GPU node measurements.

Formal timing disables verbose diagnostics. For a separate diagnostic run,
`SPEKTRAFILM_TRANSFER_TIMINGS=1` logs memory types, transfer byte counts,
elapsed time and staging capacity. It is disabled by default.

The existing parity entry points accept `--resources`; ctypes-based entry
points also accept `--library` (`--dylib` is an alias). Environment overrides
are `SPEKTRAFILM_ENGINE_LIBRARY` and `SPEKTRAFILM_ENGINE_RESOURCES`. External
Metal/Python film-model parity requires a matching reference checkout or
independently produced outputs; the local gates do not provide that oracle.

### One RAW through Windows and official spektrafilm

On 2026-11-27, the Windows Vulkan engine (GPU) and the official Python pipeline rendered the same Fujifilm X-T5 cat photograph. LibRaw, via rawpy, decoded the RAW once per run to scene-linear sRGB. Both pipelines received the same 1024 × 682 float32 array (SHA-256 `1b7ea5805e3a883c1dcf048b75797e6f39724c4eb791b0fbfe14b1ca24f2d2c6`). The original RAF has SHA-256 `b77b0352a02c5a9272f5e4ee0bfb9ba270cf7482a727f5ffb91cf1d41a280e2c`. [RAW sample 7271](https://raw.pixls.us/getfile.php/7271/nice/Fujifilm%20-%20X-T5%20-%2014bit%2014bit%20compressed%20%2816%3A9%29.RAF) · [Official reference commit](https://github.com/andreavolpato/spektrafilm/tree/3bb2c2d2801ff68b92019cf1dbcbb133d60832bc)

| Output | Configurations | Maximum channel error, RGB16 | Highest mean absolute channel error, RGB16 | Cached slide renders identical to fresh renders |
|---|---:|---:|---:|---:|
| sRGB | 27/27 | 1 | 0.054 | 4/4 |
| ProPhoto RGB | 27/27 | 1 | 0.045 | 4/4 |

The 27 configurations cover Portra 400 on Portra Endura, each of the seven paper development controls, four enlarger filters, camera and enlarger diffusion together and separately, Hanatos and Mallett reconstruction, input and output gamut compression choices, a combined print, and all four black/white point settings for a direct Provia 100F scan. Each active setting was also checked against the corresponding baseline to confirm it changed pixels in both pipelines. Grain, print glare, automatic exposure, halation and DIR couplers were disabled for this deterministic comparison. The separate cache check switches both scan controls during a single editing session.

Set `PYTHONPATH` to the reference checkout's `src` directory and run in its Python environment with rawpy and Pillow installed. Use the native library and resource directory from the Windows build. MinGW builds may also need `--dll-directory` pointing to their runtime DLLs.

```powershell
$env:OMP_NUM_THREADS = '1'
foreach ($space in 'sRGB', 'ProPhoto RGB') {
    python engine/tests/parity_upstream_photo.py sample.RAF --space $space --size 1024 --library build/windows-release/engine/spektrafilm_engine.dll --resources build/windows-release/engine/resources
}
```

### A print against public spektrafilm

`tests/parity_upstream_chart.py` uses the public Python runtime directly. Activate the reference environment, point `PYTHONPATH` at the reference checkout and run the chart from the SpektraLab repository root.

```powershell
$env:PYTHONPATH = (Resolve-Path '..\spektrafilm\src').Path
python engine/tests/parity_upstream_chart.py --library build/windows-release/engine/spektrafilm_engine.dll --resources build/windows-release/engine/resources
```

For a MinGW build whose runtime DLLs are in a separate directory, append `--dll-directory` followed by its `bin` directory. To test the published assets, point `--resources` at the extracted portable package's `host/engine`. The reference used here is [spektrafilm at 3bb2c2d2](https://github.com/andreavolpato/spektrafilm/tree/3bb2c2d2801ff68b92019cf1dbcbb133d60832bc).

On 2026-11-27, the Windows Vulkan engine on an NVIDIA GPU rendered a 192 × 96 linear sRGB chart through Portra 400 and Portra Endura with the standard beta.4 ZIP's resources. The chart contains an 18% grey patch, a near-white patch and six saturated colours. Grain, print glare, metering and automatic print exposure compensation were disabled. Both pipelines produced encoded sRGB prints at full resolution.

| Camera exposure | Centre of 18% grey in both outputs (RGB16) | Largest full-frame difference (16-bit codes) | Largest absolute difference against the float reference |
|---|---|---:|---:|
| 0 EV | 29794, 29751, 29752 | 1 | 1.25 × 10⁻⁵ |
| +1 EV | 41747, 42405, 42764 | 1 | 1.13 × 10⁻⁵ |

All eight patch centres matched at both exposures. As a control, offsetting only the native camera exposure by +0.02 EV produced a 491-code maximum difference and failed the existing full-frame tolerance. This test covers deterministic SDR prints for this material pair. [Chart and comparison](tests/parity_upstream_chart.py) · [Full-frame tolerances](tests/parity_render.py)
