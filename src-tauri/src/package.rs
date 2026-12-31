//! The app installed as a Windows package (MSIX), as the Microsoft Store does.
//!
//! What a package and the programs it starts write to AppData goes to a copy
//! that only the package sees, and Windows replaces its files on an update. So
//! the runtimes other programs run are kept in the user's `.nubols` folder, the
//! runtime itself starts outside the package (NUBOLS_START_OUTSIDE, in the
//! agent's outside_package.cc), and updates are the Store's.

use std::path::PathBuf;

#[cfg(windows)]
pub fn packaged() -> bool {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetCurrentPackageFullName(length: *mut u32, name: *mut u16) -> i32;
    }
    const APPMODEL_ERROR_NO_PACKAGE: i32 = 15700;
    let mut length = 0;
    // SAFETY: with no buffer it only says how long the name is, or that there is none.
    unsafe { GetCurrentPackageFullName(&mut length, std::ptr::null_mut()) != APPMODEL_ERROR_NO_PACKAGE }
}

#[cfg(not(windows))]
pub fn packaged() -> bool {
    false
}

/// Where the app keeps files that other programs, or WSL, open.
pub fn shared_files(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    use tauri::Manager;
    let folder = if packaged() {
        app.path().home_dir().map(|home| home.join(".nubols").join("desktop"))
    } else {
        app.path().app_local_data_dir()
    };
    folder.map_err(|error| error.to_string())
}
