# Windows, with or without WSL

This applies only to Windows Desktop. Linux and macOS run directly on the host.

Choose in **Settings → General**, under **Where sessions run**:

- **Match the folder** (the default): sessions in Windows folders run in
  PowerShell, with your Windows programs and sign-ins. Those in WSL folders run
  in that distribution. Without WSL installed, everything runs on Windows.
- **Always Windows**: every session runs in PowerShell, also in WSL folders,
  which are slower to read from Windows.
- **Always WSL**: every session runs in one distribution, also in Windows
  folders. Pick one of yours, and optionally a Linux username (blank means its
  default user, not necessarily root). Without one, run `wsl --install` in
  PowerShell first. Installations that already used WSL keep this.
  Compatibility with every distro is not guaranteed.

Versions up to 0.4.0 could install a distro of their own, named `Nubols`. If you
use it, it keeps working and stays in the list as **Installed by Nubols**, but
nothing updates it any more. Nubols never removes it.

This changes only where sessions run. The list of sessions and folders, the
agents, settings and provider sign-ins are the same in all three, kept in
`.nubols` in your Windows home folder. Claude Code signs in separately on Windows
and in each distro. Hovering a folder in the sidebar shows its full path and
where it runs. Sandbox mode works only in WSL.

Before switching to your own distro, Nubols checks WSL 2, the selected user's
home, basic tools, Windows workspace access and whether the bundled Agent can
start. Missing dependencies are reported, never installed automatically.

Applying a change asks for confirmation, stops the Agent and Desktop
terminals/setup jobs, then reconnects. If Nubols cannot start, its error screen
offers the same choice.

Versions up to 0.4.0 kept a separate `.nubols` in the distro. It is no longer
read, and Nubols never deletes it.

Nubols uses the Claude CLI of the selected Linux user, or of the Windows user.
**Install Claude Code** installs it there. With the distro Nubols installed,
Claude lives in Windows app-local storage.

The choice is stored in Desktop's configuration directory as
wsl-environment.json, and takes precedence over NUBOLS_WSL_DISTRO.

Nubols never unregisters or replaces a user-owned distro, never compacts its
virtual disk, and never changes Windows' default WSL distro.

## Project folders

The folder picker takes any folder, in Windows or in WSL. When matching the
folder, one inside WSL makes the session run in that distro, so its files are
never read through the slow network share.

## Remote servers

SSH servers use the OpenSSH client, keys and known hosts of Windows or, with
**Always WSL**, of the chosen distro. Windows' client cannot share one connection, so Nubols opens a second one to
forward the runtime's port.

## Runtime executable cache

The bundled Agent runs from a verified copy, since an update can replace the
installed file while the old Agent still runs:

- Windows: `%LOCALAPPDATA%\<app>\runtimes\<hash>\nubols.exe`. Copies of other
  versions are removed once nothing runs them.
- WSL: `~/.cache/nubols-desktop/runtimes/<sha256>/nubols` of the selected user.

Copies that differ from the bundled file are repaired. The cache holds only the
executable, not chats, credentials or project files.
