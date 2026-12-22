# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.2.3] - 2026-12-22

Small icon-only Undo, Redo and Reset buttons with settled-snapshot
history (Reset is itself undoable), plus a corrected after-cancel
guidance message. The stale bench baseline fixture is refrozen to the
0.2.2 shipped app so `tests/bench.mjs` compares like-for-like again.

## [0.2.2] - 2026-12-22

WebView2 update, charcoal palette pass and cancel controls. The desktop host
version is 0.2.2.

### Changed

- The WebView2 package is updated from 1.0.4314.35 to 1.0.4402.50.
- Charcoal neutral palette with violet as the sole accent, 36px controls,
  6px corners and 8px spacing; the native caption follows `--panel` and
  `--text` from the page styles.
- A Cancel button and Esc now cancel a load or render, Enter on the canvas
  saves, and error messages state the next step.
- The JPEG seam pass reuses one scratch canvas instead of allocating a
  full-size canvas per pass. Output bytes are unchanged.

## [0.2.1] - 2026-12-10

Slider and bulge drags render through a preview proxy, and saves suggest a
`bytefry_` name. The desktop host version is 0.2.1.

### Added

- A preview proxy canvas capped at an 800 px longest edge carries slider and
  bulge drags, with the full canvas rendered on settle.
- Preview-proxy tests and a preview pixel probe helper.

### Changed

- Save suggests a `bytefry_` file name for passthrough and adjusted saves.

## [0.2.0] - 2026-12-10

Save follows the loaded file: passthrough writes the source bytes in their
native format, and the format select is gone.

### Changed

- Passthrough save writes the source file's bytes in its native format instead
  of re-encoding.

### Removed

- The format select. Save follows the loaded file's format.

### Fixed

- Edge fixes for misnamed host-open files and oversize loads.

## [0.1.4] - 2026-12-10

Neutral startup defaults, a lossless identity path with PNG as the default
save, and render-job cancellation.

### Added

- A lossless identity path, with PNG as the default save.

### Changed

- Neutral startup defaults, canvas sizing, render-job cancellation and the
  exit-64 CLI, with test contract updates.
- The retired nstack-fleet checkup workflow caller is removed. No product code
  changed.

### Fixed

- Host metadata and size-cap fixes.
- `Ctrl+S` stays locked until the new render starts, so the export gate no
  longer reports "Nothing to export yet." in the gap before the render begins.

## [0.1.3]

The window's title bar is the native Windows one, painted to match the app. The host, the
installer, the pipeline, the bridge contract, the portable layout and the licence are those of
0.1.2. The build and test workflow is Node scripts rather than PowerShell, and one command now
produces every release asset.

### Added

- The window's title bar is the native Windows caption, painted to match the app rather than
  redrawn by it. The host asks DWM for its immersive dark mode and, on Windows 11, for the caption
  and title colours the page's own top bar and text use. Because nothing is drawn, the drag region,
  Snap Layouts, Alt+Space and the system menu, the buttons and the resize border stay Windows' own;
  high contrast is left entirely to the system palette, and a Windows 10 build gets a dark caption
  with Windows' own title colour, which is all its DWM offers. The caption fill and its title colour
  are asked for as a pair: if either is refused, both go back to the system default.
- `node desktop/build.mjs --release` produces all three release assets in one command: the per-user
  installer, a portable zip whose entries sit at the archive root, and a source zip of the exact
  HEAD commit from `git archive`. It refuses a dirty worktree, reads each archive's roots back,
  round-trips the portable files, and prints a SHA-256 for every asset.

### Changed

- The build and test workflow is Node scripts: `desktop/build.mjs`, `desktop/test.mjs`,
  `desktop/selfcheck-report.mjs` and `desktop/run-dev.mjs`. PowerShell is gone from the repository,
  CI included, and every check the old scripts ran still runs.
- The README is one product page. Release history is this file and the release page; the
  per-release documents, the naming document and an unused signature asset are gone.

### Removed

- `desktop/build.ps1`, `desktop/test.ps1`, `desktop/selfcheck-report.ps1`, `desktop/run-dev.ps1`.
- `docs/release-0.1.0.md`, `docs/release-0.1.1.md`, `docs/release-0.1.2.md`, `docs/release-0.1.3.md`,
  `docs/naming.md`, `assets/signature.svg`.

## [0.1.2]

Two defects in the image controls and one wrong sentence in the README, all
found by a cold review. The host, the installer, the pipeline's order and
constants, the bridge contract, the portable layout and the licence are those
of 0.1.1.

### Fixed

- The bulge radius is measured in canvas pixels, like the points it pinches, so
  the same point at the same radius renders the same picture whatever size the
  window gives the stage. It was measured from the canvas's displayed size, which
  made the pinch shrink or grow with the window.
- A Quality slider at 0 exports at 0. The save treated the parsed value as a
  truthiness test, so the slider's lowest setting silently produced a 0.8 file.
  The 0.8 default is unchanged for when the after-filters pass is off.
- The README no longer says nothing is written to the registry: the installer
  registers the per-user Apps & Features entry it always did, and the host
  process is now described as the thing that writes nothing.

## [0.1.1]

The icon change only: the host, the processing pipeline, the bridge contract and
the packaging are those of 0.1.0.

### Changed

- The icon is a transparent Bytefry mark drawn from one vector source,
  `assets/icon.svg`, so the background is whatever the icon sits on rather than a
  ground baked into the image. That one file is also what the README shows.
- `Assets/make-icon.py` rasterises that SVG into `Assets/MemeFryer.ico` at 16, 24,
  32, 48, 64, 128 and 256 px and writes `Assets/icon.lock`, the sha256 of both
  files. The window-free suite compares the lock with the files directly, so the
  checks stay red on a machine with no Python when either side is edited without
  the other; `--check` is that comparison plus a full re-render.
- One `.ico` still feeds the executable's Win32 resource, the window icon and the
  installer, and the suite now proves each frame is well formed, fully
  transparent at its edges, and the app's own palette.

### Removed

- `Assets/icon-source.png`, the opaque bitmap the previous icon was traced from.

## [0.1.0]

The executable, the window title, the product metadata and the installer display
name are Bytefry. The data folder, the virtual host name and the environment
variables keep the pre-rename names (`MemeFryer`, `meme-fryer.local`,
`MEME_FRYER_*`), because a shipped install already owns them.

### Added

- A Windows host: one WinForms shell around one WebView2 view, built as
  `Bytefry.exe` with an `app\` folder beside it.
- The web layer it serves: plain HTML, CSS and JavaScript with no jQuery, no
  analytics and no service worker.
- The upstream pipeline in the upstream order: an optional JPEG crush, the glfx
  bulge over those pixels, CamanJS filters (brightness, contrast, sharpen,
  saturation, noise), then an optional JPEG crush again. The 800 px canvas cap and
  the per-pass quality jitter are upstream behaviour.
- Crush controls: 28 passes at 0.175 quality by default, placed before the
  filters, after them, or both.
- Bulge points: click to add one, drag to move it, arrow keys to nudge it by 1%
  of the image, `Delete` to remove it, `Enter` to re-render.
- Editing keys: `Ctrl+O` opens an image, `Ctrl+V` pastes one from the clipboard,
  `Ctrl+S` saves the result. Save and Copy refuse while a render is running or a
  point is being dragged, so a half-finished canvas is never encoded.
- No network surface: the page declares `connect-src 'none'`, and the host
  cancels navigation, new windows and permission requests outside its own virtual
  origin.
- Packaging: a self-contained single-file build of the host, a per-user installer
  that needs no elevation, `win-arm64` output, and a check that fails when the
  executable's PE machine disagrees with the requested runtime.
- An off-screen self-check: `--selfcheck <report.json>` runs the host outside
  every monitor and writes a JSON report, which the shared report gate
  (`desktop/selfcheck-report.mjs`) accepts only when it parses, reports
  `passed: true`, carries no failing check, and agrees with a zero exit code.
- Tests: a window-free C# suite plus that report gate (`desktop/test.mjs`), a
  deterministic headless web-layer suite (`node tests/run.mjs`), and an opt-in
  measurement of the load path (`node tests/bench.mjs`).
- GPL-3.0-only, with the upstream attribution in `app/ATTRIBUTION.md` and the
  vendored-library notices beside the vendored files.
