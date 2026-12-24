# desktop/ — the Windows host

A WinForms shell around Microsoft Edge WebView2 that loads `../app/index.html` from a local virtual origin and gives the page a small native bridge for opening, saving and copying images. Everything is offline; navigation away from the bundled app is cancelled. The build copies `../app/` into the distributable; this folder never writes to it.

| | |
| --- | --- |
| Version | The `<Version>` element in `MemeFryer.Desktop.csproj`; the executable is `Bytefry.exe` |
| Target | `net10.0-windows`, WinForms, x64/ARM64 |
| Runtime | Microsoft Edge WebView2 Runtime only; .NET 10 ships inside the exe |
| Licence | GPL-3.0-only, matching `app/` — see `NOTICE.md` |

## Layout

```text
desktop/
  MemeFryer.Desktop/          host source (pre-rename folder/namespace kept)
    Program.cs, MainForm.cs, Bridge.cs, BridgeScript.cs, AtomicSave.cs,
    WindowChrome.cs, SelfCheck.cs, AppPaths.cs, AppIcon.cs, app.manifest
    Assets/MemeFryer.ico      generated icon (exe resource, window icon, installer)
    Assets/make-icon.py       rebuilds the .ico from assets/icon.svg; --check gates drift via icon.lock
  tests/MemeFryer.Desktop.Tests/   window-free suite
  installer/MemeFryer.iss     Inno Setup 6, per-user install
  build.mjs, test.mjs, selfcheck-report.mjs, run-dev.mjs
  NOTICE.md                   licence of the combined work
  dist/                       build output (gitignored)
```

## Commands

```sh
node desktop/test.mjs                      # every window-free check (after a build)
node desktop/build.mjs                     # portable build: dist/portable/Bytefry.exe + app/
node desktop/build.mjs --installer         # plus dist/installer/Bytefry-<version>-setup.exe
node desktop/build.mjs --release           # all release assets in dist/release/ (clean worktree required)
node desktop/build.mjs --framework-dependent  # smaller exe; needs the .NET 10 Desktop Runtime
node desktop/build.mjs --verify            # opt-in off-screen WebView2 self-check (shows no window)
node desktop/run-dev.mjs                   # debug host against the source app/ (shows a window)
```

`--runtime win-arm64` publishes ARM64; the build fails if the PE machine of `Bytefry.exe` does not match the requested runtime.

## Verification

`desktop/test.mjs` is window-free (no Form, no WebView2): it covers the bridge host, app-folder resolution, the self-check report writer and gate, the injected script, the atomic save path (staging, ACLs, identity re-checks, failure cleanup), packaging invariants, the native caption, the icon lock, and the host command line. `Bytefry.exe --selfcheck <report.json>` is the opt-in end-to-end route (real WebView2, off-screen window); `--verify` accepts only a report that parses, says `passed=true`, has no failing check, and agrees with a zero exit code. Appearance of rendered pixels, native dialogs and the caption is not established by automated checks.

## Bridge contract, version 1

`BridgeScript.Source` is injected before any page script runs, so `window.fryerHost` exists synchronously.

| Member | Result |
| --- | --- |
| `fryerHost.available` / `version` | `true` in the host (`false` with throwing stubs in a plain browser) / `1` |
| `fryerHost.hostInfo()` | `{ host, platform, arch, bridge, hostVersion, browserVersion, framework, os, dev, appDir, userDataDir, origin }` |
| `fryerHost.openImage({ title?, filter? })` | `{ name, path, mime, size, lastModified, dataUrl }`, or `null` on cancel |
| `fryerHost.saveImage({ dataUrl \| base64, mime?, suggestedName?, path?, title?, filter? })` | `{ path, size, mime }`, or `null` on cancel |
| `fryerHost.copyImage({ dataUrl })` | `{ ok, width, height }`; also copies the bitmap to the clipboard |

Rejections are `Error` objects; unknown commands reject too. `saveImage` stages bytes in a uniquely named temporary beside the destination with its own ACL (current user and LOCAL SYSTEM only), flushes, then commits by one rename after re-checking the destination identity read at path choice — a failed write never truncates the target and leaves no temporary behind. Images cross as base64 `data:` URLs. A `fryerhostready` event fires in both modes after `fryerHost` is assigned.

Limits, stated plainly: between the identity check and the rename a file can still be swapped (microseconds; Windows has no rename-with-identity); on filesystems without a file index, identity falls back to length and write time; the staging ACL cannot resist a local administrator.

## Host policy and title bar

- Virtual origin `https://meme-fryer.local/` (`DenyCors`, serves `app/` only). Every external navigation, new window and permission request is refused. Devtools/context menus/accelerators are off unless `MEME_FRYER_DEV=1` (set by `run-dev.mjs`).
- User data lives in `%LOCALAPPDATA%\MemeFryer\WebView2` (pre-rename name kept; override `MEME_FRYER_USER_DATA_DIR`). App folder resolution: `MEME_FRYER_APP_DIR`, then `app\` beside the exe, then a bounded walk up the source tree. One process, one window, `asInvoker`; no registry writes, services or scheduled tasks from the host.
- The window keeps the native Windows caption; the host only asks DWM for colours (`WindowChrome.cs`), so Snap Layouts, Alt+Space, high contrast and resize behaviour stay Windows' own. Fill and text colour are one decision: if either DWM call is refused, both revert to the system default. Failure is never fatal. The suite fails if host source ever draws its own frame.

## Packaging

- The installer is per-user (`PrivilegesRequired=lowest`), needs no elevation, and keeps its pre-rename `AppId` so installs upgrade in place. Uninstall leaves `%LOCALAPPDATA%\MemeFryer` in place. An upgraded install can leave a superseded `MemeFryer.exe` beside `Bytefry.exe`; deleting it by hand is safe.
- Single-file builds extract the WebView2 loader into the .NET cache on first run (first launch is slower). The icon comes from one source, `assets/icon.svg`, rasterised by `Assets/make-icon.py`; `Assets/icon.lock` (SHA-256 of both files) gates drift in the suite.
- Nothing is code-signed (SmartScreen warns) and there is no auto-update. Binary distribution must ship or offer the corresponding source (`desktop/` and `app/`) with the bundled notices. `dist/` is local output only.

## Names that stay

The rename covers what a user sees. These keep pre-rename names because changing them would break something else:

| Kept | Why |
| --- | --- |
| `%LOCALAPPDATA%\MemeFryer\WebView2` | installed copies' WebView2 profile; renaming needs a migration |
| Installer `AppId` | Windows' upgrade/uninstall identity; a new GUID orphans existing installs |
| `MEME_FRYER_*` env vars | configuration contract used by scripts |
| `https://meme-fryer.local/` | internal to the WebView2 mapping; documented in `app/README.md` |
| Bridge host/trace names, project folders, `.ico`/`.iss` filenames | build-internal or contract-v1 identity; not user-visible |
