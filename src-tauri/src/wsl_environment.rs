//! Where sessions run on Windows: where their folder is, all natively, or all
//! inside one WSL distribution.
//! Never manages a user-owned distro.
#![cfg_attr(not(windows), allow(dead_code))]
use serde::{Deserialize, Serialize};
use std::sync::Mutex;
#[cfg(windows)]
use tauri::Manager;

#[derive(Clone, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(tag = "mode", rename_all = "snake_case", deny_unknown_fields)]
pub enum Environment {
    /// On Windows itself, and in WSL for sessions in its folders.
    Folder,
    /// Everything on Windows itself.
    Windows,
    Managed,
    Existing {
        distro: String,
        user: Option<String>,
    },
}
impl Environment {
    /// The runtime itself is the Windows one.
    pub fn on_windows(&self) -> bool {
        matches!(self, Environment::Folder | Environment::Windows)
    }
}
static ACTIVE: Mutex<Option<Environment>> = Mutex::new(None);

pub fn activate(environment: Environment) {
    if let Ok(mut active) = ACTIVE.lock() {
        *active = Some(environment);
    }
}
pub fn active() -> Option<Environment> {
    ACTIVE.lock().ok().and_then(|active| active.clone())
}
pub fn user() -> Option<String> {
    match active() {
        Some(Environment::Existing { user, .. }) => user,
        _ => None,
    }
}
/// Nubols runs on Windows itself, so its paths are Windows paths.
pub fn native() -> bool {
    matches!(active(), Some(environment) if environment.on_windows())
}
pub fn managed() -> bool {
    matches!(active(), Some(Environment::Managed))
}
pub fn distro() -> String {
    match active() {
        Some(Environment::Managed) => super::wsl_setup::DISTRO.into(),
        Some(Environment::Existing { distro, .. }) => distro,
        _ => std::env::var("NUBOLS_WSL_DISTRO")
            .ok()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "Ubuntu".into()),
    }
}
pub fn validate(environment: &Environment, distributions: &[String]) -> Result<(), String> {
    if let Environment::Existing { distro, user } = environment {
        if !distributions.iter().any(|name| name == distro) {
            return Err("Select an installed WSL distribution.".into());
        }
        if let Some(user) = user {
            if user.is_empty()
                || user.starts_with('-')
                || !user
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || "_-.".contains(c))
            {
                return Err("Enter a valid Linux username, or leave it blank to use the distribution's default user.".into());
            }
        }
    }
    Ok(())
}
/// The saved choice; else the distribution an earlier version installed, or
/// NUBOLS_WSL_DISTRO names; else each session where its folder is. An
/// installation that was chosen and never finished holds nothing to go back to.
pub fn first_selection(
    saved: Option<Environment>,
    managed_here: bool,
    named_distro: Option<String>,
) -> Environment {
    saved
        .filter(|saved| managed_here || *saved != Environment::Managed)
        .or_else(|| managed_here.then_some(Environment::Managed))
        .or_else(|| {
            named_distro
                .filter(|name| !name.trim().is_empty())
                .map(|distro| Environment::Existing { distro, user: None })
        })
        .unwrap_or(Environment::Folder)
}

#[cfg(windows)]
pub mod windows {
    use super::*;
    use std::os::windows::process::CommandExt;
    use std::{fs, process::Command};
    use tauri::Manager;

    fn path(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
        Ok(app
            .path()
            .app_config_dir()
            .map_err(|e| e.to_string())?
            .join("wsl-environment.json"))
    }
    pub fn selection(app: &tauri::AppHandle) -> Result<Environment, String> {
        let saved = match fs::read(path(app)?) {
            Ok(bytes) => Some(
                serde_json::from_slice(&bytes)
                    .map_err(|e| format!("Cannot read WSL environment preference: {e}"))?,
            ),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(e.to_string()),
        };
        Ok(first_selection(
            saved,
            super::super::wsl_setup::managed_here(),
            std::env::var("NUBOLS_WSL_DISTRO").ok(),
        ))
    }
    pub fn distributions() -> Result<Vec<String>, String> {
        let output = Command::new("wsl.exe")
            .args(["--list", "--quiet"])
            .creation_flags(super::super::CREATE_NO_WINDOW)
            .output()
            .map_err(|e| e.to_string())?;
        if !output.status.success() {
            return Err("Could not list distributions. WSL may need to be installed first.".into());
        }
        Ok(super::super::wsl_setup::decode_wsl_output(&output.stdout)
            .lines()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(String::from)
            .collect())
    }
    /// Whether the distribution an earlier version installed is still there.
    pub fn managed_listed(names: &[String]) -> bool {
        super::super::wsl_setup::managed_here()
            && names.iter().any(|name| name.eq_ignore_ascii_case(super::super::wsl_setup::DISTRO))
    }
    pub fn probe(app: &tauri::AppHandle, environment: &Environment) -> Result<(), String> {
        if *environment == Environment::Managed && !managed_listed(&distributions()?) {
            return Err("The Linux that Nubols installed is no longer on this computer. Choose another place for your sessions.".into());
        }
        if let Environment::Existing { distro, user } = environment {
            validate(environment, &distributions()?)?;
            let binary = super::super::wsl_runtime::stage(app, distro, user.as_deref())?;
            let workspace = super::super::wsl_path(&super::super::workspace(app)?)?;
            let mut command = Command::new("wsl.exe");
            command.args(["--distribution", distro]);
            if let Some(user) = user {
                command.args(["--user", user]);
            }
            let output = command.args(["--exec", "sh", "-c", r#"
set -eu
case "$(uname -r | tr '[:upper:]' '[:lower:]')" in *wsl2*) ;; *) echo 'WSL 2 is required.' >&2; exit 1;; esac
test -n "$HOME" && test -d "$HOME" || { echo 'The Linux user has no home directory.' >&2; exit 1; }
for tool in bash setsid timeout curl; do command -v "$tool" >/dev/null || { printf 'Missing dependency: %s\n' "$tool" >&2; exit 1; }; done
test -d "$2" && test -w "$2" || { echo 'The Windows workspace is not writable from this distribution.' >&2; exit 1; }
"$1" --version
"#, "nubols-environment-check", &binary, &workspace])
                .creation_flags(super::super::CREATE_NO_WINDOW).output().map_err(|e| e.to_string())?;
            if !output.status.success() {
                return Err(format!(
                    "Existing WSL environment check failed: {}",
                    super::super::wsl_setup::decode_wsl_output(&output.stderr).trim()
                ));
            }
        }
        Ok(())
    }
    /// What the runtime on Windows needs for folders in WSL: the Linux runtime,
    /// and the distribution used before, whose sessions stay listed.
    pub fn bridge(app: &tauri::AppHandle) -> Vec<(&'static str, String)> {
        if matches!(active(), Some(Environment::Windows)) {
            return vec![("NUBOLS_WSL_RUNTIME", "off".into())];
        }
        let Ok(program) = super::super::runtime_binary(app) else {
            return Vec::new();
        };
        let program = program.canonicalize().unwrap_or(program);
        let mut out = vec![("NUBOLS_WSL_RUNTIME", super::super::wsl_paths::native(&program.to_string_lossy()))];
        let previous = previous_path(app)
            .ok()
            .and_then(|path| fs::read(path).ok())
            .and_then(|bytes| serde_json::from_slice::<Environment>(&bytes).ok());
        match previous {
            Some(Environment::Existing { distro, user }) => {
                out.push(("NUBOLS_WSL_DISTRO", distro));
                out.extend(user.map(|user| ("NUBOLS_WSL_USER", user)));
            }
            Some(Environment::Managed) => {
                let distro = super::super::wsl_setup::DISTRO;
                out.push(("NUBOLS_WSL_DISTRO", distro.into()));
                let claude = super::super::claude_setup::root(app)
                    .and_then(|root| super::super::wsl_paths::translate(&root.join("bin/claude").to_string_lossy(), distro));
                out.extend(claude.ok().map(|claude| ("NUBOLS_WSL_CLAUDE", claude)));
            }
            _ => return out,
        }
        // Written each time WSL stops being used alone: new sessions may be there.
        let left = previous_path(app)
            .ok()
            .and_then(|path| fs::metadata(path).ok()?.modified().ok())
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok());
        out.extend(left.map(|time| ("NUBOLS_WSL_LEFT", time.as_millis().to_string())));
        out
    }
    fn previous_path(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
        Ok(path(app)?.with_file_name("wsl-previous.json"))
    }
    pub fn save(app: &tauri::AppHandle, environment: &Environment) -> Result<(), String> {
        if environment.on_windows() {
            let before = selection(app)?;
            if !before.on_windows() {
                write(&previous_path(app)?, &before)?;
            }
        }
        write(&path(app)?, environment)
    }
    fn write(path: &std::path::Path, environment: &Environment) -> Result<(), String> {
        fs::create_dir_all(path.parent().unwrap()).map_err(|e| e.to_string())?;
        // Atomic small preference update; credentials and workspace data are untouched.
        let temporary = path.with_extension(format!("{}.tmp", super::super::random_token()));
        let result = (|| {
            let mut file = std::fs::OpenOptions::new()
                .create_new(true)
                .write(true)
                .open(&temporary)
                .map_err(|e| e.to_string())?;
            use std::io::Write;
            file.write_all(&serde_json::to_vec_pretty(environment).map_err(|e| e.to_string())?)
                .map_err(|e| e.to_string())?;
            file.sync_all().map_err(|e| e.to_string())?;
            drop(file);
            fs::rename(&temporary, path).map_err(|e| e.to_string())
        })();
        if result.is_err() {
            let _ = fs::remove_file(temporary);
        }
        result
    }
}

#[derive(Serialize)]
pub struct Status {
    selection: Environment,
    distributions: Vec<String>,
    /// The distribution an earlier version installed is one of them.
    managed: bool,
    warning: Option<String>,
}
#[tauri::command]
pub async fn wsl_environment_status(app: tauri::AppHandle) -> Result<Status, String> {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || {
            let selection = windows::selection(&app)?;
            let (distributions, warning) = match windows::distributions() {
                Ok(names) => (names, None),
                Err(e) => (vec![], Some(e)),
            };
            Ok(Status {
                managed: windows::managed_listed(&distributions),
                selection,
                distributions,
                warning,
            })
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        Err("WSL selection is only available on Windows.".into())
    }
}
#[tauri::command]
pub async fn wsl_environment_save(
    app: tauri::AppHandle,
    environment: Environment,
) -> Result<(), String> {
    #[cfg(windows)]
    {
        tauri::async_runtime::spawn_blocking(move || {
            // Validate before stopping any running work or writing preferences.
            windows::probe(&app, &environment)?;
            let state = app.state::<super::RuntimeState>();
            // Same lock order as runtime_config prevents concurrent runtime startup.
            let mut owned = state.owned.lock().map_err(|e| e.to_string())?;
            let mut config = state.config.lock().map_err(|e| e.to_string())?;
            windows::save(&app, &environment)?;
            app.state::<super::terminal::Terminals>().stop();
            if let Some(runtime) = owned.take() {
                runtime.release();
            }
            *config = Err("Nubols now runs somewhere else; reconnecting.".into());
            Ok(())
        })
        .await
        .map_err(|e| e.to_string())?
    }
    #[cfg(not(windows))]
    {
        let _ = (app, environment);
        Err("WSL selection is only available on Windows.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn preserves_existing_installations_and_starts_new_ones_on_windows() {
        assert_eq!(first_selection(None, false, None), Environment::Folder);
        assert_eq!(first_selection(None, true, None), Environment::Managed);
        assert_eq!(first_selection(Some(Environment::Managed), true, None), Environment::Managed);
        assert_eq!(first_selection(Some(Environment::Managed), false, None), Environment::Folder);
        assert_eq!(first_selection(Some(Environment::Windows), true, None), Environment::Windows);
        assert_eq!(
            first_selection(None, false, Some("Debian".into())),
            Environment::Existing {
                distro: "Debian".into(),
                user: None
            }
        );
        let custom = Environment::Existing {
            distro: "Ubuntu".into(),
            user: Some("jorge".into()),
        };
        assert_eq!(first_selection(Some(custom.clone()), true, None), custom);
    }
    #[test]
    fn only_accepts_installed_distributions_and_safe_usernames() {
        let names = vec!["Ubuntu".into()];
        for user in [None, Some("jorge".into())] {
            assert!(validate(
                &Environment::Existing {
                    distro: "Ubuntu".into(),
                    user
                },
                &names
            )
            .is_ok());
        }
        assert!(validate(
            &Environment::Existing {
                distro: "Missing".into(),
                user: None
            },
            &names
        )
        .is_err());
        assert!(validate(
            &Environment::Existing {
                distro: "Ubuntu".into(),
                user: Some("--root".into())
            },
            &names
        )
        .is_err());
        assert!(validate(&Environment::Managed, &[]).is_ok());
    }
    #[test]
    fn round_trips_preferences_and_rejects_unknown_modes() {
        for environment in [
            Environment::Folder,
            Environment::Windows,
            Environment::Managed,
            Environment::Existing {
                distro: "Ubuntu".into(),
                user: None,
            },
        ] {
            let bytes = serde_json::to_vec(&environment).unwrap();
            assert_eq!(
                serde_json::from_slice::<Environment>(&bytes).unwrap(),
                environment
            );
        }
        assert!(serde_json::from_str::<Environment>(r#"{"mode":"automatic"}"#).is_err());
    }
}
