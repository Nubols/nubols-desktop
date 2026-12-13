use rand::{rngs::OsRng, RngCore};
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{Manager, RunEvent};
mod runtime_endpoint;
mod remote;
mod remote_ssh;
mod terminal;
mod claude_setup;
mod clipboard;
mod wsl_setup;
mod wsl_environment;
mod wsl_paths;
mod wsl_runtime;
mod updater;

#[cfg(windows)]
use std::os::windows::process::CommandExt;
#[cfg(windows)]
use std::{
    process::{Child, Command, Stdio},
    thread,
    time::{Duration, Instant},
};

#[cfg(windows)]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Clone, Serialize)]
struct RuntimeConfig {
    origin: String,
    token: String,
    workspace: String,
}

struct RuntimeState {
    config: Mutex<Result<RuntimeConfig, String>>,
    owned: Mutex<Option<OwnedRuntime>>,
}

#[cfg(unix)]
mod native_runtime;

enum OwnedRuntime {
    #[cfg(windows)]
    Wsl {
        child: Child,
        distro: String,
        user: Option<String>,
        pid_file: String,
    },
    #[cfg(unix)]
    Native(native_runtime::NativeRuntime),
}

impl OwnedRuntime {
    fn stop(self) {
        match self {
            #[cfg(unix)]
            Self::Native(mut runtime) => runtime.stop(),
            #[cfg(windows)]
            Self::Wsl {
                mut child,
                distro,
                user,
                pid_file,
            } => {
                let mut stop = Command::new("wsl.exe");
                stop.args(["--distribution", &distro]);
                if let Some(user) = &user { stop.args(["--user", user]); }
                stop.args([
                    "--exec", "sh", "-c",
                    r#"if test -r "$1"; then pid=$(cat "$1"); kill "$pid" 2>/dev/null || true; rm -f "$1"; fi"#,
                    "nubols-desktop-stop", &pid_file,
                ]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
                stop.creation_flags(CREATE_NO_WINDOW);
                let _ = stop.status();
                let _ = child.kill();
                let _ = child.wait();
            }
        }
    }
}

impl RuntimeState {
    fn stop(&self) {
        let Ok(mut owned) = self.owned.lock() else {
            return;
        };
        let Some(owned) = owned.take() else { return };
        owned.stop();
    }
}

#[tauri::command]
async fn runtime_config(app: tauri::AppHandle) -> Result<RuntimeConfig, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<RuntimeState>();
        let mut owned = state.owned.lock().map_err(|e| e.to_string())?;
        let mut config = state.config.lock().map_err(|e| e.to_string())?;
        if config.is_err() {
            let (next_config, next_owned) = start_runtime(&app);
            *config = next_config;
            *owned = next_owned;
        }
        config.clone()
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
fn toggle_devtools(window: tauri::WebviewWindow) {
    if window.is_devtools_open() {
        window.close_devtools();
    } else {
        window.open_devtools();
    }
}

#[tauri::command]
fn pick_project_directory(state: tauri::State<'_, RuntimeState>) -> Result<Option<String>, String> {
    let config = state.config.lock().map_err(|e| e.to_string())?.clone()?;
    let selected = rfd::FileDialog::new()
        .set_title("Select a Nubols project folder")
        .set_directory(&config.workspace)
        .pick_folder();
    #[cfg(windows)]
    {
        selected.map(|path| wsl_path(&path)).transpose()
    }
    #[cfg(not(windows))]
    {
        Ok(selected.map(|path| path.to_string_lossy().into_owned()))
    }
}

fn random_token() -> String {
    let mut bytes = [0_u8; 32];
    OsRng.fill_bytes(&mut bytes);
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

#[derive(Serialize)]
struct LocalAttachment {
    path: String,
    name: String,
    bytes: Vec<u8>,
}

#[tauri::command]
async fn pick_attachment_files() -> Result<Vec<LocalAttachment>, String> {
    tauri::async_runtime::spawn_blocking(|| {
        let picked = rfd::FileDialog::new()
            .set_title("Select files for Nubols")
            .pick_files()
            .unwrap_or_default();
        if picked.len() > 10 {
            return Err("Maximum 10 files.".into());
        }
        let mut total = 0;
        let mut result = Vec::new();
        for file in picked {
            let size = fs::metadata(&file)
                .map_err(|error| error.to_string())?
                .len();
            total += size;
            if size == 0 || size > 10 * 1024 * 1024 || total > 25 * 1024 * 1024 {
                return Err(
                    "Maximum 10 MiB per file and 25 MiB total; files must not be empty.".into(),
                );
            }
            #[cfg(windows)]
            let path = wsl_path(&file)?;
            #[cfg(not(windows))]
            let path = file.to_string_lossy().into_owned();
            if path.contains(['\r', '\n']) {
                return Err("File paths must not contain newlines.".into());
            }
            let bytes = fs::read(&file).map_err(|error| error.to_string())?;
            if bytes.len() as u64 != size {
                return Err("File changed while being selected; please try again.".into());
            }
            result.push(LocalAttachment {
                path,
                name: file
                    .file_name()
                    .unwrap_or_default()
                    .to_string_lossy()
                    .into_owned(),
                bytes,
            });
        }
        Ok(result)
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(windows)]
fn wsl_path(path: &Path) -> Result<String, String> {
    let resolved = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    wsl_paths::translate(&resolved.to_string_lossy(), &wsl_setup::active_distro())
}

fn runtime_binary(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    if let Ok(configured) = std::env::var("NUBOLS_DESKTOP_RUNTIME") {
        let path = PathBuf::from(configured);
        if path.is_file() {
            return Ok(path);
        }
    }

    // Portable builds carry their own runtime next to the executable. Tauri's
    // Linux resource fallback may resolve to a separate /usr/lib installation.
    let adjacent = std::env::current_exe()
        .map_err(|error| format!("cannot locate Nubols Desktop: {error}"))?
        .parent()
        .unwrap_or_else(|| Path::new("."))
        .join("runtime")
        .join("nubols");
    if adjacent.is_file() {
        return Ok(adjacent);
    }

    let resource = app
        .path()
        .resource_dir()
        .map_err(|error| format!("cannot locate application resources: {error}"))?
        .join("runtime")
        .join("nubols");
    if resource.is_file() {
        return Ok(resource);
    }

    Err("the bundled Nubols runtime was not found".into())
}

fn workspace(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    if let Ok(configured) = std::env::var("NUBOLS_DESKTOP_WORKSPACE") {
        let path = PathBuf::from(configured);
        if !path.is_absolute() {
            return Err("NUBOLS_DESKTOP_WORKSPACE must be an absolute path".into());
        }
        fs::create_dir_all(&path)
            .map_err(|error| format!("cannot create workspace {}: {error}", path.display()))?;
        return Ok(path);
    }

    // Keep user data independent of the release and process working directory.
    let path = app
        .path()
        .home_dir()
        .map_err(|error| format!("cannot locate the home directory: {error}"))?
        .join("NubolsWorkspace");
    fs::create_dir_all(&path)
        .map_err(|error| format!("cannot create workspace {}: {error}", path.display()))?;
    Ok(path)
}

#[cfg(windows)]
fn start_runtime(app: &tauri::AppHandle) -> (Result<RuntimeConfig, String>, Option<OwnedRuntime>) {
    let workspace = match workspace(app) {
        Ok(path) => path,
        Err(error) => return (Err(error), None),
    };
    let workspace_wsl = match wsl_path(&workspace) {
        Ok(path) => path,
        Err(error) => return (Err(error), None),
    };
    let nebula_dir_wsl = format!("{}/.nubols", workspace_wsl.trim_end_matches('/'));
    let token = random_token();
    // Imports or updates Nubols' own WSL distro on first launch and after app updates.
    let distro = match wsl_setup::prepare(app) {
        Ok(distro) => distro,
        Err(error) => return (Err(error), None),
    };
    let binary_wsl = match wsl_runtime::stage(app, &distro, wsl_setup::active_user().as_deref()) {
        Ok(path) => path,
        Err(error) => return (Err(error), None),
    };
    let claude = match claude_setup::wrapper(app) {
        Ok(path) => path,
        Err(error) => return (Err(error), None),
    };
    let port = match runtime_endpoint::choose_port(7777) {
        Ok(port) => port,
        Err(error) => return (Err(error), None),
    };
    let port_text = port.to_string();
    let pid_file = format!("/tmp/nubols-desktop-{}.pid", &token[..16]);
    let user = wsl_setup::active_user();
    let mut command = Command::new("wsl.exe");
    command.args(["--distribution", &distro]);
    if let Some(user) = &user { command.args(["--user", user]); }
    command
        .args([
            "--cd",
            &workspace_wsl,
            "--exec",
            "sh",
            "-c",
            r#"printf '%s\n' "$$" > "$1"; exec env NUBOLS_HTTP_PORT="$6" NUBOLS_HTTP_BIND=127.0.0.1 NUBOLS_HTTP_TOKEN="$3" NUBOLS_HTTP_ALLOWED_ORIGINS=http://tauri.localhost,https://tauri.localhost NUBOLS_CLAUDE_CODE="$7" "$2" --serve --workspace "$4" --nubols-dir "$5""#,
            "nubols-desktop-start",
            &pid_file,
            &binary_wsl,
            &token,
            &workspace_wsl,
            &nebula_dir_wsl,
            &port_text,
            &claude,
        ])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    #[cfg(windows)]
    command.creation_flags(CREATE_NO_WINDOW);

    let mut child = match command.spawn() {
        Ok(child) => child,
        Err(error) => {
            return (Err(format!("cannot start WSL: {error}")), None);
        }
    };

    // A freshly imported WSL distro can take a while to start the first time.
    let deadline = Instant::now() + Duration::from_secs(30);
    while Instant::now() < deadline {
        if runtime_endpoint::api_ready(port, &token) {
            return (
                Ok(RuntimeConfig {
                    origin: runtime_endpoint::origin(port),
                    token,
                    workspace: workspace.to_string_lossy().into_owned(),
                }),
                Some(OwnedRuntime::Wsl {
                    child,
                    distro,
                    user,
                    pid_file,
                }),
            );
        }
        if let Ok(Some(status)) = child.try_wait() {
            return (
                Err(format!("Nubols exited before its API was ready ({status})")),
                None,
            );
        }
        thread::sleep(Duration::from_millis(125));
    }

    OwnedRuntime::Wsl {
        child,
        distro,
        user,
        pid_file,
    }
    .stop();
    (
        Err(format!("Nubols did not authenticate on local port {port} within 30 seconds. The port may have been claimed during startup; try again.")),
        None,
    )
}

// Linux and macOS run the bundled agent directly; Windows runs it inside WSL.
#[cfg(unix)]
fn start_runtime(app: &tauri::AppHandle) -> (Result<RuntimeConfig, String>, Option<OwnedRuntime>) {
    let result = (|| {
        let binary = runtime_binary(app)?;
        let workspace = workspace(app)?;
        let token = random_token();
        let runtime = native_runtime::NativeRuntime::start(&binary, &workspace, &token)?;
        let port = runtime.port;
        Ok((
            RuntimeConfig {
                origin: runtime_endpoint::origin(port),
                token,
                workspace: workspace.to_string_lossy().into_owned(),
            },
            OwnedRuntime::Native(runtime),
        ))
    })();
    match result {
        Ok((config, runtime)) => (Ok(config), Some(runtime)),
        Err(error) => (Err(error), None),
    }
}

#[cfg(not(any(windows, unix)))]
fn start_runtime(_: &tauri::AppHandle) -> (Result<RuntimeConfig, String>, Option<OwnedRuntime>) {
    (
        Err("Nubols Desktop supports Windows (through WSL), Linux and macOS".into()),
        None,
    )
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            if let Some(window) = app.get_webview_window("main") {
                let _ = window.show();
                let _ = window.unminimize();
                let _ = window.set_focus();
            }
        }))
        .manage(terminal::Terminals::default())
        .manage(remote::Connections::default())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .setup(|app| {
            app.manage(RuntimeState {
                config: Mutex::new(Err("Runtime has not started yet".into())),
                owned: Mutex::new(None),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            runtime_config,
            remote::connect_remote,
            remote::start_cloud_login,
            remote::poll_cloud_login,
            remote::cancel_cloud_login,
            remote::disconnect_remote,
            remote::remote_request,
            remote::cancel_remote,
            toggle_devtools,
            pick_project_directory,
            pick_attachment_files,
            clipboard::read_clipboard_image,
            wsl_setup::install_wsl,
            wsl_environment::wsl_environment_status,
            wsl_environment::wsl_environment_save,
            updater::desktop_update_check,
            updater::desktop_update_install,
            terminal::terminal_start,
            terminal::provider_setup_start,
            terminal::terminal_ack,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_close
        ])
        .build(tauri::generate_context!())
        .expect("error while building Nubols Desktop");

    app.run(|handle, event| {
        if matches!(event, RunEvent::Exit | RunEvent::ExitRequested { .. }) {
            handle.state::<terminal::Terminals>().stop();
            handle.state::<remote::Connections>().close();
            handle.state::<RuntimeState>().stop();
        }
    });
}
