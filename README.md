# Nubols Desktop

A desktop window for [Nubols Agent](https://github.com/Nubols/nubols-agent):
conversations, files, terminals, agent settings and usage in one place.
Your workspace and provider credentials stay on the selected runtime.

## Runtime connections

Use the server icon in the title bar to select **This computer** or save
a connection. The composer shows the active runtime. Click that label to
manage connections. Sessions from connected runtimes appear together in
the sidebar, grouped by runtime. Selecting a session switches to its owner.
Use **Disconnect** beside a runtime to close just that connection.

- For SSH, enter `user@server` and an optional remote folder. First verify
  the host with OpenSSH and set up key-based login. Windows uses the selected
  WSL environment. The server needs a build of Nubols with SSH support.
- For HTTPS, enter `https://host` and the runtime token. The HTTPS endpoint
  must support streaming. Desktop asks for the token each time.
- For **Nubols Cloud**, select Nubols Cloud in Runtime connections, open the
  sign-in page in your browser, and enter the one-time code to approve your
  workspace. The code expires in five minutes, access is temporary, and Desktop
  does not save the Cloud token.

Desktop remembers connection names, addresses and SSH folders. Forgetting a
connection keeps the server and its chats intact. The local terminal and
local project picker are unavailable while using a remote runtime.

## Install

Download the latest version from [GitHub Releases](https://github.com/Nubols/nubols-desktop/releases/latest).

- **Windows x64:** run the installer. Nubols runs its Agent in WSL 2.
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
