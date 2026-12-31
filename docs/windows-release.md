# Windows Desktop release checks

Windows Desktop runs the native Tauri window and starts the bundled Windows
Agent, which starts the Linux one inside WSL 2 for the sessions that run there. The installer and portable ZIP are separate artifacts. The
[WSL 2 Agent checks](linux-pipeline.md#wsl-2-checks-for-each-release) exercise the
CLI installer and runtime. Use the Windows checks below for the NSIS installer.

## Prepare the test machine

Use a clean Windows 11 x64 machine or a Windows VM that can run WSL 2, with a
disposable Windows user and workspace. Test a machine without WSL, where
the app must start and run commands with no mention of WSL, and **Always WSL**
must say that no distribution is installed. Test one with WSL and a distribution,
in each of the three modes: all must show the same sessions and agents. Also
upgrade a 0.4.0 installation that uses the distro Nubols installed: it must stay
in use. The sessions kept inside that distro are not shown any more. Keep the
VM snapshot or test profile so you can repeat the install from the same state.
Copy the local installer and its SHA256SUMS file into the machine. Record the
Windows build, WSL version, and installer
SHA-256 before testing.
Keep any provider credentials and personal chat data out of the test profile.

## Microsoft Store package

`scripts/bundle-msix.sh` packs a `Nubols.exe` from `tauri build` and both Agents
as an MSIX. The Store signs it, so it is uploaded unsigned, with the identity
Partner Center gives (see the script). Without that identity it makes a trial that
Windows installs in Developer Mode.

Windows hides from other programs what a package writes to AppData. Installed this
way, the app therefore keeps its runtimes in `%USERPROFILE%\.nubols\desktop`,
starts the runtime outside the package, and leaves updates to the Store. Check in
an installed package that:

- a file an agent writes to `%APPDATA%` shows in File Explorer;
- a chat works on Windows and in WSL, and Settings says that the Store updates it;
- removing the app keeps `%USERPROFILE%\.nubols`.

The app's own terminal and the Claude Code setup still run inside the package:
what they write to AppData or the registry (such as `PATH`) stays hidden there.

## Verify the installer

1. Run the NSIS installer from the copied folder. Open Nubols from its Start
   menu entry. Confirm the welcome screen renders and completes.
2. Close Nubols and relaunch the installed executable from PowerShell with
   `NUBOLS_DESKTOP_WORKSPACE` set to an absolute Windows path that contains
   spaces. Reuse that value on each subsequent launch. Start a chat using a
   local test provider. Verify streamed output and reopen the saved chat.
3. Open the integrated terminal and run `pwd` and `echo 'nubols terminal'`.
   Check that the terminal starts in the selected workspace and displays output.
4. Close the window and confirm the Agent process it started exits a while later.
   Reopen the app and confirm the workspace, chats, and onboarding preferences
   are still present.
5. For an upgrade test, start with the previous installer and create a workspace,
   chat, and preference. Install the candidate over it and verify all three
   survive without a second onboarding prompt. Record the previous version and
   hash alongside the candidate. If this is the first installer, keep the
   upgrade case pending until a previous version is available.
6. Uninstall from Windows Settings and verify the installed app and shortcuts
   are removed. Confirm workspace files survive. Record each result with the
   exact installer hash.

A passed portable run provides startup and runtime evidence. Record installer
and upgrade results separately.
