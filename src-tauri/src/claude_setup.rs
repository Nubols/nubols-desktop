//! Fixed setup commands for the Claude and Antigravity CLIs. On Windows itself they run in PowerShell.
//! For its own WSL distribution, Windows keeps tooling/auth outside its disposable WSL distro.
use portable_pty::CommandBuilder;
use serde::Deserialize;
use std::{fs, path::PathBuf};

#[derive(Clone, Copy, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Action {
    Install,
    Login,
}

#[derive(Clone, Copy, Deserialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum Provider {
    Claude,
    Antigravity,
}

const WRAPPER: &str = r#"#!/bin/sh
set -eu
root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
exec env HOME="$root/home" CLAUDE_CONFIG_DIR="$root/config" "$root/home/.local/bin/claude" "$@"
"#;

const INSTALL: &str = r#"set -eu
root=$1
managed=$2
if test "$managed" = yes; then
  export HOME="$root/home" CLAUDE_CONFIG_DIR="$root/config"
  mkdir -p "$HOME" "$CLAUDE_CONFIG_DIR" "$root/bin"
fi
printf 'Installing Claude Code from the official Anthropic installer...\n'
script="$root/install.sh"
curl --proto '=https' --tlsv1.2 -fsSL https://claude.ai/install.sh -o "$script"
bash "$script"
if test "$managed" = yes; then
  test -x "$HOME/.local/bin/claude"
  printf '%s' "$3" > "$root/bin/claude"
  chmod 700 "$root/bin/claude"
  "$root/bin/claude" --version
else
  "$HOME/.local/bin/claude" --version
fi
"#;

const ANTIGRAVITY_INSTALL: &str = r#"set -eu
printf 'Installing Antigravity from the official Google installer...\n'
script="$1/install-antigravity.sh"
curl --proto '=https' --tlsv1.2 -fsSL https://antigravity.google/cli/install.sh -o "$script"
bash "$script"
"$HOME/.local/bin/agy" --version
"#;

const LOGIN: &str = r#"set -eu
root=$1
managed=$2
if test "$managed" = yes; then
  cli="$root/bin/claude"
elif test -n "${NUBOLS_CLAUDE_CODE:-}"; then
  cli=$NUBOLS_CLAUDE_CODE
elif command -v claude >/dev/null 2>&1; then
  cli=$(command -v claude)
else
  cli="$HOME/.local/bin/claude"
fi
if ! test -x "$cli"; then printf 'Claude Code is not installed in this runtime.\n' >&2; exit 127; fi
exec "$cli" auth login
"#;

#[cfg_attr(not(windows), allow(dead_code))]
const WINDOWS_INSTALL: &str = r#"$ErrorActionPreference = 'Stop'
Write-Host 'Installing Claude Code from the official Anthropic installer...'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Invoke-RestMethod -UseBasicParsing https://claude.ai/install.ps1 | Invoke-Expression
& (Join-Path $env:USERPROFILE '.local\bin\claude.exe') --version
exit $LASTEXITCODE"#;

#[cfg_attr(not(windows), allow(dead_code))]
const WINDOWS_ANTIGRAVITY_INSTALL: &str = r#"$ErrorActionPreference = 'Stop'
Write-Host 'Installing Antigravity from the official Google installer...'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
Invoke-RestMethod -UseBasicParsing https://antigravity.google/cli/install.ps1 | Invoke-Expression
& (Join-Path $env:LOCALAPPDATA 'agy\bin\agy.exe') --version
exit $LASTEXITCODE"#;

#[cfg_attr(not(windows), allow(dead_code))]
const WINDOWS_LOGIN: &str = r#"$cli = $env:NUBOLS_CLAUDE_CODE
if (!$cli) { $cli = (Get-Command claude.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source }
if (!$cli) { $cli = Join-Path $env:USERPROFILE '.local\bin\claude.exe' }
if (!(Test-Path -LiteralPath $cli -PathType Leaf)) { Write-Host 'Claude Code is not installed on Windows.'; exit 127 }
& $cli auth login
exit $LASTEXITCODE"#;

pub fn root(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let path = super::package::shared_files(app)?.join("providers/claude");
    fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o700)).map_err(|e| e.to_string())?;
    }
    Ok(path)
}

#[cfg(windows)]
pub fn wrapper(app: &tauri::AppHandle) -> Result<String, String> {
    if super::wsl_environment::managed() { super::wsl_path(&root(app)?.join("bin/claude")) } else { Ok(String::new()) }
}

pub struct Control {
    pub pid_file: String,
    pub local_pid_file: PathBuf,
    #[cfg(windows)]
    pub distro: String,
    #[cfg(windows)]
    pub user: Option<String>,
    /// The setup program, set once it started.
    #[cfg(windows)]
    pub process: Option<u32>,
    #[cfg(windows)]
    pub native: bool,
}
impl Control {
    pub fn stop(&self) {
        let script = r#"if test -r "$1"; then read -r pid < "$1"; case "$pid" in ''|*[!0-9]*) exit 1;; esac; kill -TERM -- "-$pid" 2>/dev/null || true; sleep 0.1; kill -KILL -- "-$pid" 2>/dev/null || true; rm -f -- "$1"; fi"#;
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            if self.native {
                if let Some(process) = self.process {
                    let _ = std::process::Command::new("taskkill.exe")
                        .args(["/T", "/F", "/PID", &process.to_string()])
                        .creation_flags(super::CREATE_NO_WINDOW)
                        .output();
                }
                return;
            }
            let mut command = std::process::Command::new("wsl.exe");
            command.args(["--distribution", &self.distro]);
            if let Some(user) = &self.user { command.args(["--user", user]); }
            let _ = command.args([
                    "--exec",
                    "bash",
                    "-c",
                    script,
                    "nubols-claude-stop",
                    &self.pid_file,
                ])
                .creation_flags(super::CREATE_NO_WINDOW)
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status();
        }
        #[cfg(unix)]
        {
            let _ = std::process::Command::new("bash")
                .args(["-c", script, "nubols-claude-stop", &self.pid_file])
                .stdin(std::process::Stdio::null())
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status();
        }
    }
    pub fn forget_pid(&self) {
        let _ = fs::remove_file(&self.local_pid_file);
    }
}

pub fn command(
    app: &tauri::AppHandle,
    provider: Provider,
    action: Action,
    id: &str,
) -> Result<(CommandBuilder, Control), String> {
    // The runtime runs Antigravity's sign-in itself.
    if provider == Provider::Antigravity && !matches!(action, Action::Install) {
        return Err("Antigravity has no such setup step.".into());
    }
    let root = root(app)?;
    let pid = root.join(format!("setup-{id}.pid"));
    #[cfg(windows)]
    if super::wsl_environment::native() {
        let mut cmd = CommandBuilder::new("powershell.exe");
        cmd.args(["-NoLogo", "-NoProfile", "-Command", match action {
            Action::Install if provider == Provider::Antigravity => WINDOWS_ANTIGRAVITY_INSTALL,
            Action::Install => WINDOWS_INSTALL,
            Action::Login => WINDOWS_LOGIN,
        }]);
        cmd.cwd(&root);
        return Ok((cmd, Control {
            pid_file: String::new(),
            local_pid_file: pid,
            distro: String::new(),
            user: None,
            process: None,
            native: true,
        }));
    }
    #[cfg(windows)]
    let (directory, pid_file, managed) = (super::wsl_path(&root)?, super::wsl_path(&pid)?, if super::wsl_environment::managed() { "yes" } else { "no" });
    #[cfg(unix)]
    let (directory, pid_file, managed) = (
        root.to_string_lossy().into_owned(),
        pid.to_string_lossy().into_owned(),
        "no",
    );
    let script = match action {
        Action::Install if provider == Provider::Antigravity => ANTIGRAVITY_INSTALL,
        Action::Install => INSTALL,
        Action::Login => LOGIN,
    };
    // The Linux PTY is already a session leader. WSL needs a Linux setsid in
    // addition to Windows ConPTY so cancellation kills the actual CLI tree.
    #[cfg(windows)]
    let mut cmd = {
        let mut c = CommandBuilder::new("wsl.exe");
        c.args(["--distribution", &super::wsl_setup::active_distro()]);
        if let Some(user) = super::wsl_setup::active_user() { c.args(["--user", &user]); }
        c.args([
            "--cd",
            &directory,
            "--exec",
            "setsid",
            "--wait",
            "bash",
        ]);
        c
    };
    #[cfg(unix)]
    let mut cmd = {
        let mut c = CommandBuilder::new("bash");
        c.cwd(&root);
        c
    };
    #[cfg(windows)] let session_script = "umask 077; printf '%s\\n' \"$$\" > \"$1\"; shift; exec timeout --foreground --kill-after=2s \"$5\" bash -c \"$1\" nubols-claude-setup \"$2\" \"$3\" \"$4\"";
    #[cfg(unix)] let session_script = "umask 077; printf '%s\\n' \"$$\" > \"$1\"; shift; exec bash -c \"$1\" nubols-claude-setup \"$2\" \"$3\" \"$4\"";
    let seconds = match action {
        Action::Install => "600",
        Action::Login => "300",
    };
    cmd.args([
        "-c",
        session_script,
        "nubols-claude-session",
        &pid_file,
        script,
        &directory,
        managed,
        WRAPPER,
        seconds,
    ]);
    cmd.env("TERM", "xterm-256color");
    Ok((
        cmd,
        Control {
            pid_file,
            local_pid_file: pid,
            #[cfg(windows)]
            distro: super::wsl_setup::active_distro(),
            #[cfg(windows)]
            user: super::wsl_setup::active_user(),
            #[cfg(windows)]
            process: None,
            #[cfg(windows)]
            native: false,
        },
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(unix)]
    #[test]
    fn managed_install_and_login_share_persistent_home() {
        use std::os::unix::fs::PermissionsExt;
        let directory =
            std::env::temp_dir().join(format!("nubols-claude-fixture-{}", crate::random_token()));
        let root = directory.join("private provider with spaces");
        let bin = directory.join("fixture-bin");
        fs::create_dir_all(&root).unwrap();
        fs::create_dir_all(&bin).unwrap();
        let installer = directory.join("fake-installer.sh");
        fs::write(
            &installer,
            r#"set -eu
mkdir -p "$HOME/.local/bin"
cat > "$HOME/.local/bin/claude" <<'CLI'
#!/bin/sh
if test "$1" = --version; then echo 'fixture Claude'; exit 0; fi
test "$1 $2" = 'auth login'
printf 'home=%s\nconfig=%s\n' "$HOME" "$CLAUDE_CONFIG_DIR"
CLI
chmod 700 "$HOME/.local/bin/claude"
"#,
        )
        .unwrap();
        let curl = bin.join("curl");
        fs::write(
            &curl,
            "#!/bin/sh\nwhile test \"$1\" != -o; do shift; done\ncp \"$FAKE_INSTALLER\" \"$2\"\n",
        )
        .unwrap();
        fs::set_permissions(&curl, fs::Permissions::from_mode(0o700)).unwrap();
        let result = std::process::Command::new("bash")
            .args([
                "-c",
                INSTALL,
                "fixture",
                root.to_str().unwrap(),
                "yes",
                WRAPPER,
            ])
            .env("PATH", format!("{}:/usr/bin:/bin", bin.display()))
            .env("FAKE_INSTALLER", &installer)
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        let login = std::process::Command::new("bash")
            .args(["-c", LOGIN, "fixture", root.to_str().unwrap(), "yes"])
            .output()
            .unwrap();
        assert!(login.status.success());
        let output = String::from_utf8_lossy(&login.stdout);
        assert!(output.contains(&format!("home={}/home", root.display())));
        assert!(output.contains(&format!("config={}/config", root.display())));
        fs::remove_dir_all(directory).unwrap();
    }

    #[cfg(unix)]
    #[test]
    fn cancellation_stops_the_setup_process_group() {
        use std::os::unix::process::CommandExt;
        let path =
            std::env::temp_dir().join(format!("nubols-claude-pid-{}", crate::random_token()));
        let mut child = std::process::Command::new("bash")
            .args([
                "-c",
                "printf '%s' \"$$\" > \"$1\"; exec sleep 60",
                "fixture",
                path.to_str().unwrap(),
            ])
            .process_group(0)
            .spawn()
            .unwrap();
        for _ in 0..100 {
            if path.exists() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        let control = Control {
            pid_file: path.to_string_lossy().into_owned(),
            local_pid_file: path,
        };
        control.stop();
        let stopped = (0..100).any(|_| {
            if child.try_wait().unwrap().is_some() {
                true
            } else {
                std::thread::sleep(std::time::Duration::from_millis(10));
                false
            }
        });
        if !stopped {
            let _ = child.kill();
        }
        let _ = child.wait();
        control.forget_pid();
        assert!(stopped, "the setup process must not survive cancellation");
    }

    #[test]
    fn setup_uses_only_fixed_actions() {
        assert!(serde_json::from_str::<Action>("\"install\"").is_ok());
        assert!(serde_json::from_str::<Action>("\"login\"").is_ok());
        assert!(serde_json::from_str::<Action>("\"rm -rf /\"").is_err());
        assert!(serde_json::from_str::<Provider>("\"antigravity\"").is_ok());
        assert!(serde_json::from_str::<Provider>("\"another\"").is_err());
        assert!(ANTIGRAVITY_INSTALL.contains("https://antigravity.google/cli/install.sh"));
        assert!(WINDOWS_ANTIGRAVITY_INSTALL.contains("https://antigravity.google/cli/install.ps1"));
        assert!(INSTALL.contains("https://claude.ai/install.sh"));
        assert!(LOGIN.contains("auth login"));
        assert!(WINDOWS_INSTALL.contains("https://claude.ai/install.ps1"));
        assert!(WINDOWS_LOGIN.contains("auth login"));
        assert!(WRAPPER.contains("CLAUDE_CONFIG_DIR"));
    }
}
