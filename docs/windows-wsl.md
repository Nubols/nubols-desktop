# Windows, with or without WSL

This applies only to Windows Desktop. Linux and macOS run directly on the host.

Nubols runs on Windows itself unless you choose WSL. Installations that already
used WSL keep using it. Change it in **Settings → General**, under **Where
Nubols runs**. The sidebar names the choice beside the computer: "Windows", or
the distribution, such as "Ubuntu (WSL)".

- **Windows** needs no WSL. Commands and terminals use PowerShell, with your
  Windows programs and sign-ins. Sandbox mode is not available there. Where WSL
  is installed, sessions in its folders run in WSL, in the same list; the folder
  picker says which it will be.
- **WSL, managed by Nubols** imports a bundled WSL 2 image, which an update may
  replace.
- **WSL, your distribution** uses an installed distro and optionally a Linux
  username. Blank means the distro's default user, not necessarily root.
  Compatibility is not guaranteed.

Before switching to your own distro, Nubols checks WSL 2, the selected user's
home, basic tools, Windows workspace access and whether the bundled Agent can
start. Missing dependencies are reported, never installed automatically.

Applying a change asks for confirmation, stops the Agent and Desktop
terminals/setup jobs, then reconnects. Windows and each distro keep their own
settings and sign-ins: nothing is copied, moved or deleted. On Windows, the
sessions of the distro used before stay listed. If Nubols cannot start, its error screen offers
the same choice.

Managed Claude lives in Windows app-local storage and survives replacement of
the managed distro. Otherwise Nubols uses the Claude CLI of the selected Linux
user, or of the Windows user. **Install Claude Code** installs it there.

The choice is stored in Desktop's configuration directory as
wsl-environment.json, and takes precedence over NUBOLS_WSL_DISTRO.
Development builds without a bundled rootfs cannot use the managed distro.

Nubols never unregisters or replaces a user-owned distro, never compacts its
virtual disk, and never changes Windows' default WSL distro.

## Project folders

On Windows, the folder picker takes any folder. One inside WSL makes the session
run in that distro, so its files are never read through the slow network share.

In WSL, it accepts Windows drive paths and WSL paths such as
`\\wsl.localhost\Ubuntu\home\jorge\project`. A WSL folder must belong to the
selected distro.

## Remote servers

SSH servers use the OpenSSH client, keys and known hosts of the side Nubols runs
on. Windows' client cannot share one connection, so Nubols opens a second one to
forward the runtime's port.

## Runtime executable cache

The bundled Agent runs from a verified copy, since an update can replace the
installed file while the old Agent still runs:

- Windows: `%LOCALAPPDATA%\<app>\runtimes\<hash>\nubols.exe`. Copies of other
  versions are removed once nothing runs them.
- WSL: `~/.cache/nubols-desktop/runtimes/<sha256>/nubols` of the selected user.

Copies that differ from the bundled file are repaired. The cache holds only the
executable, not chats, credentials or project files.
