//! The window's own colour, seen while the interface loads. The theme is
//! chosen in the interface, which is not there yet when the window opens, so
//! the last one is kept in a small file.

use std::{fs, path::PathBuf};
use tauri::{window::Color, AppHandle, Manager, WebviewWindow, WebviewWindowBuilder};

// The shared UI's page colours (`--color-surface-page`).
const DARK: Color = Color(8, 8, 8, 255);
const LIGHT: Color = Color(245, 245, 245, 255);

fn color(saved: Option<&str>) -> Color {
    if saved.map(str::trim) == Some("light") {
        LIGHT
    } else {
        DARK
    }
}

fn file(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_local_data_dir().ok()?.join("window-theme"))
}

/// Opens the configured windows in the last theme's colour. Tauri would open
/// them itself before the app could choose one, so `run` turns that off.
pub fn open_windows(app: &AppHandle) -> tauri::Result<()> {
    let saved = file(app).and_then(|path| fs::read_to_string(path).ok());
    for config in &app.config().app.windows {
        WebviewWindowBuilder::from_config(app, config)?
            .background_color(color(saved.as_deref()))
            .build()?;
    }
    Ok(())
}

#[tauri::command]
pub fn remember_window_theme(app: AppHandle, window: WebviewWindow, light: bool) -> Result<(), String> {
    let theme = if light { "light" } else { "dark" };
    window
        .set_background_color(Some(color(Some(theme))))
        .map_err(|error| error.to_string())?;
    let path = file(&app).ok_or("no folder for the app's data")?;
    if fs::read_to_string(&path).is_ok_and(|saved| saved == theme) {
        return Ok(());
    }
    if let Some(folder) = path.parent() {
        fs::create_dir_all(folder).map_err(|error| error.to_string())?;
    }
    fs::write(path, theme).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opens_dark_unless_the_last_theme_was_light() {
        assert_eq!(color(None), DARK);
        assert_eq!(color(Some("dark")), DARK);
        assert_eq!(color(Some("damaged")), DARK);
        assert_eq!(color(Some("light\n")), LIGHT);
    }
}
