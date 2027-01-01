use portable_pty::{native_pty_system, ChildKiller, CommandBuilder, MasterPty, PtySize};
use serde::Serialize;
use std::{collections::HashMap, io::{Read, Write}, sync::{mpsc, Mutex, Arc, atomic::{AtomicU8, Ordering}}};
use tauri::{ipc::Channel, Manager};

struct Session {
    master: Box<dyn MasterPty + Send>,
    writer: Box<dyn Write + Send>,
    killer: Box<dyn ChildKiller + Send + Sync>,
    acknowledged: mpsc::Sender<()>,
    dimensions: PtySize,
    setup: Option<super::claude_setup::Control>,
    done: Arc<AtomicU8>,
}
#[derive(Default)]
pub struct Terminals(Mutex<HashMap<String, Session>>);
impl Terminals {
    pub fn stop(&self) {
        let sessions = self.0.lock().map(|mut sessions| sessions.drain().map(|(_, s)| s).collect::<Vec<_>>()).unwrap_or_default();
        for mut session in sessions {
            session.done.store(2, Ordering::Release);
            if let Some(control) = &session.setup { control.stop(); }
            let _ = session.killer.kill();
            drop(session.acknowledged);
            drop(session.writer);
            drop(session.master);
        }
    }
}
#[derive(Clone, Serialize)]
pub struct Output { data: Vec<u8>, exited: bool, exit_code: Option<u32>, reason: Option<String> }

fn size(cols: u16, rows: u16) -> Result<PtySize, String> {
    if !(1..=500).contains(&cols) || !(1..=500).contains(&rows) {
        return Err("Terminal size must be between 1 and 500 rows/columns".into());
    }
    Ok(PtySize { rows, cols, pixel_width: 0, pixel_height: 0 })
}

/// PowerShell, the newer one when it is installed.
#[cfg(windows)]
fn windows_shell(workspace: &str) -> CommandBuilder {
    let path = std::env::var_os("PATH").unwrap_or_default();
    let newer = std::env::split_paths(&path).any(|folder| folder.join("pwsh.exe").is_file());
    let mut command = CommandBuilder::new(if newer { "pwsh.exe" } else { "powershell.exe" });
    command.arg("-NoLogo");
    command.cwd(workspace);
    // Where the Claude Code installer puts it, without adding it to PATH itself.
    if let Some(home) = std::env::var_os("USERPROFILE") {
        let own = std::path::Path::new(&home).join(".local").join("bin");
        if let Ok(joined) = std::env::join_paths(std::iter::once(own).chain(std::env::split_paths(&path))) {
            command.env("PATH", joined);
        }
    }
    command
}

fn start(app: tauri::AppHandle, workspace: String, cols: u16, rows: u16, output: Channel<Output>, action: Option<(super::claude_setup::Provider, super::claude_setup::Action)>) -> Result<String, String> {
    #[cfg(windows)]
    let workspace = super::runtime_path(std::path::Path::new(&workspace))?;
    let state = app.state::<Terminals>();
    let mut sessions = state.0.lock().map_err(|e| e.to_string())?;
    if sessions.len() >= 8 { return Err("At most eight desktop terminals can be open".into()); }
    if action.is_some() && sessions.values().any(|session| session.setup.is_some()) {
        return Err("Another setup is already running. Finish or cancel it first.".into());
    }
    let id = super::random_token();
    let pair = native_pty_system().openpty(size(cols, rows)?).map_err(|e| e.to_string())?;
    #[cfg(windows)]
    let mut command = if super::wsl_environment::native() {
        windows_shell(&workspace)
    } else {
        let workspace = super::wsl_path(std::path::Path::new(&workspace))?;
        let mut command = CommandBuilder::new("wsl.exe");
        let claude = super::claude_setup::wrapper(&app)?;
        command.args(["--distribution", &super::wsl_setup::active_distro()]);
        if let Some(user) = super::wsl_setup::active_user() { command.args(["--user", &user]); }
        command.args(["--cd", &workspace, "--exec", "env", "TERM=xterm-256color", "bash", "-c",
            "if test -n \"$1\"; then export NUBOLS_CLAUDE_CODE=\"$1\"; export PATH=\"$(dirname -- \"$1\"):$PATH\"; else unset NUBOLS_CLAUDE_CODE; export PATH=\"$HOME/.local/bin:$PATH\"; fi; exec bash -i", "nubols-terminal", &claude]);
        command
    };
    #[cfg(not(windows))]
    let mut command = {
        let mut command = CommandBuilder::new(std::env::var("SHELL").unwrap_or_else(|_| "/bin/bash".into()));
        command.arg("-i");
        command.cwd(&workspace);
        command
    };
    let mut setup = None;
    if let Some((provider, action)) = action {
        let (setup_command, control) = super::claude_setup::command(&app, provider, action, &id)?;
        command = setup_command;
        setup = Some(control);
    }
    command.env("TERM", "xterm-256color");
    let mut child = pair.slave.spawn_command(command).map_err(|e| e.to_string())?;
    #[cfg(windows)]
    if let Some(control) = &mut setup { control.process = child.process_id(); }
    let killer = child.clone_killer();
    // Prepare handles before publishing the session; failed setup must not
    // leave a live shell behind.
    let handles = pair.master.try_clone_reader().and_then(|reader| pair.master.take_writer().map(|writer| (reader, writer)));
    let (mut reader, writer) = match handles {
        Ok(handles) => handles,
        Err(error) => { let _ = child.kill(); let _ = child.wait(); return Err(error.to_string()); }
    };
    let done = Arc::new(AtomicU8::new(0));
    let (acknowledged, acknowledgement) = mpsc::channel();
    sessions.insert(id.clone(), Session { master: pair.master, writer, killer, acknowledged, dimensions: size(cols, rows)?, setup, done: done.clone() });
    drop(pair.slave);
    drop(sessions);
    let reader_id = id.clone();
    let reader_app = app.clone();
    let reader_done = done.clone();
    let (setup_exit, setup_status) = mpsc::channel();
    let mut child = Some(child);
    if action.is_some() {
        let mut child = child.take().expect("setup child");
        let wait_app = app.clone();
        let wait_id = id.clone();
        let wait_done = done.clone();
        std::thread::spawn(move || {
            // ConPTY can keep its output pipe open until the master is closed.
            // Reap the process independently of output EOF, then release the
            // PTY while the reader continues draining its final output.
            let exit_code = child.wait().ok().map(|status| status.exit_code());
            let _ = wait_done.compare_exchange(0, 1, Ordering::AcqRel, Ordering::Acquire);
            let _ = setup_exit.send(exit_code);
            let session = wait_app.state::<Terminals>().0.lock().ok().and_then(|mut sessions| sessions.remove(&wait_id));
            if let Some(session) = session {
                if let Some(control) = &session.setup { control.forget_pid(); }
                // Drop the ACK sender first: closing ConPTY may wait for the
                // reader, which must not still be waiting for a WebView ACK.
                drop(session.acknowledged);
                drop(session.writer);
                drop(session.master);
            }
        });
    }
    std::thread::spawn(move || {
        let mut bytes = [0u8; 8192];
        loop {
            match reader.read(&mut bytes) {
                Ok(0) | Err(_) => break,
                Ok(count) => {
                    if output.send(Output { data: bytes[..count].to_vec(), exited: false, exit_code: None, reason: None }).is_err() { break; }
                    // One chunk in flight: backpressure prevents noisy commands
                    // from filling WebView memory. Closing drops the sender.
                    if acknowledgement.recv().is_err() && action.is_none() { break; }
                }
            }
        }
        let state = reader_app.state::<Terminals>();
        // A setup process can close its output before exiting; retain its
        // cancellation handle until wait completes so the deadline still works.
        let regular = state.0.lock().ok().and_then(|mut sessions| {
            if sessions.get(&reader_id).is_some_and(|session| session.setup.is_none()) { sessions.remove(&reader_id) } else { None }
        });
        if let Some(mut session) = regular { let _ = session.killer.kill(); }
        let exit_code = if let Some(mut child) = child { child.wait().ok().map(|status| status.exit_code()) }
            else { setup_status.recv().ok().flatten() };
        let session = state.0.lock().ok().and_then(|mut sessions| sessions.remove(&reader_id));
        if let Some(session) = session { if let Some(control) = &session.setup { control.forget_pid(); } }
        let reason = match reader_done.swap(1, Ordering::AcqRel) {
            2 => Some("cancelled".into()), 3 => Some("timed_out".into()),
            _ if action.is_some() && exit_code == Some(124) => Some("timed_out".into()), _ => None
        };
        let _ = output.send(Output { data: vec![], exited: true, exit_code, reason });
    });
    if let Some((_, action)) = action {
        let seconds = match action { super::claude_setup::Action::Install => 600, super::claude_setup::Action::Login => 300 };
        let timer_id = id.clone();
        std::thread::spawn(move || {
            for _ in 0..seconds * 2 {
                if done.load(Ordering::Acquire) != 0 { return; }
                std::thread::sleep(std::time::Duration::from_millis(500));
            }
            let _ = close_session(&app.state::<Terminals>(), timer_id, 3);
        });
    }
    Ok(id)
}

/// The folder this computer's shells open in, as the runtime names it.
#[tauri::command]
pub async fn terminal_workspace(state: tauri::State<'_, super::RuntimeState>) -> Result<String, String> {
    let workspace = state.config.lock().map_err(|e| e.to_string())?.clone()?.workspace;
    #[cfg(windows)]
    return tauri::async_runtime::spawn_blocking(move || super::runtime_path(std::path::Path::new(&workspace))).await.map_err(|e| e.to_string())?;
    #[cfg(not(windows))]
    Ok(workspace)
}

#[tauri::command]
pub async fn terminal_start(app: tauri::AppHandle, state: tauri::State<'_, super::RuntimeState>, cols: u16, rows: u16, output: Channel<Output>) -> Result<String, String> {
    let workspace = state.config.lock().map_err(|e| e.to_string())?.clone()?.workspace;
    tauri::async_runtime::spawn_blocking(move || start(app, workspace, cols, rows, output, None)).await.map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn provider_setup_start(app: tauri::AppHandle, state: tauri::State<'_, super::RuntimeState>,
                                  provider: super::claude_setup::Provider, action: super::claude_setup::Action, cols: u16, rows: u16, output: Channel<Output>) -> Result<String, String> {
    let workspace = state.config.lock().map_err(|e| e.to_string())?.clone()?.workspace;
    tauri::async_runtime::spawn_blocking(move || start(app, workspace, cols, rows, output, Some((provider, action)))).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn terminal_ack(state: tauri::State<'_, Terminals>, id: String) -> Result<(), String> {
    let sessions = state.0.lock().map_err(|e| e.to_string())?;
    if let Some(session) = sessions.get(&id) { let _ = session.acknowledged.send(()); }
    Ok(())
}
#[tauri::command]
pub fn terminal_write(state: tauri::State<'_, Terminals>, id: String, data: String) -> Result<(), String> {
    if data.len() > 65536 { return Err("Terminal input is too large".into()); }
    let mut sessions = state.0.lock().map_err(|e| e.to_string())?;
    let session = sessions.get_mut(&id).ok_or("Terminal has closed")?;
    session.writer.write_all(data.as_bytes()).and_then(|_| session.writer.flush()).map_err(|e| e.to_string())
}
#[tauri::command]
pub fn terminal_resize(state: tauri::State<'_, Terminals>, id: String, cols: u16, rows: u16) -> Result<(), String> {
    let dimensions = size(cols, rows)?;
    let mut sessions = state.0.lock().map_err(|e| e.to_string())?;
    let session = sessions.get_mut(&id).ok_or("Terminal has closed")?;
    // ConPTY can redraw even for an unchanged size. Collapse/reopen must
    // never cause a redundant resize of the native screen buffer.
    if session.dimensions.cols == cols && session.dimensions.rows == rows { return Ok(()); }
    session.master.resize(dimensions).map_err(|e| e.to_string())?;
    session.dimensions = dimensions;
    Ok(())
}
#[tauri::command]
pub fn terminal_close(state: tauri::State<'_, Terminals>, id: String) -> Result<(), String> {
    close_session(&state, id, 2)
}
fn close_session(state: &Terminals, id: String, reason: u8) -> Result<(), String> {
    let session = state.0.lock().map_err(|e| e.to_string())?.remove(&id);
    if let Some(mut session) = session {
        session.done.store(reason, Ordering::Release);
        if let Some(control) = &session.setup { control.stop(); control.forget_pid(); }
        session.killer.kill().map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validates_pty_dimensions() {
        assert!(size(80, 24).is_ok());
        assert!(size(0, 24).is_err());
        assert!(size(80, 501).is_err());
    }
    #[cfg(target_os = "linux")]
    #[test]
    fn pty_runs_a_shell_and_preserves_output() {
        let pair = native_pty_system().openpty(size(80, 24).unwrap()).unwrap();
        let mut command = CommandBuilder::new("/bin/sh");
        command.args(["-c", "test -t 0 && printf '\\033[32mpty-ok\\033[0m'"]);
        let mut child = pair.slave.spawn_command(command).unwrap();
        let mut reader = pair.master.try_clone_reader().unwrap();
        let writer = pair.master.take_writer().unwrap();
        drop(pair.slave);
        let mut output = String::new();
        if let Err(error) = reader.read_to_string(&mut output) {
            // Linux PTYs signal EIO after their last slave handle closes.
            assert_eq!(error.raw_os_error(), Some(5));
        }
        assert!(child.wait().unwrap().success());
        assert!(output.contains("\u{1b}[32mpty-ok\u{1b}[0m"));
        drop(writer);
    }
}
