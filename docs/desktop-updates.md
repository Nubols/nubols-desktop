# Desktop releases and automatic updates

Nubols Desktop updates itself. It uses Tauri's update format and signing
(`tauri signer`, `latest.json`) but not Tauri's updater plugin: the app
downloads with the system `curl` and checks signatures with `minisign-verify`,
so updates add one small crate instead of an HTTP and TLS stack
(`src-tauri/src/updater.rs`). This page is for maintainers: the one-time setup, how a release is made, and what users see.

## What users see

About ten seconds after launch, and every six hours while it stays open, the
app reads `https://nubols.com/releases/desktop/latest.json` (a redirect to the
latest GitHub release of this repository). When that names a higher version, a
small notice offers **Update and restart**. Nothing downloads until the person
chooses it. The app then downloads the installer for its platform, checks its
signature against the public key compiled into the app, stops the runtime and
terminals, installs it and restarts. Chats, sign-ins and settings live in the
workspace's `.nubols` folder and are kept. Dismissing the notice hides that
version until a newer one appears.

| Install | Updates |
| --- | --- |
| Windows (NSIS installer) | Automatic. WSL distributions are never touched. |
| Linux AppImage | Automatic; the AppImage file is replaced in place. |
| Linux .deb | Not automatic: install the new .deb. The app stays quiet about updates. |
| macOS | Automatic, but the apps are unsigned and experimental (see below). |
| Builds without the key (local builds) | Never; the app does not check. |

## One-time setup

The update key signs every update. Keep the private key secret and backed up:
an installed app accepts updates only from the key it was built with, so losing
it means users must reinstall by hand once.

```sh
bunx tauri signer generate -w ~/.tauri/nubols-updater.key
```

Then in this repository's GitHub settings:

- secret `TAURI_SIGNING_PRIVATE_KEY`: the contents of `~/.tauri/nubols-updater.key`,
- secret `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`: its password, if you set one,
- variable `NUBOLS_UPDATER_PUBKEY`: the contents of `~/.tauri/nubols-updater.key.pub`
  (the workflow writes it into the app's config with `scripts/updater_manifest.py build-config`),
- secret `NUBOLS_RELEASE_READ_TOKEN`: only while `nubols-agent` is private, a
  token that can read its releases.

## Make a release

1. Publish the Agent release first (see `docs/releases.md` in nubols-agent),
   then pin Desktop to it. This verifies the archive and records its version,
   revision and checksum in `release/runtime.json`:

   ```sh
   python3 scripts/pin_agent_release.py 0.2.0
   ```

2. Raise the Desktop version; the updater only offers higher versions:

   ```sh
   python3 scripts/desktop_version.py set 0.3.0
   ```

3. Commit, push, and run the **Desktop release** workflow. It downloads the
   pinned Agent release, builds the Windows installer,
   the Linux .deb and AppImage (on Ubuntu 22.04) and, if selected, the macOS
   apps. It writes `latest.json` from the signatures the build produced and
   creates a **draft** release `v<version>`.
4. Review the draft and publish it as the **latest** release. Installed apps
   offer the update at their next check. Agent runtime pre-releases in this
   repository must stay marked as pre-releases so that they never become
   "latest".

The Linux release gate (`docs/linux-release.md`) still decides whether a Linux
build is supported; this workflow only produces and publishes the files.

## Signing and warnings

The update key proves an update came from you. It is separate from
operating-system code signing, which this pipeline does not do yet:

- **Windows** shows a SmartScreen warning for the unsigned installer on first
  install ("More info", then "Run anyway"). Updates install without it. A code
  signing certificate removes the warning.
- **macOS** blocks unsigned apps: users must allow Nubols in System Settings →
  Privacy & Security. Signing and notarization need an Apple Developer account.

## Test an update locally

Build two versions with a throwaway key, serve the newer one's `latest.json`
over loopback HTTP, and point the older app at it:

```sh
bunx tauri signer generate -w /tmp/test-updater.key --ci -p ''
export TAURI_SIGNING_PRIVATE_KEY="$(cat /tmp/test-updater.key)" TAURI_SIGNING_PRIVATE_KEY_PASSWORD=''
export NUBOLS_UPDATER_PUBKEY="$(cat /tmp/test-updater.key.pub)"
python3 scripts/updater_manifest.py build-config --insecure-transport > /tmp/updater.json
bunx tauri build --bundles appimage --config src-tauri/tauri.linux.conf.json --config /tmp/updater.json
# raise the version, build again, then write latest.json for the newer build:
python3 scripts/updater_manifest.py --directory <bundles> --version 0.2.1 --base-url http://127.0.0.1:8765 --output <bundles>/latest.json
NUBOLS_UPDATE_ENDPOINT=http://127.0.0.1:8765/latest.json ./Nubols_0.2.0_amd64.AppImage
```

`dangerousInsecureTransportProtocol` is only for this test: release builds
accept HTTPS feeds only.
