/// Exit code returned by the desktop connector when another instance already
/// owns the single-instance lock. The KiCad plugin checks for this value.
pub const EXIT_ALREADY_RUNNING: i32 = 20;

const MUTEX_NAME: &str = "Local\\EZLCSC2KiCADDesktopConnector";

/// Acquires a process-lifetime single-instance lock.
///
/// Returns `false` if another connector instance is already running.
pub fn acquire() -> bool {
    platform_acquire()
}

#[cfg(windows)]
fn platform_acquire() -> bool {
    use windows::core::PCWSTR;
    use windows::Win32::Foundation::{CloseHandle, GetLastError, ERROR_ALREADY_EXISTS};
    use windows::Win32::System::Threading::CreateMutexW;

    let name: Vec<u16> = MUTEX_NAME.encode_utf16().chain(std::iter::once(0)).collect();
    unsafe {
        match CreateMutexW(None, false, PCWSTR(name.as_ptr())) {
            Ok(handle) => {
                let already_exists = GetLastError() == ERROR_ALREADY_EXISTS;
                if already_exists {
                    let _ = CloseHandle(handle);
                    false
                } else {
                    // The HANDLE is a plain value with no destructor; the
                    // named mutex remains alive until this process exits.
                    let _ = handle;
                    true
                }
            }
            Err(_) => {
                // If the mutex cannot be created, let the HTTP bind act as a
                // fallback duplicate guard instead of preventing startup.
                true
            }
        }
    }
}

#[cfg(unix)]
fn platform_acquire() -> bool {
    use std::fs::OpenOptions;
    use std::os::unix::io::AsRawFd;
    use std::path::PathBuf;

    let lock_path: PathBuf = std::env::temp_dir().join("ez-lcsc2kicad-connector.lock");
    let file = match OpenOptions::new()
        .create(true)
        .read(true)
        .write(true)
        .open(&lock_path)
    {
        Ok(file) => file,
        Err(_) => return true,
    };

    let result = unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) };
    if result == 0 {
        // Keep the file descriptor open (and locked) for the process lifetime.
        std::mem::forget(file);
        true
    } else {
        false
    }
}

#[cfg(not(any(windows, unix)))]
fn platform_acquire() -> bool {
    true
}
