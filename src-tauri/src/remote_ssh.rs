//! An SSH session owns its remote runtime. OpenSSH keeps host and key handling.
use std::{
    io::{BufRead, BufReader, Read, Write},
    process::{Child, Command, Stdio},
    time::{Duration, Instant},
};

/// The connection the runtime lives on and, on Windows itself, the one that
/// forwards its port.
pub struct Tunnel(Child, Option<Child>);

impl Drop for Tunnel {
    fn drop(&mut self) {
        if let Some(mut input) = self.0.stdin.take() {
            let _ = input.write_all(b"q");
        }
        let deadline = Instant::now() + Duration::from_secs(3);
        while let Ok(None) = self.0.try_wait() {
            if Instant::now() >= deadline {
                let _ = self.0.kill();
                break;
            }
            std::thread::sleep(Duration::from_millis(25));
        }
        let _ = self.0.wait();
        if let Some(mut forward) = self.1.take() {
            let _ = forward.kill();
            let _ = forward.wait();
        }
    }
}

/// Windows' own OpenSSH cannot share one connection between programs.
fn separate_connections() -> bool {
    #[cfg(windows)]
    return super::wsl_environment::native();
    #[cfg(unix)]
    false
}

const OPTIONS: [&str; 12] = [
    "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes", "-o", "ForwardAgent=no",
    "-o", "ForwardX11=no", "-o", "ConnectTimeout=12", "-o", "ServerAliveInterval=15",
];

fn ssh() -> Command {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        if separate_connections() {
            let mut cmd = Command::new("ssh.exe");
            cmd.creation_flags(super::CREATE_NO_WINDOW);
            return cmd;
        }
        let mut cmd = Command::new("wsl.exe");
        cmd.args(["--distribution", &super::wsl_setup::active_distro()]);
        if let Some(user) = super::wsl_setup::active_user() {
            cmd.args(["--user", &user]);
        }
        cmd.args(["--exec", "ssh"])
            .creation_flags(super::CREATE_NO_WINDOW);
        cmd
    }
    #[cfg(unix)]
    Command::new("ssh")
}

fn destination(value: &str) -> bool {
    let Some((user, host)) = value.split_once('@') else {
        return false;
    };
    value.len() <= 255
        && [user, host].iter().all(|s| {
            !s.is_empty()
                && !s.starts_with('-')
                && s.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
        })
}

fn runtime_socket(path: &str) -> bool {
    path.strip_prefix("/tmp/nubols-")
        .and_then(|s| s.strip_suffix("/runtime.sock"))
        .is_some_and(|id| id.len() == 6 && id.bytes().all(|c| c.is_ascii_alphanumeric()))
}

pub fn start(address: &str, workspace: &str) -> Result<(Tunnel, String, String, String), String> {
    if !destination(address) || workspace.chars().any(char::is_control) || workspace.len() > 4096 {
        return Err("Enter user@server and a valid remote folder.".into());
    }
    let control = format!("/tmp/nubols-{}", super::random_token());
    let separate = separate_connections();
    let mut session = ssh();
    session.arg("-T").args(OPTIONS);
    if !separate {
        session.args(["-M", "-S", &control, "-o", "ControlPersist=no"]);
    }
    let child=session.args(["--",address,
        r#"PATH="$PATH:$HOME/.local/bin:$HOME/.nubols/bin"; export PATH; if command -v nubols >/dev/null; then exec nubols --ssh-runtime; else echo NUBOLS_MISSING; exit 127; fi"#])
        .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().map_err(|_|"Cannot start OpenSSH.")?;
    let mut tunnel = Tunnel(child, None);
    let request = serde_json::json!({"api_version":"1","workspace":workspace});
    writeln!(tunnel.0.stdin.as_mut().unwrap(), "{request}")
        .map_err(|_| "SSH connection closed.")?;
    let output = tunnel.0.stdout.take().unwrap();
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        let mut line = String::new();
        if BufReader::new(output.take(16384))
            .read_line(&mut line)
            .is_ok()
        {
            let _ = tx.send(line);
        }
    });
    let line = rx
        .recv_timeout(Duration::from_secs(35))
        .map_err(|_| "SSH runtime did not respond.")?;
    if line.trim() == "NUBOLS_MISSING" {
        // Add Docker image instructions when available.
        return Err("Install Nubols on the server with curl -fsSL https://nubols.com/install.sh | bash — https://github.com/Nubols/nubols-agent".into());
    }
    let info:serde_json::Value=serde_json::from_str(&line).map_err(|_|"Check SSH access, trusted host and key-based login in your terminal, and update Nubols on the server.")?;
    let socket = info["socket"].as_str().unwrap_or_default();
    if info["api_version"] != "1" || !runtime_socket(socket) {
        return Err("Incompatible SSH runtime. Update Nubols on the server.".into());
    }
    let token = info["token"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or("Missing SSH runtime token.")?;
    let port = super::runtime_endpoint::choose_port(0)?;
    let forward = format!("127.0.0.1:{port}:{socket}");
    if separate {
        let forwarding = ssh()
            .args(["-N", "-T"])
            .args(OPTIONS)
            .args(["-o", "ExitOnForwardFailure=yes", "-L", &forward, "--", address])
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|_| "Cannot start SSH forwarding.")?;
        tunnel.1 = Some(forwarding);
        let deadline = Instant::now() + Duration::from_secs(20);
        while !super::runtime_endpoint::api_ready(port, token) {
            let ended = tunnel.1.as_mut().is_some_and(|child| !matches!(child.try_wait(), Ok(None)));
            if ended || Instant::now() >= deadline {
                return Err("The SSH server must support Unix socket forwarding.".into());
            }
            std::thread::sleep(Duration::from_millis(100));
        }
        return Ok((
            tunnel,
            super::runtime_endpoint::origin(port),
            token.into(),
            info["workspace"].as_str().unwrap_or_default().into(),
        ));
    }
    let result = ssh()
        .args([
            "-S", &control, "-O", "forward", "-L", &forward, "--", address,
        ])
        .stdin(Stdio::null())
        .output()
        .map_err(|_| "Cannot start SSH forwarding.")?;
    if !result.status.success() {
        return Err("The SSH server must support Unix socket forwarding.".into());
    }
    Ok((
        tunnel,
        super::runtime_endpoint::origin(port),
        token.into(),
        info["workspace"].as_str().unwrap_or_default().into(),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn restrict_ssh_arguments() {
        assert!(destination("user@my-server"));
        for bad in [
            "-option@server",
            "user@-host",
            "user@host:5",
            "user@@host",
            "user@host foo",
        ] {
            assert!(!destination(bad));
        }
        assert!(runtime_socket("/tmp/nubols-Abc012/runtime.sock"));
        assert!(!runtime_socket("/tmp/nubols-../../runtime.sock"));
    }

    #[test]
    #[ignore = "requires an isolated SSH test runtime"]
    fn ssh_runtime_round_trip() {
        let address = std::env::var("NUBOLS_TEST_SSH").unwrap();
        let directory = std::env::var("NUBOLS_TEST_PROJECT").unwrap();
        let (_tunnel, base, token, workspace) = start(&address, &directory).unwrap();
        assert_eq!(workspace, directory);
        let port = base.rsplit(':').next().unwrap().parse().unwrap();
        assert!(super::super::runtime_endpoint::api_ready(port, &token));
    }
}
