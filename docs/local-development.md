# Local development

Nubols Desktop hosts the shared UI in a Tauri window and supervises a local
Agent. It does not require a Cloud account.

## Linux

Install Bun 1.3.10, Rust and [Tauri's Linux prerequisites](https://v2.tauri.app/start/prerequisites/).
Build `nubols` in a sibling `nubols-agent` checkout. From the Desktop root:

```sh
bun install --frozen-lockfile
NUBOLS_DESKTOP_RUNTIME="$(realpath ../nubols-agent/nubols)" bun run desktop:dev
```

`NUBOLS_DESKTOP_RUNTIME` can point to another Agent binary. To create local
bundles, use `bash scripts/bundle-linux.sh`; this helper expects the sibling
checkout to be named `nubols-agent`. It builds against your local system, so its
AppImage does not guarantee compatibility with older distributions. Qualified
releases use the [Linux pipeline](linux-pipeline.md).

## Windows and WSL 2

The Agent runs on Windows itself or, if chosen, inside WSL 2; see
[Windows, with or without WSL](windows-wsl.md). Release bundles include both
Agents (`nubols.exe` comes from `scripts/build-windows.sh` in the Agent) and can
include a minimal Ubuntu image that the app imports as its own `Nubols`
distribution. Existing distributions it did not create are left alone. `NUBOLS_WSL_DISTRO`
selects WSL and the distribution when nothing was chosen in the app.

For a local Windows bundle, install Bun, Rust/MSVC and Visual Studio C++ tools
on Windows, plus Docker and the Agent build dependencies in WSL. Run
`scripts/bundle-windows.ps1` in PowerShell with `-DesktopRepo` and `-AgentRepo`
set to your Linux checkout paths and `-Distro` if it is not Ubuntu. Those paths
default to the maintainer's environment; pass them explicitly on another machine.
Use `-Jobs 2` to limit build parallelism. See [Windows checks](windows-release.md)
before distributing an installer.

## Workspaces

The default is `~/NubolsWorkspace` on Linux and `%USERPROFILE%\NubolsWorkspace`
on Windows. Set `NUBOLS_DESKTOP_WORKSPACE` to an absolute path for a separate
workspace. Chats, credentials and usage live under its `.nubols` directory and
persist across app updates. Back it up before importing or replacing data.
Linux runtime diagnostics are written to `.nubols/desktop-runtime.log`.

## Develop the shared UI

Normal builds use the pinned UI archive. For live source changes, check out
`nubols-frontend` beside Desktop and run:

```sh
bun run desktop:dev:ui
```

`NUBOLS_UI_SOURCE` selects a different UI checkout. `bun run dev:ui` opens the
browser version instead; it is not the native window. Package and installer
builds keep using the pinned archive. See the UI repository's packaging guide
when preparing a replacement archive.

## Claude Code setup

Settings offers Install Claude Code when missing, Sign in when installed but
signed out, and Check connection when connected. Help is a separate link.
Installation runs the official Anthropic installer only after an explicit
click. Sign-in runs `claude auth login` in an interactive setup terminal; the
browser handles authentication and the terminal accepts a pasted code if
Claude requests one. Connection is verified through `/auth/claude?refresh=1`
before models are refreshed. Successful jobs retain their output and show Done;
failed jobs retain their output and expose Retry. Process completion is watched
independently of terminal EOF so Windows ConPTY cannot keep setup open.

On Windows itself, setup runs the official PowerShell installer and uses the
Windows user's normal CLI. In the distribution Nubols manages, the CLI and its configuration
live under the app's local data directory, `providers/claude/{home,config,bin}`,
on the Windows filesystem, outside the disposable distro. A fixed wrapper
sets HOME and CLAUDE_CONFIG_DIR consistently for both runtime calls and setup.
The regular Desktop terminal uses that same wrapper through PATH. This keeps
installation and authentication across distro replacements without reading its credential files into JavaScript or Nubols chat history. Native Linux/macOS use the
user's normal CLI installation and home/configuration.

Only fixed install/login actions are accepted over IPC. Closing or cancelling
the setup stops its process group. Installation is limited to ten minutes and
sign-in to five; Windows also enforces a Linux-side deadline if the host exits.
Only recognized HTTPS Claude authorization links can open the host browser;
setup output remains in the terminal rather than persistent application logs.

Offline checks:

```sh
bun test tests/claudeSetupLinks.test.ts
CARGO_BUILD_JOBS=2 cargo test --manifest-path src-tauri/Cargo.toml claude_setup
```

The installer/login test uses a fixture curl/CLI and temporary directories;
it does not download Claude, use provider credentials or invoke a model.
Real installation and browser authentication must still be tested manually.

Windows environment selection and its persistence rules are described in
[Windows, with or without WSL](windows-wsl.md).
