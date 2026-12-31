//! The Windows runtime runs from a copy. It outlives the app for a while, and
//! Windows does not let an installer replace a program that is running.
#![cfg_attr(not(windows), allow(dead_code))]
use std::{
    collections::hash_map::DefaultHasher,
    fs,
    hash::{Hash, Hasher},
    path::{Path, PathBuf},
};

const NAME: &str = "nubols.exe";

/// The copy of `source` under `root`, made if it is not there yet. Copies of
/// other versions go once nothing runs them.
fn stage_in(root: &Path, source: &Path, name: &str) -> Result<PathBuf, String> {
    let failed = |error: std::io::Error| format!("Cannot prepare the Nubols runtime: {error}");
    let bytes = fs::read(source).map_err(failed)?;
    let mut hasher = DefaultHasher::new();
    bytes.hash(&mut hasher);
    let directory = root.join(format!("{:016x}", hasher.finish()));
    let target = directory.join(name);
    if fs::read(&target).ok().as_ref() != Some(&bytes) {
        fs::create_dir_all(&directory).map_err(failed)?;
        let temporary = directory.join(format!("{}.tmp", super::random_token()));
        let copied = fs::write(&temporary, &bytes).and_then(|_| fs::rename(&temporary, &target));
        if copied.is_err() {
            let _ = fs::remove_file(&temporary);
        }
        copied.map_err(failed)?;
    }
    for entry in fs::read_dir(root).map_err(failed)?.flatten() {
        // Removing a program that is running fails, and then its folder stays.
        if entry.path() != directory && fs::remove_file(entry.path().join(name)).is_ok() {
            let _ = fs::remove_dir(entry.path());
        }
    }
    Ok(target)
}

#[cfg(windows)]
pub fn stage(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let source = super::bundled_runtime(app, "NUBOLS_DESKTOP_WINDOWS_RUNTIME", NAME)?;
    stage_in(&crate::package::shared_files(app)?.join("runtimes"), &source, NAME)
}

/// The Linux runtime for WSL, where WSL and the Windows one can read it: from a
/// package's own folder neither is sure to.
#[cfg(windows)]
pub fn stage_linux(app: &tauri::AppHandle, bundled: PathBuf) -> Result<PathBuf, String> {
    if !crate::package::packaged() {
        return Ok(bundled);
    }
    stage_in(&crate::package::shared_files(app)?.join("linux-runtimes"), &bundled, "nubols")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn copies_are_reused_repaired_and_replaced() {
        let dir = std::env::temp_dir().join(format!("nubols-stage-{}", crate::random_token()));
        let root = dir.join("runtimes");
        fs::create_dir_all(&dir).unwrap();
        let source = dir.join("installed.exe");
        fs::write(&source, "first").unwrap();
        let first = stage_in(&root, &source, NAME).unwrap();
        assert_eq!(fs::read(&first).unwrap(), b"first");
        assert_eq!(stage_in(&root, &source, NAME).unwrap(), first);
        fs::write(&first, "broken").unwrap();
        assert_eq!(stage_in(&root, &source, NAME).unwrap(), first);
        assert_eq!(fs::read(&first).unwrap(), b"first");
        fs::write(&source, "second").unwrap();
        let second = stage_in(&root, &source, NAME).unwrap();
        assert_ne!(first, second);
        assert!(!first.exists() && second.exists());
        fs::remove_dir_all(dir).unwrap();
    }
}
