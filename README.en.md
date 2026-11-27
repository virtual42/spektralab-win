# SpektraLab for Windows

SpektraLab is a portable darkroom for Windows x64. Its Vulkan engine uses the spektrafilm spectral model to expose film and make prints. Open a RAW photograph, choose a film stock, then change the paper or enlarger filters to see how they shape a print from the same negative.

![The Windows editor in split view, with the original on the left and a Fujifilm X-Tra 400 print on the right](screenshots/windows-editor-split-view.png)

[简体中文](README.md) · [Windows releases](https://github.com/virtual42/spektralab-win/releases)

## Choose a portable edition

| Windows x64 ZIP | When to use it |
|---|---|
| `*-windows-x64-classic-portable.zip` | Smaller download. Install the mask models you need from Settings or import them from an offline copy. |
| `*-windows-x64-classic-offline-portable.zip` | Includes all six model files. Choose this edition to create automatic masks without a network connection. |

Extract the **entire ZIP** into a writable folder, then open `spektralab.exe`. Both editions require the x64 Microsoft Edge WebView2 Evergreen Runtime and a Vulkan-capable GPU with its driver. For an offline workstation, have both available before first launch. [Windows release guide](desktop/docs/WINDOWS-RELEASES.md)

## Make a first print

For a practice image, try *Earthrise*, photographed by Bill Anders aboard Apollo 8 in 1968. [Download the photograph from NASA](https://science.nasa.gov/resource/apollo-8s-iconic-earthrise/)

1. Drag a RAW file or a folder into the window. TIFF, JPEG and PNG also work. RAW support depends on the camera and compression mode.
2. In **Materials**, try **Kodak Portra 400** with **Kodak Portra Endura**. Adjust exposure, then zoom to 100% to inspect grain. Change the paper to compare two prints from the same negative.
3. Open **Export**, select the JPEG recipe and set its output colour space to **sRGB**. Check the soft proof and write the file. For a 16-bit master, choose a TIFF recipe and its output colour space.

Film Edge, Date Back and half-frame pairs let you compose a strip. Generate local masks automatically or paint them by hand to adjust exposure before development or grade the finished print. The library and light table support selecting photographs, comparing prints and exporting contact sheets. Automated editing through the CLI or MCP is opt-in under Settings.

## Edit data in beta releases

Extract each beta to its own folder. Keep the previous application and its `Data/` together so you can still open and export your earlier edits. **Migration support starts with data created by the first stable Windows release.** For beta-to-beta or beta-to-stable moves, consult the destination release notes for tested migration paths. [Windows release notes](https://github.com/virtual42/spektralab-win/releases)

## Build and contribute

Windows development and releases use the `spektralab-win` branch. The desktop application lives in `desktop/` (React, TypeScript and Tauri). The C++ host, Vulkan shaders and colour pipeline live in `engine/`. [Build and verify the packages](desktop/docs/WINDOWS-RELEASES.md) · [Desktop CI](.github/workflows/desktop.yml)

Commit source, tests, build scripts, dependency locks, baked engine resources and third-party notices. Keep original photographs, sidecars, catalogs, screenshots from personal sessions, diagnostic bundles and portable user data local. Use `samples-local/` for camera fixtures and `work/` for local QA. Review the staged file list and diff before committing. [Repository ignore rules](.gitignore)

## Credits and licensing

The film and print model comes from Andrea Volpato’s spektrafilm. The desktop application and native engine are derived from Hanze Qiu’s SpektraLab. [spektrafilm](https://github.com/andreavolpato/spektrafilm) · [SpektraLab for macOS](https://github.com/JamesQiu2005/SpektraLab)

The application and native engine use **GPL-3.0-or-later**. Andrea Volpato’s spektrafilm profiles and their derived print LUTs use **CC BY-SA 4.0**. SpektraLab adds print headroom calibration and its own material profiles. Finished photographs remain yours. Libraries, fonts, model weights and platform runtimes keep their individual terms. [Application licence](COPYING) · [Profile and LUT terms](license/SPEKTRAFILM_LICENSE.txt) · [Upstream comparison and component credits](THIRD-PARTY.md)
