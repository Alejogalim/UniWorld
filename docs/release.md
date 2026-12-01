# Releases and installers

Status: **Linux verified locally on 2026-12-01** (release build + smoke test, below).
Windows and macOS are built only in CI and are **not yet verified on real machines** — the
checklists at the end are the remaining work for W4.4.

Everything here runs on the machine that tags the release. No release step needs an
OpenRouter key, and none makes an AI call.

## What a release is

`.github/workflows/build-installers.yml` runs on a `v*` tag (or by hand):

| Job | Runner | Output |
| --- | --- | --- |
| `build` (windows) | `windows-latest` | `.msi`, `_x64-setup.exe` (NSIS) |
| `build` (macos) | `macos-latest`, `--target universal-apple-darwin` | `.dmg`, `.app`; `UniWorld.app.tar.gz` when signed (updater payload) |
| `build` (linux) | `ubuntu-22.04` | `.AppImage`, `.deb`, `.rpm` |
| `release` | `ubuntu-latest` | one **draft** GitHub release with every installer attached |

Before bundling, each job runs `bun install`, `bun run build` (frontend) and `bun test`. The
`build` job also fails when the uploaded artifact set is empty (`if-no-files-found: error`).

The updater endpoint is
`https://github.com/Alejogalim/UniWorld/releases/latest/download/latest.json`
(`src-tauri/tauri.conf.json` → `plugins.updater.endpoints`), which resolves only for the newest
**published, non-prerelease** release. A draft release is invisible to installed apps.

## Local Linux release build (verified)

```sh
bun install
bun run tauri build          # beforeBuildCommand runs `bun run build` first
```

Measured on 2026-12-01, Linux 7.2.15 x64, 16 cores, bun 1.4.5, tauri-cli 2.12.6, `tauri`
crate 2.12.7:

- **Wall clock: 3 m 02 s** (cargo `--release`: 2 m 38 s, bundling the rest; the first build of
  a fresh `target/` took 3 m 18 s; a rebuild after a one-line config change took 1 m 55 s).
- Version: `0.1.0`. Bundled resources include `data/registry.sqlite`; the release binary is
  15.7 MB (`src-tauri/target/release/uniworld`).

Artifacts, `src-tauri/target/release/bundle/`:

| File | Size |
| --- | --- |
| `appimage/UniWorld_0.1.0_amd64.AppImage` | 113.39 MiB (118,901,240 B) |
| `deb/UniWorld_0.1.0_amd64.deb` | 15.40 MiB (16,144,474 B) |
| `rpm/UniWorld-0.1.0-1.x86_64.rpm` | 15.40 MiB (16,148,430 B) |

The AppImage is ~7× the deb because `linuxdeploy-plugin-gtk` copies GTK3/WebKitGTK into it so it
runs on a machine without system webkit; the deb/rpm instead depend on
`libwebkit2gtk-4.1-0` and `libgtk-3-0` (Installed-Size ≈ 35 MB). The deb control file says
`Package: uni-world` and `Maintainer: you` — the bundler has no maintainer field, so that string
is cosmetic default, not a bug to chase.

### The one failure this had, and the fix

With `bundle.createUpdaterArtifacts: true` and no `TAURI_SIGNING_PRIVATE_KEY`, `tauri build`
writes all three installers and **then exits 1**:

```
A public key has been found, but no private key. Make sure to set `TAURI_SIGNING_PRIVATE_KEY` environment variable.
error: script "tauri" exited with code 1
```

It does not "skip signing gracefully": a checkout without a key could not produce a successful
build, and no `.sig`/`latest.json` is written. So the committed config ships
`"createUpdaterArtifacts": false` (Tauri's default) and CI turns it on per build with
`--config '{"bundle":{"createUpdaterArtifacts":true}}'` **only when the private key secret is
present**. `bun run tauri build` therefore works on any clone; a signed build is a CI concern.

Verified on 2026-12-01: `bunx tauri build --config '{"bundle":{"createUpdaterArtifacts":true}}'`
without a key reaches the same signing error after bundling, which proves the override is applied
and that CI will sign once `TAURI_SIGNING_PRIVATE_KEY` exists; plain `bun run tauri build` exits 0.

## Smoke test (verified)

Headless-safe, ~14 s, no AI calls, isolated from the real profile:

```sh
cd /tmp && mkdir -p uw-smoke && cd uw-smoke
export XDG_CONFIG_HOME=$PWD/config XDG_DATA_HOME=$PWD/data
export WEBKIT_DISABLE_DMABUF_RENDERER=1 APPIMAGE_EXTRACT_AND_RUN=1
timeout 14 <repo>/src-tauri/target/release/bundle/appimage/UniWorld_0.1.0_amd64.AppImage
echo "exit=$?"
```

Result: `exit=124` (still running when `timeout` killed it — it did not crash), **nothing on
stderr**, and a fresh database at `$XDG_CONFIG_HOME/com.uniworld.app/uniworld.db`
(143,360 B, 14 tables, all 13 `_sqlx_migrations` rows applied). WebKit also wrote its profile
under `$XDG_DATA_HOME/com.uniworld.app/` (CacheStorage, hsts-storage, WebKitCache).

`APPIMAGE_EXTRACT_AND_RUN=1` avoids needing FUSE; drop it on a machine that has it. Use the same
recipe on the raw binary (`src-tauri/target/release/uniworld`) if the AppImage itself is suspect.

## Updater signing — what the user must do

The updater refuses to install anything it cannot verify, so a release that should update
installed apps needs a minisign key pair. This is a one-time setup; nothing about the private key
is committed.

### 1. Generate the pair

```sh
bunx tauri signer generate -w ~/.tauri/uniworld.key
```

(CLI 2.12.6; `-w` writes the private key there and the public key to
`~/.tauri/uniworld.key.pub`. It prompts for a password — set one. `-p <password>` skips the
prompt but leaves the password in shell history; `--ci` skips prompts in a pipeline.)

Back the private key up somewhere safe and offline. If it is lost, no already-installed app can
ever be updated again: the public key baked into them only accepts that private key.

### 2. Put the public key in `src-tauri/tauri.conf.json`

The public key is safe to commit. Copy the **whole content** of `~/.tauri/uniworld.key.pub` (both
lines: `untrusted comment: …` and the base64 `RW…` line) into `plugins.updater.pubkey` as a single
JSON string, with the newline as `\n`:

```json
"plugins": {
  "updater": {
    "pubkey": "untrusted comment: minisign public key: 8F1C…\nRWQ…==",
    "endpoints": ["https://github.com/Alejogalim/UniWorld/releases/latest/download/latest.json"]
  }
}
```

It must be the key **content**, not a path. Commit it together with the version bump
(`package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` — `bun run check:version`
checks all three) *before* the tag that first uses it.

### 3. GitHub secrets the workflow expects

| Secret | Value |
| --- | --- |
| `TAURI_SIGNING_PRIVATE_KEY` | content of `~/.tauri/uniworld.key` (the whole minisign text, `untrusted comment:` line included); the bundler also accepts a path to that file on the runner |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | the password chosen in step 1 |

`TAURI_SIGNING_PRIVATE_KEY_PASSWORD` may only be empty if the key was generated without a
password — but then the tag guard (below) fails the build, because it treats an empty secret as
missing. Generate the key with a password.

What the secrets change:

- The guard step `Check updater signing secrets` runs on every `refs/tags/v*` build and stops it
  with a readable `::error::` naming the missing secret(s) instead of a late bundler crash.
- With the key present, the build step adds `--config '{"bundle":{"createUpdaterArtifacts":true}}'`
  and `tauri build` writes one `.sig` per installer, plus `UniWorld.app.tar.gz` and its `.sig` on
  macOS. A `workflow_dispatch` run on a branch without the secrets still builds plain installers
  (`createUpdaterArtifacts` stays `false`) — useful for testing, useless as an update.
- The artifact upload and the draft release now include `**/*.sig`, `**/*.tar.gz` and
  `latest.json`. Without the `.sig` files a signed build could never be verified by an installed
  app.

### 4. Publish `latest.json` with the release

The endpoint above serves a **file named `latest.json`** from the release assets. `tauri build`
signs the installers but does not write that file, and this workflow does not generate it, so the
tag's draft release needs one added by hand (or switch the release job to
`tauri-apps/tauri-action`, which generates it):

```json
{
  "version": "0.1.0",
  "notes": "What changed in this release.",
  "pub_date": "2026-12-01T12:00:00Z",
  "platforms": {
    "linux-x86_64": { "signature": "<content of UniWorld_0.1.0_amd64.AppImage.sig>", "url": "https://github.com/Alejogalim/UniWorld/releases/download/v0.1.0/UniWorld_0.1.0_amd64.AppImage" },
    "windows-x86_64": { "signature": "<content of UniWorld_0.1.0_x64-setup.exe.sig>", "url": "https://github.com/Alejogalim/UniWorld/releases/download/v0.1.0/UniWorld_0.1.0_x64-setup.exe" },
    "darwin-aarch64": { "signature": "<content of UniWorld.app.tar.gz.sig>", "url": "https://github.com/Alejogalim/UniWorld/releases/download/v0.1.0/UniWorld.app.tar.gz" },
    "darwin-x86_64": { "signature": "<same .sig as darwin-aarch64>", "url": "https://github.com/Alejogalim/UniWorld/releases/download/v0.1.0/UniWorld.app.tar.gz" }
  }
}
```

`signature` is the `.sig` file's text, not a URL. The universal macOS build shares one
`UniWorld.app.tar.gz`, so both darwin keys point at it. Once the file is an asset, publish the
draft (not prerelease) so `/releases/latest/` resolves to it. Any platform key left out is a
platform that gets no update; every entry must be complete or the whole file is rejected.

### 5. Bumping the version

Tauri compares `version` from `latest.json` with the running app. Bump the version in all three
files before tagging (`bun run check:version`), or installed apps see "no update".

## What CI does not do (yet)

- **macOS code signing and notarization.** No `APPLE_CERTIFICATE`/`APPLE_ID` secrets are wired, so
  the `.dmg` is unsigned: Gatekeeper quarantines it (`xattr -d com.apple.quarantine` or right-click
  → Open), and the same applies to the `.app.tar.gz` the updater installs. Add the secrets and
  `bundle.macOS.signingIdentity` when a Developer ID exists.
- **Windows code signing.** The `.msi`/`.exe` are unsigned → SmartScreen "unknown publisher".
- **Release notes and `latest.json`.** The draft release uses GitHub's generated notes and needs
  `latest.json` added by hand (step 4).

## Windows verification checklist

Copied from `.plans/w0-2-spike-report.md` ("Windows: what must be verified there"). None of it
can be checked on Linux; run it on the weak Windows laptop with the CI-built installer.

- [ ] 1. `cargo build` with the Windows toolchain (Tauri 2.12.7), then
  `$env:UNIWORLD_SPIKE="full"; $env:UNIWORLD_SPIKE_OUT=".plans/w0-2-spike-last-run.json"; .\src-tauri\target\debug\uniworld.exe`
  (PowerShell). Confirm exit 0 and the JSON file.
- [ ] 2. `Webview::eval_with_callback` on WebView2: the probe object round-trips (nested `null`s,
  numbers, strings) and a deliberate throw surfaces as `error`. WebView2 < 121.0.2277.86 swallows
  exceptions — check the installed runtime version.
- [ ] 3. Hidden window (`visible(false)`) + WebView2: the page loads, `readyState` reaches
  `complete`, timers are not throttled into the 30 s budget, Cloudflare passes. If WebView2
  suspends the occluded window the challenge stalls — Windows-only; needs the mapped-window
  fallback.
- [ ] 4. `WebviewUrl::External` initial load: the `navigate()` re-issue after creation does not
  deadlock (Tauri warns builders deadlock in synchronous commands/event handlers — this code
  builds the window from a spawned async task; keep it that way).
- [ ] 5. Cloudflare with the Edge user agent (`Edg/…`): if blocked, set
  `UNIWORLD_SPIKE_UA="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"`
  and re-measure.
- [ ] 6. Offscreen mapped window on multi-monitor: `(-24000,-24000)` is not clamped onto a
  monitor, `skip_taskbar(true)` hides it from the taskbar/Alt-Tab, DPI scaling does not change
  the facet layout.
- [ ] 7. `is_visible()` semantics and `navigate()` on a hidden window; `window.url()` after a
  client-side `replaceState`.
- [ ] 8. Profile/cookies: the CF clearance cookie persists across runs in the WebView2 user data
  folder (fewer challenges, like on Linux).
- [ ] 9. `omnisearch.bachelorsportal.com`, `currency.prtl.co`, `www2.daad.de` are reachable and
  the JSON payloads match the Linux sizes/keys.
- [ ] 10. Remote-page IPC: `__TAURI_INTERNALS__` exists but is denied exactly as on Linux
  (Windows uses `window.chrome.webview.postMessage`); no capability granted.
- [ ] 11. If a mapped window is ever needed in production (click-only interactions; not the API
  path): no visible flash, no focus stealing.

Installer checks specific to the shipped `.msi`/`.exe`:

- [ ] 12. Fresh install on the weak laptop: the NSIS installer completes, the app starts in a
  reasonable time, and nothing needs bun, cargo or a terminal.
- [ ] 13. WebView2 runtime: present or installed by the bootstrapper; note that a Windows 10 LTSC
  box without it must get the Evergreen installer.
- [ ] 14. App data lands in `%APPDATA%\com.uniworld.app\uniworld.db`; no crash on first run and
  on second run (migrations are idempotent).
- [ ] 15. Uninstall removes the program; the data folder behaviour is documented.
- [ ] 16. Updater: after step 4 of the signing setup, a 0.1.0 install sees `latest.json` and
  downloads a newer signed build.

## macOS verification checklist

- [ ] 1. `.dmg` mounts, app drags to `/Applications`, launches after the quarantine override
  (unsigned build).
- [ ] 2. `lipo -info UniWorld.app/Contents/MacOS/UniWorld` shows x86_64 and arm64 (universal).
- [ ] 3. First run creates `~/Library/Application Support/com.uniworld.app/uniworld.db` with the
  same 14 tables; second run does not re-run migrations.
- [ ] 4. Window, globe and Counselor render on both Apple Silicon and Intel if available.
- [ ] 5. Sidebar `webview_fetch` path: Cloudflare passes from WKWebView like it does from
  WebKitGTK (spike ran on Linux only).
- [ ] 6. Updater: `latest.json` with `darwin-aarch64`/`darwin-x86_64` entries updates an installed
  0.1.0 build from the `.app.tar.gz`.

## Version numbers and files touched by a release

- `package.json`, `src-tauri/tauri.conf.json`, `src-tauri/Cargo.toml` — same version.
- `CHANGELOG.md` — what changed.
- `src-tauri/tauri.conf.json` → `plugins.updater.pubkey` — only when the key pair is created.
- Tag `v0.1.0` → the workflow drafts the release → add `latest.json` (step 4) → publish the draft.
