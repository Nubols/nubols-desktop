//! Desktop self-update, without an HTTP or TLS stack of our own.
//!
//! The feed is `latest.json` in Tauri's updater format, written by
//! scripts/updater_manifest.py: a version, and per platform the installer URL
//! and its minisign signature. The system's `curl` downloads (Windows 10+ and
//! macOS ship it; Linux Desktop needs it like the Agent does), and
//! `minisign-verify` checks the signature against the public key in the app's
//! config (`plugins.updater.pubkey`, which the bundler also signs against).
//! Nothing is stopped or replaced until the signature checks out.
//!
//! Builds whose config has no key never check. `NUBOLS_UPDATE_ENDPOINT`
//! replaces the feed URL; plain HTTP is refused unless the build's config sets
//! `plugins.updater.dangerousInsecureTransportProtocol` (local tests only).

use base64::Engine;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Command;
use tauri::Manager;

pub const DEFAULT_ENDPOINT: &str = "https://nubols.com/releases/desktop/latest.json";

/// The feed's name for this platform.
pub fn target() -> Option<&'static str> {
    if cfg!(all(windows, target_arch = "x86_64")) {
        Some("windows-x86_64")
    } else if cfg!(all(target_os = "linux", target_arch = "x86_64")) {
        Some("linux-x86_64")
    } else if cfg!(all(target_os = "macos", target_arch = "aarch64")) {
        Some("darwin-aarch64")
    } else if cfg!(all(target_os = "macos", target_arch = "x86_64")) {
        Some("darwin-x86_64")
    } else {
        None
    }
}

struct Settings {
    key: String,
    insecure: bool,
}

fn settings(app: &tauri::AppHandle) -> Settings {
    let updater = app.config().plugins.0.get("updater");
    let field = |name: &str| updater.and_then(|value| value.get(name));
    Settings {
        key: field("pubkey").and_then(|key| key.as_str()).unwrap_or_default().trim().to_string(),
        insecure: field("dangerousInsecureTransportProtocol").and_then(|flag| flag.as_bool()).unwrap_or(false),
    }
}

/// Why this installation cannot update itself, or None when it can.
pub fn unsupported_reason(has_key: bool, executable: &Path, appimage: bool, packaged: bool) -> Option<&'static str> {
    if packaged {
        return Some("The Microsoft Store updates Nubols.");
    }
    if !has_key {
        return Some("This build was made without automatic updates.");
    }
    if target().is_none() {
        return Some("There are no updates for this platform.");
    }
    if cfg!(target_os = "linux") && !appimage {
        return Some(if executable.starts_with("/usr") {
            "Nubols was installed from a package. Install the new .deb to update."
        } else {
            "Only the AppImage updates itself."
        });
    }
    None
}

pub fn endpoint() -> String {
    std::env::var("NUBOLS_UPDATE_ENDPOINT")
        .ok()
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty())
        .unwrap_or_else(|| DEFAULT_ENDPOINT.to_string())
}

fn allowed_url(url: &str, insecure: bool) -> bool {
    url.starts_with("https://")
        || (insecure && (url.starts_with("http://127.0.0.1:") || url.starts_with("http://localhost:")))
}

/// Whether `offered` is a higher version than `current` (x.y.z, optional -pre;
/// a release ranks above its pre-releases).
pub fn is_newer(current: &str, offered: &str) -> bool {
    fn parse(version: &str) -> Option<([u64; 3], Option<&str>)> {
        let (core, pre) = match version.trim().split_once('-') {
            Some((core, pre)) => (core, Some(pre)),
            None => (version.trim(), None),
        };
        let mut parts = core.split('.').map(|part| part.parse::<u64>().ok());
        let numbers = [parts.next()??, parts.next()??, parts.next()??];
        parts.next().is_none().then_some((numbers, pre))
    }
    match (parse(current), parse(offered)) {
        (Some((a, a_pre)), Some((b, b_pre))) => match b.cmp(&a) {
            std::cmp::Ordering::Equal => match (a_pre, b_pre) {
                (Some(_), None) => true,
                (Some(x), Some(y)) => y > x,
                _ => false,
            },
            order => order == std::cmp::Ordering::Greater,
        },
        _ => false,
    }
}

/// Checks `data` against a Tauri updater signature; both key and signature
/// are base64 of minisign's text format, as `tauri signer` writes them.
pub fn verify(data: &[u8], signature: &str, public_key: &str) -> Result<(), String> {
    let text = |value: &str| {
        base64::engine::general_purpose::STANDARD
            .decode(value.trim())
            .ok()
            .and_then(|bytes| String::from_utf8(bytes).ok())
    };
    let key = text(public_key)
        .and_then(|key| minisign_verify::PublicKey::decode(&key).ok())
        .ok_or("The app's update key is invalid.")?;
    let signature = text(signature)
        .and_then(|signature| minisign_verify::Signature::decode(&signature).ok())
        .ok_or("The update's signature is malformed.")?;
    key.verify(data, &signature, true).map_err(|_| "The update's signature does not match.".to_string())
}

#[derive(Deserialize)]
struct Feed {
    version: String,
    notes: Option<String>,
    platforms: HashMap<String, Download>,
}

#[derive(Deserialize, Clone)]
struct Download {
    signature: String,
    url: String,
}

/// Runs the system curl; writes to `output` or returns the body.
fn curl(url: &str, output: Option<&Path>, insecure: bool) -> Result<Vec<u8>, String> {
    if !allowed_url(url, insecure) {
        return Err(format!("Refusing a non-HTTPS update address: {url}"));
    }
    let mut command = Command::new(if cfg!(windows) { "curl.exe" } else { "curl" });
    command.args(["--fail", "--silent", "--show-error", "--location", "--max-time", "900"]);
    command.args(["--proto", if insecure { "=http,https" } else { "=https" }, "--proto-redir", "=https"]);
    if let Some(path) = output {
        command.arg("--output").arg(path);
    }
    command.arg("--").arg(url);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x0800_0000); // CREATE_NO_WINDOW
    }
    let result = command.output().map_err(|error| format!("Cannot run curl: {error}"))?;
    if !result.status.success() {
        return Err(String::from_utf8_lossy(&result.stderr).trim().to_string());
    }
    Ok(result.stdout)
}

struct Offer {
    version: String,
    notes: Option<String>,
    download: Download,
}

fn check(app: &tauri::AppHandle, settings: &Settings) -> Result<Option<Offer>, String> {
    let body = curl(&endpoint(), None, settings.insecure)?;
    let feed: Feed = serde_json::from_slice(&body).map_err(|error| format!("Invalid update feed: {error}"))?;
    let current = app.package_info().version.to_string();
    if !is_newer(&current, &feed.version) {
        return Ok(None);
    }
    Ok(target().and_then(|name| feed.platforms.get(name)).map(|download| Offer {
        version: feed.version.clone(),
        notes: feed.notes.clone(),
        download: download.clone(),
    }))
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatus {
    pub current: String,
    /// The newer version on offer, if any.
    pub available: Option<String>,
    pub notes: Option<String>,
    /// Set when this installation cannot update itself.
    pub unsupported: Option<String>,
}

fn appimage() -> Option<PathBuf> {
    std::env::var_os("APPIMAGE").map(PathBuf::from).filter(|path| path.is_file())
}

fn status(app: &tauri::AppHandle, settings: &Settings) -> UpdateStatus {
    let executable = std::env::current_exe().unwrap_or_default();
    UpdateStatus {
        current: app.package_info().version.to_string(),
        available: None,
        notes: None,
        unsupported: unsupported_reason(!settings.key.is_empty(), &executable, appimage().is_some(), crate::package::packaged())
            .map(str::to_string),
    }
}

/// Checks the update feed. Unsupported installations are not an error: the
/// status says why, so the app can stay quiet.
#[tauri::command]
pub async fn desktop_update_check(app: tauri::AppHandle) -> Result<UpdateStatus, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let settings = settings(&app);
        let mut result = status(&app, &settings);
        if result.unsupported.is_none() {
            if let Some(offer) = check(&app, &settings)? {
                result.available = Some(offer.version);
                result.notes = offer.notes;
            }
        }
        Ok(result)
    })
    .await
    .map_err(|error| error.to_string())?
}

/// Downloads and verifies the update, then stops the runtime and terminals,
/// installs it and restarts (on Windows the installer relaunches the app).
#[tauri::command]
pub async fn desktop_update_install(app: tauri::AppHandle) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || install(app)).await.map_err(|error| error.to_string())?
}

fn install(app: tauri::AppHandle) -> Result<(), String> {
    let settings = settings(&app);
    if let Some(reason) = status(&app, &settings).unsupported {
        return Err(reason);
    }
    let offer = check(&app, &settings)?.ok_or("Nubols is already up to date.")?;
    // Linux replaces the AppImage by renaming, so download next to it.
    let directory = match appimage() {
        Some(path) => path.parent().map(Path::to_path_buf).unwrap_or_else(std::env::temp_dir),
        None => std::env::temp_dir(),
    };
    let name = offer.download.url.rsplit('/').next().unwrap_or("update").replace(|c: char| !c.is_ascii_alphanumeric() && c != '.' && c != '_' && c != '-', "_");
    let file = directory.join(format!(".nubols-update-{}-{name}", std::process::id()));
    let result = download_and_install(&app, &settings, &offer, &file);
    let _ = std::fs::remove_file(&file); // reached only when the update failed
    result
}

fn download_and_install(app: &tauri::AppHandle, settings: &Settings, offer: &Offer, file: &Path) -> Result<(), String> {
    curl(&offer.download.url, Some(file), settings.insecure).map_err(|error| format!("Download failed: {error}"))?;
    let bytes = std::fs::read(file).map_err(|error| format!("Download failed: {error}"))?;
    verify(&bytes, &offer.download.signature, &settings.key)?;
    // Nothing is stopped until the download is complete and its signature checks out.
    app.state::<crate::terminal::Terminals>().stop();
    app.state::<crate::RuntimeState>().stop();
    replace_app(file).map_err(|error| format!("Could not install the update: {error}. Restart Nubols."))?;
    app.restart();
}

#[cfg(windows)]
fn replace_app(installer: &Path) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    // The NSIS installer Tauri builds: /P passive, /R relaunch, /UPDATE keeps
    // shortcuts. Per-user installs start directly; a per-machine install asks
    // for elevation through PowerShell (ERROR_ELEVATION_REQUIRED is 740).
    const ARGS: [&str; 3] = ["/P", "/R", "/UPDATE"];
    match Command::new(installer).args(ARGS).spawn() {
        Ok(_) => {}
        Err(error) if error.raw_os_error() == Some(740) => {
            let path = installer.to_string_lossy().replace('\'', "''");
            Command::new("powershell.exe")
                .args(["-NoProfile", "-Command"])
                .arg(format!("Start-Process -FilePath '{path}' -ArgumentList '/P','/R','/UPDATE' -Verb RunAs"))
                .creation_flags(0x0800_0000)
                .spawn()
                .map_err(|error| error.to_string())?;
        }
        Err(error) => return Err(error.to_string()),
    }
    // The installer replaces and relaunches the app; its file stays in %TEMP%.
    std::process::exit(0);
}

#[cfg(target_os = "linux")]
fn replace_app(new_appimage: &Path) -> Result<(), String> {
    use std::os::unix::fs::PermissionsExt;
    let current = appimage().ok_or("not running from an AppImage")?;
    let mode = std::fs::metadata(&current).map(|meta| meta.permissions().mode()).unwrap_or(0o755);
    std::fs::set_permissions(new_appimage, std::fs::Permissions::from_mode(mode | 0o111)).map_err(|error| error.to_string())?;
    std::fs::rename(new_appimage, &current).map_err(|error| error.to_string())
}

#[cfg(target_os = "macos")]
fn replace_app(archive: &Path) -> Result<(), String> {
    // .../Nubols.app/Contents/MacOS/nubols-desktop -> .../Nubols.app
    let executable = std::env::current_exe().map_err(|error| error.to_string())?;
    let bundle = executable.ancestors().nth(3).ok_or("cannot find the app bundle")?.to_path_buf();
    let parent = bundle.parent().ok_or("cannot find the app folder")?;
    let staging = parent.join(format!(".nubols-update-{}", std::process::id()));
    std::fs::create_dir_all(&staging).map_err(|error| error.to_string())?;
    let result = (|| {
        let unpacked = Command::new("tar").arg("-xzf").arg(archive).arg("-C").arg(&staging).status();
        if !unpacked.map(|status| status.success()).unwrap_or(false) {
            return Err("cannot unpack the update".to_string());
        }
        let new_app = std::fs::read_dir(&staging)
            .map_err(|error| error.to_string())?
            .flatten()
            .map(|entry| entry.path())
            .find(|path| path.extension().is_some_and(|ext| ext == "app"))
            .ok_or("the update has no app")?;
        let old_app = staging.join("previous.app");
        std::fs::rename(&bundle, &old_app).map_err(|error| format!("{error}; move Nubols to a folder you can write to"))?;
        if let Err(error) = std::fs::rename(&new_app, &bundle) {
            let _ = std::fs::rename(&old_app, &bundle);
            return Err(error.to_string());
        }
        Ok(())
    })();
    let _ = std::fs::remove_dir_all(&staging);
    result
}

#[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
fn replace_app(_: &Path) -> Result<(), String> {
    Err("updates are not supported on this platform".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    // A throwaway key (never used for releases) and its signature of DATA,
    // made with `tauri signer`.
    const KEY: &str = include_str!("../tests/updater/test.key.pub");
    const SIGNATURE: &str = include_str!("../tests/updater/data.txt.sig");
    const DATA: &[u8] = include_bytes!("../tests/updater/data.txt");

    #[test]
    fn verifies_tauri_signatures() {
        assert_eq!(verify(DATA, SIGNATURE, KEY), Ok(()));
        let mut tampered = DATA.to_vec();
        tampered[0] ^= 1;
        assert!(verify(&tampered, SIGNATURE, KEY).unwrap_err().contains("does not match"));
        assert!(verify(DATA, "not base64", KEY).unwrap_err().contains("malformed"));
        assert!(verify(DATA, SIGNATURE, "").unwrap_err().contains("key"));
    }

    #[test]
    fn compares_versions() {
        assert!(is_newer("0.2.0", "0.2.1"));
        assert!(is_newer("0.2.9", "0.10.0"));
        assert!(is_newer("0.3.0-rc.1", "0.3.0"));
        assert!(is_newer("0.3.0-rc.1", "0.3.0-rc.2"));
        assert!(!is_newer("0.2.1", "0.2.1"));
        assert!(!is_newer("0.3.0", "0.3.0-rc.1"));
        assert!(!is_newer("0.3.0", "0.2.9"));
        assert!(!is_newer("0.3.0", "garbage"));
        assert!(!is_newer("0.3.0", "1.2"));
    }

    #[test]
    fn needs_https_unless_testing() {
        assert!(allowed_url("https://nubols.com/releases/desktop/latest.json", false));
        assert!(!allowed_url("http://nubols.com/latest.json", true));
        assert!(!allowed_url("http://127.0.0.1:8765/latest.json", false));
        assert!(allowed_url("http://127.0.0.1:8765/latest.json", true));
    }

    #[test]
    fn needs_a_key_and_leaves_packages_alone() {
        assert!(unsupported_reason(true, Path::new("Nubols.exe"), false, true).unwrap().contains("Microsoft Store"));
        assert_eq!(
            unsupported_reason(false, Path::new("/opt/Nubols"), true, false),
            Some("This build was made without automatic updates.")
        );
        if cfg!(target_os = "linux") {
            assert_eq!(unsupported_reason(true, Path::new("/home/me/Nubols.AppImage"), true, false), None);
            assert!(unsupported_reason(true, Path::new("/usr/bin/nubols-desktop"), false, false).unwrap().contains(".deb"));
        }
    }

    #[test]
    fn uses_the_default_feed_unless_overridden() {
        std::env::remove_var("NUBOLS_UPDATE_ENDPOINT");
        assert_eq!(endpoint(), DEFAULT_ENDPOINT);
        std::env::set_var("NUBOLS_UPDATE_ENDPOINT", " https://staging.example/latest.json ");
        assert_eq!(endpoint(), "https://staging.example/latest.json");
        std::env::remove_var("NUBOLS_UPDATE_ENDPOINT");
    }
}
