# Windows Desktop release checks

Windows Desktop runs the native Tauri window and starts the bundled Windows
Agent, or the Linux one inside WSL 2 if chosen in Settings. The installer and portable ZIP are separate artifacts. The
[WSL 2 Agent checks](linux-pipeline.md#wsl-2-checks-for-each-release) exercise the
CLI installer and runtime. Use the Windows checks below for the NSIS installer.

## Prepare the test machine

Use a clean Windows 11 x64 machine or a Windows VM that can run WSL 2, with a
disposable Windows user and workspace. Test a machine without WSL, where
the app must start and run commands with no mention of WSL; then choose **WSL,
managed by Nubols** there (the app offers **Install WSL**) and on one with WSL but
no `Nubols` distro (the app imports its bundled image). Keep the
VM snapshot or test profile so you can repeat the install from the same state.
Copy the local installer and its SHA256SUMS file into the machine. Record the
Windows build, WSL version, the bundled `nubols-rootfs.version`, and installer
SHA-256 before testing.
Keep any provider credentials and personal chat data out of the test profile.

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
