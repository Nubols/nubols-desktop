//! Translate Windows picker paths without losing which WSL distro owns a UNC path.
/// Without the \\\\?\\ form that canonical Windows paths have, with forward slashes.
fn plain(raw: &str) -> String {
    let normalized = raw.replace('\\', "/");
    let lower = normalized.to_ascii_lowercase();
    if lower.starts_with("//?/unc/") {
        format!("//{}", &normalized[8..])
    } else if lower.starts_with("//?/") {
        normalized[4..].to_string()
    } else if lower.starts_with("unc/") {
        format!("//{}", &normalized[4..])
    } else { normalized }
}
/// The distribution a plain path belongs to, and the path inside it.
fn distro_path(path: &str) -> Option<(&str, &str)> {
    let lower = path.to_ascii_lowercase();
    ["//wsl.localhost/", "//wsl$/"].iter().find(|prefix| lower.starts_with(**prefix)).map(|prefix| {
        let rest = &path[prefix.len()..];
        rest.split_once('/').unwrap_or((rest, ""))
    })
}
/// The path as Nubols on Windows itself names it. Folders of a distribution
/// are refused: every file in them would be read through a slow network share.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn native(raw: &str) -> Result<String, String> {
    let path = plain(raw);
    if let Some((owner, _)) = distro_path(&path) {
        return Err(format!("This folder is inside WSL ({owner}), but Nubols runs on Windows. To work there, choose {owner} in Settings → General, under Where Nubols runs."));
    }
    Ok(path.replace('/', "\\"))
}
pub fn translate(raw: &str, distro: &str) -> Result<String, String> {
    let normalized = plain(raw);
    if let Some((owner, path)) = distro_path(&normalized) {
        if !owner.eq_ignore_ascii_case(distro) {
            return Err(format!("This folder belongs to WSL distribution '{owner}', but Nubols is using '{distro}'. Select '{owner}' in Settings → General, under Where Nubols runs, first."));
        }
        return Ok(format!("/{}", path.trim_start_matches('/')));
    }
    let bytes = normalized.as_bytes();
    if bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && bytes[2] == b'/' {
        return Ok(format!("/mnt/{}/{}", (bytes[0] as char).to_ascii_lowercase(), &normalized[3..]));
    }
    Err(format!("cannot expose Windows path to WSL: {raw}"))
}
/// The reverse: a Linux path of `distro` as Windows programs open it.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn to_windows(path: &str, distro: &str) -> Result<String, String> {
    let rest = path.strip_prefix('/').ok_or_else(|| format!("not a full Linux path: {path}"))?;
    // Linux allows these in names. Windows shows such files under other names.
    if rest.contains(|c: char| c.is_control() || r#"\:*?"<>|"#.contains(c)) {
        return Err(format!("Windows cannot open {path}: its name has characters Windows does not allow."));
    }
    let backslashes = |path: &str| path.replace('/', "\\");
    if let Some(mounted) = rest.strip_prefix("mnt/") {
        let (drive, below) = mounted.split_once('/').unwrap_or((mounted, ""));
        if drive.len() == 1 && drive.as_bytes()[0].is_ascii_alphabetic() {
            return Ok(format!("{}:\\{}", drive.to_ascii_uppercase(), backslashes(below)));
        }
    }
    Ok(format!(r"\\wsl.localhost\{distro}\{}", backslashes(rest)))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn translates_picker_unc_forms() {
        for path in [r"\\wsl.localhost\Ubuntu\home\jorge\nubols-agent", r"\\?\UNC\wsl.localhost\Ubuntu\home\jorge\nubols-agent",
                     r"UNC/wsl.localhost/Ubuntu/home/jorge/nubols-agent", r"\\wsl$\Ubuntu\home\jorge\nubols-agent"] {
            assert_eq!(translate(path, "Ubuntu").unwrap(), "/home/jorge/nubols-agent");
        }
        assert_eq!(translate(r"\\?\UNC\WSL.LOCALHOST\ubuntu\home\a folder", "Ubuntu").unwrap(), "/home/a folder");
    }
    #[test] fn drive_paths_and_distro_roots() {
        assert_eq!(translate(r"\\?\C:\Users\Jorge\My Project", "Ubuntu").unwrap(), "/mnt/c/Users/Jorge/My Project");
        assert_eq!(translate(r"\\wsl.localhost\Ubuntu\", "Ubuntu").unwrap(), "/");
        assert!(translate(r"\\server\share\project", "Ubuntu").is_err());
    }
    #[test] fn linux_paths_open_in_windows_and_come_back() {
        for (linux, windows) in [("/home/jorge/my project/a.png", r"\\wsl.localhost\Ubuntu\home\jorge\my project\a.png"),
                                 ("/mnt/c/Users/Jorge/a.txt", r"C:\Users\Jorge\a.txt"), ("/mnt/data/x", r"\\wsl.localhost\Ubuntu\mnt\data\x")] {
            assert_eq!(to_windows(linux, "Ubuntu").unwrap(), windows);
            assert_eq!(translate(windows, "Ubuntu").unwrap(), linux);
        }
        assert!(to_windows("relative", "Ubuntu").is_err());
        assert!(to_windows("/home/a\" & calc", "Ubuntu").is_err() && to_windows("/home/a:b", "Ubuntu").is_err());
    }
    #[test] fn windows_itself_uses_plain_paths_and_no_distro_folders() {
        assert_eq!(native(r"\\?\C:\Users\Jorge\My Project").unwrap(), r"C:\Users\Jorge\My Project");
        assert_eq!(native(r"\\?\UNC\server\share\a").unwrap(), r"\\server\share\a");
        assert!(native(r"\\wsl.localhost\Ubuntu\home\jorge").unwrap_err().contains("Ubuntu"));
    }
    #[test] fn rejects_other_distros_instead_of_using_the_wrong_linux_files() {
        let error = translate(r"\\wsl.localhost\Ubuntu\home\jorge", "Nubols").unwrap_err();
        assert!(error.contains("Ubuntu") && error.contains("Nubols"));
    }
}
