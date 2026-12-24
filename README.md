<p align="center">
  <img src="assets/icon.svg" width="120" height="120" alt="Bytefry icon" />
</p>

# Bytefry

Deep-fry an image on Windows: repeat JPEG crush, a bulge and five filters, all on your machine, then save. A desktop build of *Meme Deep Fryer* running offline in a WinForms window around Microsoft Edge WebView2; nothing leaves the machine.

<p align="center">
  <img src="assets/screenshot.png" width="640" alt="Bytefry editor showing the image drop area, filter sliders, JPEG settings and bulge control" />
</p>

## Install

Take the installer or the portable build from [releases](https://github.com/nathwn12/bytefry/releases/latest). The installer is per-user (no administrator rights) and registers the product in Apps & Features, which a newer version replaces and the uninstall entry removes. The portable zip must be unzipped and `Bytefry.exe` kept beside its `app\` folder. WebView2 Runtime is the only prerequisite (Windows 11 already has it); the .NET 10 runtime travels inside the executable.

1. Open an image: `Ctrl+O`, paste with `Ctrl+V`, or drop a file on the stage.
2. Set the filters. Brightness, contrast, sharpen, saturation and noise re-render on release.
3. Choose where the JPEG crush runs: before the filters, after them, or both.
4. Enable bulge, click the image to add a point, drag it to move. Global strength and radius apply to every point.
5. Save with `Ctrl+S`, or copy the result to the clipboard.

Settings live in the window as sliders and checkboxes; there is no config file, and every control starts neutral so an untouched image passes through losslessly. Save follows the edits: an untouched image is written back byte for byte in its loaded format, a treated JPEG saves as JPEG, a treated non-JPEG saves as PNG, and with a crush pass active the save is JPEG at the quality slider value. Save and Copy refuse while a render is running or a point is being dragged. The canvas keeps the natural size of the loaded image up to a pixel limit; larger images are refused. See [`app/README.md`](app/README.md) for the processing pipeline and full key list.

## Requirements

- Windows 10 or later, x64 or ARM64, with Microsoft Edge WebView2 Runtime.
- Nothing is code-signed, so SmartScreen warns on a fresh download, and there is no auto-update.

## Development

```sh
node desktop/build.mjs                 # portable build: desktop/dist/portable/Bytefry.exe with app/ beside it
node desktop/build.mjs --installer     # plus the per-user installer (Inno Setup 6)
node desktop/build.mjs --release       # all release assets; needs a clean worktree
node desktop/test.mjs --configuration Release  # window-free host suite, after a build
node tests/run.mjs                     # headless web-layer suite (Chrome or Edge), no window
```

Building needs the .NET SDK 10 (and Inno Setup 6 only for the installer). The shipped version has one cell: the `<Version>` element in `desktop/MemeFryer.Desktop/MemeFryer.Desktop.csproj`. `desktop/build.mjs` reads it and passes it to the installer. See [`desktop/README.md`](desktop/README.md) for the host layout, bridge contract and host policy.

GPL-3.0-only. See [LICENSE](LICENSE), with upstream attribution in [`app/ATTRIBUTION.md`](app/ATTRIBUTION.md).

## Status

**Active** — maintained, issues welcome.

## Links

- [Issues](https://github.com/nathwn12/bytefry/issues)
- [Releases](https://github.com/nathwn12/bytefry/releases)
- [App README](app/README.md)
- [Upstream attribution](app/ATTRIBUTION.md)
- [GPL-3.0-only licence](LICENSE)
