use rand::{rngs::OsRng, RngCore};
use serde::Serialize;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{Manager, RunEvent};
mod runtime_endpoint;
mod shared_runtime;
mod remote;
mod remote_ssh;
mod terminal;
mod claude_setup;
mod clipboard;
mod files;
mod wsl_setup;
mod wsl_environment;
mod wsl_paths;
mod wsl_runtime;
mod windows_runtime;
mod updater;
mod window_theme;

#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::process::Command;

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

type OwnedRuntime = shared_runtime::Lease;

impl RuntimeState {
    fn stop(&self) {
        let Ok(mut owned) = self.owned.lock() else {
            return;
        };
        let Some(owned) = owned.take() else { return };
        owned.release();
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

/// The local runtime's address and token, joining it first if needed.
pub(crate) async fn local_runtime(app: &tauri::AppHandle) -> Result<(String, String), String> {
    let config = runtime_config(app.clone()).await?;
    Ok((config.origin, config.token))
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
        selected.map(|path| runtime_path(&path)).transpose()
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
            let path = runtime_path(&file)?;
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

/// A Windows path as the running Nubols names it: the same path when it runs
/// on Windows itself, a Linux one in WSL.
#[cfg(windows)]
fn runtime_path(path: &Path) -> Result<String, String> {
    if !wsl_environment::native() {
        return wsl_path(path);
    }
    let resolved = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    Ok(wsl_paths::native(&resolved.to_string_lossy()))
}

#[cfg(windows)]
fn wsl_path(path: &Path) -> Result<String, String> {
    let resolved = path.canonicalize().unwrap_or_else(|_| path.to_path_buf());
    wsl_paths::translate(&resolved.to_string_lossy(), &wsl_setup::active_distro())
}

fn runtime_binary(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    bundled_runtime(app, "NUBOLS_DESKTOP_RUNTIME", "nubols")
}

/// The bundled runtime `name`, or the one the variable `configured` names.
fn bundled_runtime(app: &tauri::AppHandle, variable: &str, name: &str) -> Result<PathBuf, String> {
    if let Ok(configured) = std::env::var(variable) {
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
        .join(name);
    if adjacent.is_file() {
        return Ok(adjacent);
    }

    let resource = app
        .path()
        .resource_dir()
        .map_err(|error| format!("cannot locate application resources: {error}"))?
        .join("runtime")
        .join(name);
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

/// Joins the runtime the terminal shares (see shared_runtime), started here if
/// nothing runs it yet.
fn start_runtime(app: &tauri::AppHandle) -> (Result<RuntimeConfig, String>, Option<OwnedRuntime>) {
    let result = (|| {
        let workspace = workspace(app)?;
        let joined = shared_runtime::join(join_command(app, &workspace)?)?;
        Ok((
            RuntimeConfig {
                origin: runtime_endpoint::origin(joined.port),
                token: joined.token,
                workspace: workspace.to_string_lossy().into_owned(),
            },
            joined.lease,
        ))
    })();
    match result {
        Ok((config, lease)) => (Ok(config), Some(lease)),
        Err(error) => (Err(error), None),
    }
}

/// Development builds also answer the Vite page.
const EXTRA_ORIGINS: &str = "http://127.0.0.1:5173";

// Windows runs the agent itself, or inside WSL as the user who runs the
// terminal there.
#[cfg(windows)]
fn join_command(app: &tauri::AppHandle, workspace: &Path) -> Result<Command, String> {
    if wsl_environment::windows::selection(app)? == wsl_environment::Environment::Windows {
        let binary = windows_runtime::stage(app)?;
        wsl_environment::activate(wsl_environment::Environment::Windows);
        let mut command = Command::new(binary);
        command
            .arg("--local-runtime")
            .env("NUBOLS_HTTP_ALLOWED_ORIGINS", EXTRA_ORIGINS)
            // Sessions in WSL folders run in WSL, with the Linux runtime.
            .envs(wsl_environment::windows::bridge(app))
            .current_dir(app.path().home_dir().map_err(|error| error.to_string())?)
            .creation_flags(CREATE_NO_WINDOW);
        return Ok(command);
    }
    let workspace_wsl = wsl_path(workspace)?;
    let old_state = format!("{}/.nubols", workspace_wsl.trim_end_matches('/'));
    // Imports or updates Nubols' own WSL distro on first launch and after app updates.
    let distro = wsl_setup::prepare(app)?;
    let binary_wsl = wsl_runtime::stage(app, &distro, wsl_setup::active_user().as_deref())?;
    let claude = claude_setup::wrapper(app)?;
    let mut command = Command::new("wsl.exe");
    command.args(["--distribution", &distro]);
    if let Some(user) = wsl_setup::active_user() {
        command.args(["--user", &user]);
    }
    let script = format!(
        r#"{}cd "$HOME" 2>/dev/null; exec env NUBOLS_CLAUDE_CODE="$3" NUBOLS_HTTP_ALLOWED_ORIGINS="$4" "$2" --local-runtime"#,
        shared_runtime::MOVE_OLD_STATE
    );
    command.args([
        "--cd", "~", "--exec", "sh", "-c", &script, "nubols-desktop-join", &old_state, &binary_wsl, &claude, EXTRA_ORIGINS,
    ]);
    command.creation_flags(CREATE_NO_WINDOW);
    Ok(command)
}

// Linux and macOS run the bundled agent directly.
#[cfg(unix)]
fn join_command(app: &tauri::AppHandle, workspace: &Path) -> Result<Command, String> {
    let binary = runtime_binary(app)?;
    let old_state = workspace.join(".nubols");
    let script = format!(
        r#"{}cd "$HOME" 2>/dev/null; exec env NUBOLS_HTTP_ALLOWED_ORIGINS="$3" "$2" --local-runtime"#,
        shared_runtime::MOVE_OLD_STATE
    );
    let mut command = Command::new("sh");
    command
        .arg("-c")
        .arg(script)
        .arg("nubols-desktop-join")
        .arg(old_state)
        .arg(binary)
        .arg(EXTRA_ORIGINS);
    Ok(command)
}

#[cfg(not(any(windows, unix)))]
fn join_command(_: &tauri::AppHandle, _: &Path) -> Result<Command, String> {
    Err("Nubols Desktop supports Windows (through WSL), Linux and macOS".into())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let mut context = tauri::generate_context!();
    // `window_theme::open_windows` opens them, in the theme's colour.
    for window in &mut context.config_mut().app.windows {
        window.create = false;
    }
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
        // A reloaded window knows nothing of its earlier requests: end them.
        .on_page_load(|webview, payload| {
            let started = payload.event() == tauri::webview::PageLoadEvent::Started;
            if started && webview.label() == "main" {
                webview.state::<remote::Connections>().close();
            }
        })
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .setup(|app| {
            app.manage(RuntimeState {
                config: Mutex::new(Err("Runtime has not started yet".into())),
                owned: Mutex::new(None),
            });
            window_theme::open_windows(app.handle())?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            runtime_config,
            remote::connect_remote,
            remote::start_cloud_login,
            remote::poll_cloud_login,
            remote::cancel_cloud_login,
            remote::resume_cloud,
            remote::share_computer,
            remote::cloud_account,
            remote::cloud_ended,
            remote::disconnect_remote,
            remote::remote_request,
            remote::cancel_remote,
            toggle_devtools,
            pick_project_directory,
            pick_attachment_files,
            clipboard::read_clipboard_image,
            files::reveal_file,
            files::save_file,
            window_theme::remember_window_theme,
            wsl_setup::install_wsl,
            wsl_environment::wsl_environment_status,
            wsl_environment::wsl_environment_save,
            updater::desktop_update_check,
            updater::desktop_update_install,
            terminal::terminal_workspace,
            terminal::terminal_start,
            terminal::provider_setup_start,
            terminal::terminal_ack,
            terminal::terminal_write,
            terminal::terminal_resize,
            terminal::terminal_close
        ])
        .build(context)
        .expect("error while building Nubols Desktop");

    app.run(|handle, event| {
        if matches!(event, RunEvent::Exit | RunEvent::ExitRequested { .. }) {
            handle.state::<terminal::Terminals>().stop();
            handle.state::<remote::Connections>().close();
            handle.state::<RuntimeState>().stop();
        }
    });
}
