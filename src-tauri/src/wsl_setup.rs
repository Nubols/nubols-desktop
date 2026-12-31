//! Windows WSL preparation: checks the chosen distribution. Nubols no longer
//! installs one of its own; one an earlier version installed keeps working and
//! is never updated, replaced or removed.

// Only the Windows build calls these; other builds compile them for the tests.
#![cfg_attr(not(windows), allow(dead_code))]

/// The distribution earlier versions installed.
pub const DISTRO: &str = "Nubols";

/// The active environment selected at startup; legacy override/default before preparation.
pub fn active_distro() -> String { super::wsl_environment::distro() }
pub fn active_user() -> Option<String> { super::wsl_environment::user() }

/// wsl.exe writes UTF-16LE to pipes; newer builds may write UTF-8.
pub fn decode_wsl_output(bytes: &[u8]) -> String {
    let looks_utf16 = bytes.len() >= 2 && bytes.len() % 2 == 0 && bytes.iter().skip(1).step_by(2).filter(|b| **b == 0).count() * 2 >= bytes.len() / 2;
    if looks_utf16 {
        let units: Vec<u16> = bytes.chunks_exact(2).map(|pair| u16::from_le_bytes([pair[0], pair[1]])).collect();
        String::from_utf16_lossy(&units).trim_start_matches('\u{feff}').to_string()
    } else {
        String::from_utf8_lossy(bytes).into_owned()
    }
}

#[cfg(windows)]
mod windows {
    use super::*;
    use crate::wsl_environment::{activate, windows as environment, Environment};
    use std::path::{Path, PathBuf};
    use tauri::Manager;

    /// Written by the earlier version that installed the distribution.
    fn marker() -> Option<PathBuf> {
        Some(Path::new(&std::env::var("LOCALAPPDATA").ok()?).join("Nubols").join("wsl").join("image-version"))
    }

    pub fn managed_here() -> bool {
        marker().is_some_and(|marker| marker.is_file())
    }

    /// The image earlier versions shipped, which updates leave behind. The
    /// distribution made from it is a separate disk.
    pub fn remove_old_image(app: &tauri::AppHandle) {
        if let Ok(directory) = app.path().resource_dir() {
            for name in ["nubols-rootfs.tar.gz", "nubols-rootfs.version"] {
                let _ = std::fs::remove_file(directory.join("wsl").join(name));
            }
        }
    }

    /// Checks the chosen distribution and makes it the active one.
    pub fn prepare(app: &tauri::AppHandle) -> Result<String, String> {
        let selected = environment::selection(app)?;
        environment::probe(app, &selected)?;
        let distro = match &selected {
            Environment::Existing { distro, .. } => distro.clone(),
            _ => DISTRO.to_string(),
        };
        activate(selected);
        Ok(distro)
    }
}

#[cfg(windows)]
pub use windows::{managed_here, prepare, remove_old_image};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_utf16_and_utf8_output() {
        let utf16: Vec<u8> = "\u{feff}Ubuntu\r\nNubols\r\n".encode_utf16().flat_map(|unit| unit.to_le_bytes()).collect();
        assert_eq!(decode_wsl_output(&utf16), "Ubuntu\r\nNubols\r\n");
        assert_eq!(decode_wsl_output(b"Ubuntu\nNubols\n"), "Ubuntu\nNubols\n");
    }

    #[test]
    fn uses_the_override_or_ubuntu_by_default() {
        std::env::remove_var("NUBOLS_WSL_DISTRO");
        assert_eq!(active_distro(), "Ubuntu");
        std::env::set_var("NUBOLS_WSL_DISTRO", "Custom");
        assert_eq!(active_distro(), "Custom");
        std::env::remove_var("NUBOLS_WSL_DISTRO");
    }
}
