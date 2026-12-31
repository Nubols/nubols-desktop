//! The local runtime this app shares with the terminal (`nubols`): one per
//! user, started by whichever needs it first. The app joins it through
//! `nubols --local-runtime`, a child that prints the runtime's address and
//! holds this app's lease while it runs; the runtime ends a while after its
//! last lease, once nothing runs.

use crate::runtime_endpoint::api_ready;
use std::{
    io::{BufRead, BufReader},
    process::{Child, Command, Stdio},
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

/// A first start loads skills and MCP servers, and a fresh WSL boots first.
const JOIN_LIMIT: Duration = Duration::from_secs(60);

/// The helper checks the runtime answers before naming it, but on Windows the
/// app reaches it through WSL's localhost relay, which picks up a newly
/// opened port only after a moment (about a second): keep asking meanwhile.
const ANSWER_LIMIT: Duration = Duration::from_secs(15);

fn answers_within(port: u16, token: &str, limit: Duration) -> bool {
    let deadline = Instant::now() + limit;
    loop {
        if api_ready(port, token) {
            return true;
        }
        if Instant::now() >= deadline {
            return false;
        }
        thread::sleep(Duration::from_millis(100));
    }
}

/// Before the app shared the terminal's runtime it kept its own state beside
/// its workspace. Its sessions (and provider sign-ins) move to the shared
/// state once, without replacing anything there; the old folder stays as it
/// was, marked as moved.
#[cfg_attr(windows, allow(dead_code))]
pub const MOVE_OLD_STATE: &str = r#"old="$1"; new="${NUBOLS_DIR:-$HOME/.nubols}"
if [ -n "$old" ] && [ -d "$old/chats" ] && [ ! -e "$old/.moved-to-shared-runtime" ] && [ "$old" != "$new" ]; then
  mkdir -p "$new/chats" "$new/oauth" && chmod 700 "$new"
  for file in "$old"/chats/*.json; do
    [ -e "$file" ] || continue
    name=$(basename "$file" .json)
    [ -e "$new/chats/$name.json" ] && continue
    for part in "$name.json" "$name.json.bak" "$name.session" "$name.session.bak"; do
      [ -e "$old/chats/$part" ] && cp -p "$old/chats/$part" "$new/chats/$part"
    done
  done
  for file in "$old"/oauth/*; do
    [ -f "$file" ] && [ ! -e "$new/oauth/$(basename "$file")" ] && cp -p "$file" "$new/oauth/"
  done
  [ -f "$old/sidebar-order.json" ] && [ ! -e "$new/sidebar-order.json" ] && cp -p "$old/sidebar-order.json" "$new/"
  : > "$old/.moved-to-shared-runtime"
fi
"#;

/// This app's hold on the shared runtime.
pub struct Lease {
    child: Child,
}

impl Lease {
    /// Lets go: the runtime ends later if nobody else uses it.
    pub fn release(mut self) {
        drop(self.child.stdin.take());
        let deadline = Instant::now() + Duration::from_secs(3);
        while Instant::now() < deadline {
            if let Ok(Some(_)) = self.child.try_wait() {
                return;
            }
            thread::sleep(Duration::from_millis(50));
        }
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

pub struct Joined {
    pub port: u16,
    pub token: String,
    pub lease: Lease,
}

/// Runs `command` (which ends in `nubols --local-runtime`) and joins the
/// runtime it names.
pub fn join(mut command: Command) -> Result<Joined, String> {
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    let mut child = command
        .spawn()
        .map_err(|error| format!("cannot start Nubols: {error}"))?;
    let stdout = child.stdout.take().ok_or("cannot read from Nubols")?;
    let (sender, receiver) = mpsc::channel();
    thread::spawn(move || {
        let mut line = String::new();
        let _ = BufReader::new(stdout).read_line(&mut line);
        let _ = sender.send(line);
    });
    let lease = Lease { child };
    let line = match receiver.recv_timeout(JOIN_LIMIT) {
        Ok(line) => line,
        Err(_) => {
            lease.release();
            return Err("Nubols did not start its local runtime within a minute.".into());
        }
    };
    let details: serde_json::Value = match serde_json::from_str(line.trim()) {
        Ok(details) => details,
        Err(_) => {
            lease.release();
            return Err(if line.trim().is_empty() {
                "Nubols ended before starting its local runtime.".into()
            } else {
                "This Nubols version cannot share its runtime with the app. Update Nubols.".into()
            });
        }
    };
    if let Some(error) = details["error"].as_str() {
        lease.release();
        return Err(error.to_string());
    }
    let port = details["port"].as_u64().and_then(|port| u16::try_from(port).ok());
    let token = details["token"].as_str().map(str::to_string);
    let (Some(port), Some(token)) = (port, token) else {
        lease.release();
        return Err("Nubols named no local runtime.".into());
    };
    if details["host"].as_str() != Some("127.0.0.1") || !answers_within(port, &token, ANSWER_LIMIT) {
        lease.release();
        return Err(format!("The local runtime on port {port} did not answer."));
    }
    Ok(Joined { port, token, lease })
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::fs;

    fn script(dir: &std::path::Path) -> Command {
        let mut command = Command::new("sh");
        command.arg("-c").arg(MOVE_OLD_STATE).arg("move").arg(dir.join("old"));
        command.env("NUBOLS_DIR", dir.join("new"));
        command
    }

    #[test]
    fn old_sessions_move_once_without_replacing() {
        let dir = std::env::temp_dir().join(format!("nubols-move-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("old/chats")).unwrap();
        fs::create_dir_all(dir.join("new/chats")).unwrap();
        fs::write(dir.join("old/chats/a.json"), "old a").unwrap();
        fs::write(dir.join("old/chats/a.session"), "old a session").unwrap();
        fs::write(dir.join("old/chats/b.json"), "old b").unwrap();
        fs::write(dir.join("new/chats/b.json"), "new b").unwrap();
        assert!(script(&dir).status().unwrap().success());
        assert_eq!(fs::read_to_string(dir.join("new/chats/a.json")).unwrap(), "old a");
        assert_eq!(fs::read_to_string(dir.join("new/chats/a.session")).unwrap(), "old a session");
        assert_eq!(fs::read_to_string(dir.join("new/chats/b.json")).unwrap(), "new b");
        assert!(dir.join("old/.moved-to-shared-runtime").exists());
        // Once only: a session deleted after the move does not come back.
        fs::remove_file(dir.join("new/chats/a.json")).unwrap();
        assert!(script(&dir).status().unwrap().success());
        assert!(!dir.join("new/chats/a.json").exists());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_runtime_that_answers_late_is_joined() {
        use std::io::{Read, Write};
        use std::net::TcpListener;
        // A port nobody listens on yet, as a fresh runtime looks through the WSL relay.
        let port = TcpListener::bind(("127.0.0.1", 0)).unwrap().local_addr().unwrap().port();
        let server = thread::spawn(move || {
            thread::sleep(Duration::from_millis(800));
            let listener = TcpListener::bind(("127.0.0.1", port)).unwrap();
            let (mut stream, _) = listener.accept().unwrap();
            // The whole request: closing with some of it unread resets the connection.
            let mut request = Vec::new();
            let mut chunk = [0u8; 1024];
            while !request.windows(4).any(|window| window == b"\r\n\r\n") {
                let read = stream.read(&mut chunk).unwrap();
                assert!(read > 0);
                request.extend_from_slice(&chunk[..read]);
            }
            stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}").unwrap();
        });
        let mut command = Command::new("sh");
        command
            .arg("-c")
            .arg(format!(r#"echo '{{"host":"127.0.0.1","port":{port},"token":"t"}}'; cat >/dev/null"#));
        let joined = join(command).expect("joins once the runtime answers");
        assert_eq!(joined.port, port);
        joined.lease.release();
        server.join().unwrap();
    }

    #[test]
    fn a_helper_that_names_no_runtime_is_refused() {
        let mut command = Command::new("sh");
        command.arg("-c").arg(r#"echo '{"error":"Cannot start"}'"#);
        assert_eq!(join(command).err().as_deref(), Some("Cannot start"));
        let mut command = Command::new("sh");
        command.arg("-c").arg("exit 0");
        assert!(join(command).is_err());
    }
}
