# Choose the Windows Linux environment

This setting applies only to Windows Desktop. Linux and macOS run directly on
the host and do not show it.

New installations ask for a Linux environment before starting the Agent.
Existing managed installations keep their current environment. Change it in
**Settings → General**, under **Linux environment**, or from the account menu.

- **Managed by Nubols** is the recommended, tested environment. Nubols imports
  its bundled WSL 2 image and may replace that managed distro during an update.
- **Existing WSL distribution** is an advanced, unsupported environment.
  Choose an installed distro and optionally a Linux username. Blank means the
  distro's default user, not necessarily root. Compatibility is not guaranteed.

Before switching to an existing distro, Nubols checks WSL 2, the selected
user's home, basic tools, Windows workspace access and whether the bundled
Agent can start. Missing dependencies are reported, never installed
automatically. Passing these checks does not qualify that environment.

Applying a change asks for confirmation, stops the Agent and Desktop
terminals/setup jobs, then reconnects using the chosen environment. It does
not delete either distro or move Linux files. The Windows workspace is kept;
Linux tools and Claude sign-ins may differ. Failed startup offers the
environment selector so you can switch back.

Managed Claude lives in Windows app-local storage and survives replacement
of the managed distro. An existing distro instead uses the selected Linux
user's Claude CLI and configuration; explicitly choosing Install Claude Code
there installs into that user's home. No credentials are copied.

The preference is stored in Desktop's configuration directory as
wsl-environment.json. An explicit saved choice takes precedence over the
legacy NUBOLS_WSL_DISTRO override. Development builds without a bundled rootfs
must select an existing distro; the Windows installer includes the managed
image.

Each distro has its own Linux virtual disk. Windows-mounted files are shared.
Nubols never unregisters or replaces a user-owned distro, never compacts a
user-owned virtual disk, and never changes Windows' default WSL distro.

## Project folders

The folder picker accepts Windows drive paths and WSL paths such as
`\\wsl.localhost\Ubuntu\home\jorge\project`, including Windows' extended UNC form.
A WSL folder must belong to the selected distro; Nubols reports a mismatch
instead of silently looking up the same Linux path in another distro.

The session project is independent of the Windows directory used to store
Nubols' chats and settings. File tools and Claude's subprocess use the session
project; selecting a project does not move the app's session storage.

## Runtime executable cache

Windows startup reads the bundled Agent and stages a verified copy under the
selected Linux user's ~/.cache/nubols-desktop/runtimes/<sha256>/nubols.
Validation and normal launches execute that Linux copy. Reusing the installer
path directly can hit stale executable mappings in WSL after an in-place Windows
installer update, even when its file checksum is correct.

Each runtime hash gets its own directory; changing the bundled version does not
overwrite a running executable. Existing cached copies are verified and repaired
if their contents differ. This cache contains only the executable, not chats,
credentials or project files. The workspace remains where it was configured.
