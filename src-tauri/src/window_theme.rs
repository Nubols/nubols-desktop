//! The window's own colour, seen while the interface loads. The theme is
//! chosen in the interface, which is not there yet when the window opens, so
//! the last one's page colour is kept in a small file.

use std::{fs, path::PathBuf};
use tauri::{window::Color, AppHandle, Manager, WebviewWindow, WebviewWindowBuilder};

// The page colours of the shared UI's own themes (`--color-surface-page`).
const DARK: Color = Color(8, 8, 8, 255);
const LIGHT: Color = Color(245, 245, 245, 255);

/// Reads `#rrggbb`.
fn parse(value: &str) -> Option<Color> {
    let digits = value.strip_prefix('#')?;
    if digits.len() != 6 || !digits.bytes().all(|digit| digit.is_ascii_hexdigit()) {
        return None;
    }
    let part = |at: usize| u8::from_str_radix(&digits[at..at + 2], 16).ok();
    Some(Color(part(0)?, part(2)?, part(4)?, 255))
}

/// The saved colour. Versions before themes saved `light` or `dark`.
fn color(saved: Option<&str>) -> Color {
    match saved.map(str::trim) {
        Some("light") => LIGHT,
        Some(value) => parse(value).unwrap_or(DARK),
        None => DARK,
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
pub fn remember_window_theme(
    app: AppHandle,
    window: WebviewWindow,
    color: String,
) -> Result<(), String> {
    let parsed = parse(&color).ok_or("not a colour")?;
    window
        .set_background_color(Some(parsed))
        .map_err(|error| error.to_string())?;
    let path = file(&app).ok_or("no folder for the app's data")?;
    if fs::read_to_string(&path).is_ok_and(|saved| saved == color) {
        return Ok(());
    }
    if let Some(folder) = path.parent() {
        fs::create_dir_all(folder).map_err(|error| error.to_string())?;
    }
    fs::write(path, color).map_err(|error| error.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn opens_in_the_last_themes_colour() {
        assert_eq!(color(None), DARK);
        assert_eq!(color(Some("dark")), DARK);
        assert_eq!(color(Some("damaged")), DARK);
        assert_eq!(color(Some("#12345")), DARK);
        assert_eq!(color(Some("#12é45")), DARK);
        assert_eq!(color(Some("light\n")), LIGHT);
        assert_eq!(color(Some("#0a0f1d\n")), Color(10, 15, 29, 255));
    }
}
