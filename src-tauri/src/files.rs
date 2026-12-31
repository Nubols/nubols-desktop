//! Files of the local runtime in this computer's own file manager and save dialog.
use base64::Engine;
#[cfg(not(windows))]
use std::path::Path;

/// Opens the file manager with this file or folder selected. `path` is the
/// runtime's: a Linux path of the active distribution when it runs in WSL.
#[tauri::command]
pub async fn reveal_file(path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            let target = if super::wsl_environment::native() {
                if path.contains('"') {
                    return Err("Windows cannot open that path.".into());
                }
                path.replace('/', "\\")
            } else {
                super::wsl_paths::to_windows(&path, &super::wsl_setup::active_distro())?
            };
            if !std::path::Path::new(&target).exists() {
                return Err(format!("{path} is not there any more."));
            }
            // Explorer reads its own quoting, and always reports failure.
            std::process::Command::new("explorer.exe")
                .raw_arg(format!("/select,\"{target}\""))
                .spawn()
                .map(|_| ())
                .map_err(|error| error.to_string())
        }
        #[cfg(not(windows))]
        {
            if !Path::new(&path).exists() {
                return Err(format!("{path} is not there any more."));
            }
            tauri_plugin_opener::reveal_item_in_dir(&path).map_err(|error| error.to_string())
        }
    })
    .await
    .map_err(|error| error.to_string())?
}

fn file_name(header: &str) -> Option<String> {
    let bytes = base64::engine::general_purpose::STANDARD.decode(header).ok()?;
    let name: String = String::from_utf8(bytes)
        .ok()?
        .chars()
        .map(|c| if c.is_control() || r#"\/:*?"<>|"#.contains(c) { '_' } else { c })
        .collect();
    (!name.trim_matches(['.', ' ']).is_empty()).then_some(name)
}

/// Asks where to save the request's bytes. Its `name` header is the suggested
/// name, in base64 as headers only take ASCII.
#[tauri::command]
pub async fn save_file(request: tauri::ipc::Request<'_>) -> Result<(), String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("Nothing to save.".into());
    };
    let bytes = bytes.clone();
    let name = request
        .headers()
        .get("name")
        .and_then(|value| value.to_str().ok())
        .and_then(file_name)
        .unwrap_or_else(|| "file".into());
    tauri::async_runtime::spawn_blocking(move || {
        let Some(target) = rfd::FileDialog::new().set_file_name(name).save_file() else {
            return Ok(());
        };
        std::fs::write(&target, bytes)
            .map_err(|error| format!("Could not save {}: {error}", target.display()))
    })
    .await
    .map_err(|error| error.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn suggested_names_stay_names() {
        let encoded = |name: &str| base64::engine::general_purpose::STANDARD.encode(name);
        assert_eq!(file_name(&encoded("año 1.png")).unwrap(), "año 1.png");
        assert_eq!(file_name(&encoded("../a:b\n.txt")).unwrap(), ".._a_b_.txt");
        assert!(file_name(&encoded("..")).is_none() && file_name("not base64!").is_none());
    }
}
