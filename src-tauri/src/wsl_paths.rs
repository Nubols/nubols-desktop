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
#[cfg_attr(not(windows), allow(dead_code))]
fn distro_path(path: &str) -> Option<(&str, &str)> {
    let lower = path.to_ascii_lowercase();
    ["//wsl.localhost/", "//wsl$/"].iter().find(|prefix| lower.starts_with(**prefix)).map(|prefix| {
        let rest = &path[prefix.len()..];
        rest.split_once('/').unwrap_or((rest, ""))
    })
}
/// The path as Nubols on Windows itself names it. A session in a folder of a
/// distribution runs there: the runtime sees to it.
#[cfg_attr(not(windows), allow(dead_code))]
pub fn native(raw: &str) -> String {
    plain(raw).replace('/', "\\")
}
#[cfg_attr(not(windows), allow(dead_code))]
pub fn translate(raw: &str, distro: &str) -> Result<String, String> {
    let normalized = plain(raw);
    if let Some((owner, path)) = distro_path(&normalized) {
        if !owner.eq_ignore_ascii_case(distro) {
            return Err(format!("This folder is in {owner} (WSL), but every session runs in {distro}. In Settings → General, under Where sessions run, choose Match the folder or {owner}."));
        }
        return Ok(format!("/{}", path.trim_start_matches('/')));
    }
    let bytes = normalized.as_bytes();
    if bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && bytes[2] == b'/' {
        return Ok(format!("/mnt/{}/{}", (bytes[0] as char).to_ascii_lowercase(), &normalized[3..]));
    }
    Err(format!("cannot expose Windows path to WSL: {raw}"))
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
    #[test] fn windows_itself_uses_plain_paths() {
        assert_eq!(native(r"\\?\C:\Users\Jorge\My Project"), r"C:\Users\Jorge\My Project");
        assert_eq!(native(r"\\?\UNC\server\share\a"), r"\\server\share\a");
        assert_eq!(native(r"\\?\UNC\wsl.localhost\Ubuntu\home\jorge"), r"\\wsl.localhost\Ubuntu\home\jorge");
    }
    #[test] fn rejects_other_distros_instead_of_using_the_wrong_linux_files() {
        let error = translate(r"\\wsl.localhost\Ubuntu\home\jorge", "Nubols").unwrap_err();
        assert!(error.contains("Ubuntu") && error.contains("Nubols"));
    }
}
