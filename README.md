<p align="center">
  <img src="assets/icon.svg" width="120" height="120" alt="Bytefry icon" />
</p>

<h1 align="center">Bytefry</h1>

<p align="center"><strong>Deep-fry an image on Windows — repeat JPEG crush, a bulge pinch and five filters, entirely on your machine, then save. Nothing leaves the machine.</strong></p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-GPLv3-blue" alt="GPL-3.0-only" /></a>
  <img src="https://img.shields.io/badge/language-C%23%20%2F%20.NET-512BD4?logo=dotnet&logoColor=white" alt="C# / .NET" />
  <img src="https://img.shields.io/badge/platform-Windows-2b3137?logo=windows&logoColor=white" alt="Windows" />
  <a href="https://github.com/nathwn12/bytefry/actions/workflows/ci.yml"><img src="https://github.com/nathwn12/bytefry/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
</p>

<p align="center">
  <a href="#quick-start">Quick Start</a> ·
  <a href="#why-bytefry">Why</a> ·
  <a href="#features">Features</a> ·
  <a href="#how-it-works">How it works</a> ·
  <a href="#requirements">Requirements</a> ·
  <a href="#development">Development</a> ·
  <a href="#troubleshooting">Troubleshooting</a> ·
  <a href="#license">License</a>
</p>

<p align="center">
  <img src="assets/screenshot.png" width="640" alt="Bytefry editor showing the image drop area, filter sliders, JPEG settings and bulge control" />
</p>

## Quick Start

Take the installer or the portable build from [releases](https://github.com/nathwn12/bytefry/releases/latest), then:

1. Open an image: `Ctrl+O`, paste with `Ctrl+V`, or drop a file on the stage.
2. Set the filters. Brightness, contrast, sharpen, saturation and noise re-render on release.
3. Choose where the JPEG crush runs: before the filters, after them, or both.
4. Enable bulge, click the image to add a point, drag it to move. Global strength and radius apply to every point.
5. Save with `Ctrl+S`, or copy the result to the clipboard.

WebView2 Runtime is the only prerequisite (Windows 11 already has it); the .NET runtime travels inside the executable.

## Why Bytefry

| Problem | Solution |
| --- | --- |
| Online meme editors upload your image to someone else's server | Everything runs locally and offline in a WebView2 window; nothing leaves the machine |
| A single compression pass is not deep-fried enough | Repeat JPEG crush, before and/or after the filters, at your quality setting |
| Filters alone look flat | Add a draggable bulge pinch on top of the crushed pixels |
| Untouched images getting silently re-encoded | An untouched image is written back byte for byte in its loaded format; every control starts neutral |

## Features

- **Five filters:** brightness, contrast, sharpen, saturation and noise — re-render on release.
- **Repeat JPEG crush:** run it before the filters, after them, or both.
- **Bulge pinch:** click to add a point, drag to move it, nudge with the arrow keys, `Delete` removes a focused point, `Enter` re-renders. Global strength and radius apply to every point.
- **No config file:** settings live in the window as sliders and checkboxes, and every control starts neutral.
- **Honest saves:** an untouched image passes through byte for byte; a treated JPEG saves as JPEG, a treated non-JPEG saves as PNG, and with a crush pass active the save is JPEG at the quality slider value.
- **Clipboard copy** of the finished render, and `Ctrl+S` to save.

## How it works

Bytefry is a desktop build of *Meme Deep Fryer*: a WinForms host around Microsoft Edge WebView2 serving the web layer from `app/`, with no build step for the page itself. The pipeline, unchanged from the original:

1. Optional JPEG crush **before** the filters.
2. Bulge pinch (glfx, WebGL) over the crushed pixels.
3. CamanJS filters — brightness, contrast, sharpen, saturation, noise.
4. Optional JPEG crush **after** the filters.

The canvas keeps the natural size of the loaded image up to a pixel limit; larger images are refused. Save and Copy refuse while a render is running or a point is being dragged, and a bulge drag shows a raw preview that is never exported. See [`app/README.md`](app/README.md) for the processing pipeline and full key list.

## Install

Take the installer or the portable build from [releases](https://github.com/nathwn12/bytefry/releases/latest).

- **Installer:** per-user (no administrator rights), registers the product in Apps & Features; a newer version replaces it and the uninstall entry removes it.
- **Portable zip:** unzip it and keep `Bytefry.exe` beside its `app\` folder.

## Requirements

- Windows 10 or later, x64 or ARM64, with Microsoft Edge WebView2 Runtime.
- Nothing is code-signed, so SmartScreen warns on a fresh download, and there is no auto-update.

## Development

Building needs the .NET SDK 10 (and Inno Setup 6 only for the installer). The shipped version has one cell: the `<Version>` element in `desktop/MemeFryer.Desktop/MemeFryer.Desktop.csproj`. `desktop/build.mjs` reads it and passes it to the installer.

```sh
node desktop/build.mjs                 # portable build: desktop/dist/portable/Bytefry.exe with app/ beside it
node desktop/build.mjs --installer     # plus the per-user installer (Inno Setup 6)
node desktop/build.mjs --release       # all release assets; needs a clean worktree
node desktop/test.mjs --configuration Release  # window-free host suite, after a build
node tests/run.mjs                     # headless web-layer suite (Chrome or Edge), no window
```

See [`desktop/README.md`](desktop/README.md) for the host layout, bridge contract and host policy.

## Troubleshooting

| Symptom | Fix |
| --- | --- |
| SmartScreen warns on first launch | Expected: nothing is code-signed. Confirm the download is from the releases page, then run it anyway |
| A large image is refused | The canvas keeps the natural size up to a pixel limit; resize the source first |
| Save / Copy does nothing | They refuse while a render is running or a bulge point is being dragged — release the drag and let it finish |
| Page fails to load in the window | Install the Microsoft Edge WebView2 Runtime; Windows 11 already ships it |

## License

GPL-3.0-only. See [LICENSE](LICENSE), with upstream attribution in [`app/ATTRIBUTION.md`](app/ATTRIBUTION.md).

## Status

**Active** — maintained, issues welcome.

## Links

- [Issues](https://github.com/nathwn12/bytefry/issues)
- [Releases](https://github.com/nathwn12/bytefry/releases)
- [App README](app/README.md)
- [Upstream attribution](app/ATTRIBUTION.md)
- [GPL-3.0-only licence](LICENSE)