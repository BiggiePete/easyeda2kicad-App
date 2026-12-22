use regex::Regex;
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::Path;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ImportedPart {
    pub name: String,
    pub lcsc_code: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ActiveProjectInfo {
    pub id: String,
    pub proj_name: String,
    pub dir: String,
    #[serde(default)]
    pub parts: Vec<ImportedPart>,
}

/// Reads the symbols that have been imported into a project's local library.
///
/// The Rust importer writes `symbols/lib.kicad_sym`; older imports used
/// `lib.kicad_sym` in the project root. Both are checked.
pub fn scan_imported_parts(project_dir: &str) -> Vec<ImportedPart> {
    let root = Path::new(project_dir);
    let candidates = [
        root.join("symbols").join("lib.kicad_sym"),
        root.join("lib.kicad_sym"),
    ];

    for path in candidates {
        if !path.is_file() {
            continue;
        }
        if let Ok(content) = fs::read_to_string(&path) {
            let parts = parse_symbol_library(&content);
            if !parts.is_empty() {
                return parts;
            }
        }
    }

    Vec::new()
}

fn parse_symbol_decl(bytes: &[u8], open_paren: usize) -> Option<String> {
    let mut index = open_paren + 1;
    while index < bytes.len() && bytes[index].is_ascii_whitespace() {
        index += 1;
    }
    if !bytes[index..].starts_with(b"symbol") {
        return None;
    }
    index += "symbol".len();
    if index >= bytes.len() || !bytes[index].is_ascii_whitespace() {
        return None;
    }
    while index < bytes.len() && bytes[index].is_ascii_whitespace() {
        index += 1;
    }
    if index >= bytes.len() || bytes[index] != b'"' {
        return None;
    }
    index += 1;
    let mut name = String::new();
    let mut escaped = false;
    while index < bytes.len() {
        let byte = bytes[index];
        index += 1;
        if escaped {
            name.push(byte as char);
            escaped = false;
        } else if byte == b'\\' {
            escaped = true;
        } else if byte == b'"' {
            return Some(name);
        } else {
            name.push(byte as char);
        }
    }
    None
}

fn parse_symbol_library(content: &str) -> Vec<ImportedPart> {
    let lcsc_re = Regex::new(r#"(?s)"LCSC Part"\s+"(C\d+)""#).expect("valid regex");
    let mut parts = Vec::new();
    let bytes = content.as_bytes();
    let mut index = 0usize;
    let mut depth = 0i32;
    let mut in_string = false;
    let mut escaped = false;
    let mut current_name: Option<String> = None;
    let mut current_start = 0usize;

    while index < bytes.len() {
        let byte = bytes[index];
        if in_string {
            if escaped {
                escaped = false;
            } else if byte == b'\\' {
                escaped = true;
            } else if byte == b'"' {
                in_string = false;
            }
            index += 1;
            continue;
        }

        match byte {
            b'"' => {
                in_string = true;
                index += 1;
            }
            b'(' => {
                if depth == 1 {
                    if let Some(name) = parse_symbol_decl(bytes, index) {
                        current_name = Some(name);
                        current_start = index;
                    }
                }
                depth += 1;
                index += 1;
            }
            b')' => {
                depth -= 1;
                if depth == 1 {
                    if let Some(name) = current_name.take() {
                        let block = &content[current_start..=index];
                        let lcsc_code = lcsc_re
                            .captures(block)
                            .and_then(|caps| caps.get(1))
                            .map(|m| m.as_str().to_string());
                        parts.push(ImportedPart { name, lcsc_code });
                    }
                }
                index += 1;
            }
            _ => index += 1,
        }
    }
    parts
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_legacy_indented_symbol_library() {
        let content = r#"(kicad_symbol_lib
  (version 20211014)
  (symbol "ICM-42688-P"
    (property "LCSC Part" "C1850418")
    (symbol "ICM-42688-P_0_1" (pin))))
"#;
        let parts = parse_symbol_library(content);
        assert_eq!(parts.len(), 1);
        assert_eq!(parts[0].name, "ICM-42688-P");
        assert_eq!(parts[0].lcsc_code.as_deref(), Some("C1850418"));
    }

    #[test]
    fn parses_rust_writer_symbol_library() {
        let content = r#"(kicad_symbol_lib (version 20211014) (generator easyeda2kicad_rs)
(symbol "LED-RED" (in_bom yes) (on_board yes)
  (property "LCSC Part" "C123456" (id 4) (at 0 0 0) (effects (font (size 1.27 1.27)) hide))
  (symbol "LED-RED_1_1"
    (rectangle (start 0 0) (end 1 1))))
(symbol "RES-10K" (in_bom yes) (on_board yes)
  (property "LCSC Part" "C654321" (id 4) (at 0 0 0) (effects (font (size 1.27 1.27)) hide))
  (symbol "RES-10K_1_1" (pin)))
)"#;
        let parts = parse_symbol_library(content);
        assert_eq!(parts.len(), 2);
        assert_eq!(parts[0].name, "LED-RED");
        assert_eq!(parts[0].lcsc_code.as_deref(), Some("C123456"));
        assert_eq!(parts[1].name, "RES-10K");
        assert_eq!(parts[1].lcsc_code.as_deref(), Some("C654321"));
    }
}

#[cfg(windows)]
pub fn process_alive(pid: u32) -> bool {
    use windows::Win32::Foundation::{CloseHandle, STILL_ACTIVE};
    use windows::Win32::System::Threading::{
        GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };

    unsafe {
        match OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) {
            Ok(handle) => {
                let mut exit_code: u32 = 0;
                let ok = GetExitCodeProcess(handle, &mut exit_code).as_bool();
                let _ = CloseHandle(handle);
                ok && exit_code as i32 == STILL_ACTIVE.0
            }
            Err(_) => false,
        }
    }
}

#[cfg(unix)]
pub fn process_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    let result = unsafe { libc::kill(pid as i32, 0) };
    if result == 0 {
        return true;
    }
    std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
}

#[cfg(not(any(windows, unix)))]
pub fn process_alive(_pid: u32) -> bool {
    true
}
