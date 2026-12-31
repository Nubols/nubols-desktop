# Nubols Desktop

A desktop window for [Nubols Agent](https://github.com/Nubols/nubols-agent):
conversations, files, terminals, agent settings and usage in one place.
Your workspace and provider credentials stay on the selected machine.

## Machines and remote controls

A **machine** is where Nubols runs: this computer (**Local**), your Nubols Cloud
workspace, or a server. Manage them in **Settings → Machines**, or add one with
the **+** below the sessions. The sidebar groups sessions by machine, and
selecting a session switches to its machine.

- **Nubols Cloud:** choose **Log into Nubols Cloud** and enter the one-time code
  in your browser. You stay logged in until you choose **Log out**, which also
  takes this computer off your account.
- **SSH:** enter `user@server` and an optional remote folder. First verify
  the host with OpenSSH and set up key-based login. Windows uses the
  OpenSSH client of the side Nubols runs on: Windows or WSL. The server needs a build of Nubols with SSH support.
- **HTTPS:** enter `https://host` and its access token. The endpoint must
  support streaming. Desktop asks for the token each time.

Desktop remembers names, addresses and SSH folders. **Remove** keeps the server
and its chats intact. The local project picker is unavailable while using
another machine.

A **remote control** is a device that may use this computer, such as your phone.
Allow and remove them in **Settings → Remote controls**; see
[Use Nubols from your phone](https://github.com/Nubols/nubols-agent/blob/main/docs/phone.md).

## Install

Download the latest version from [GitHub Releases](https://github.com/Nubols/nubols-desktop/releases/latest).

- **Windows x64:** run the installer. WSL is optional:
  [choose where Nubols runs](docs/windows-wsl.md).
- **Linux x86_64:** use the AppImage or Debian package.
- **macOS:** experimental source builds only; no qualified download yet.

Windows installer and Linux AppImage builds support signed updates from Settings.
For Debian packages, install the newer package when updating.

## Develop locally

Install Bun 1.3.10, Rust and [Tauri's platform prerequisites](https://v2.tauri.app/start/prerequisites/).
Build the Agent in a sibling `nubols-agent` checkout, then run on Linux:

```sh
bun install --frozen-lockfile
NUBOLS_DESKTOP_RUNTIME="$(realpath ../nubols-agent/nubols)" bun run desktop:dev
```

See [local development](docs/local-development.md) for the Windows build,
workspace locations and shared UI development.

## Documentation

- [Contributing and local checks](CONTRIBUTING.md)
- [Linux builds and qualification](docs/linux-pipeline.md)
- [Windows installer checks](docs/windows-release.md)
- [Updates and rollback](docs/desktop-updates.md)

The interface comes from [Nubols UI](https://github.com/Nubols/nubols-frontend).
This repository owns the native window, local runtime, terminals and installers.

## License

[MIT](LICENSE). See [third-party notices](THIRD_PARTY_NOTICES.md) for included assets and dependencies.
