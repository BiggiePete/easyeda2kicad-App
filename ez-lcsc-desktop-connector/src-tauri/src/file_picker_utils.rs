use std::path::PathBuf;

#[cfg(windows)]
pub fn select_folder() -> Option<PathBuf> {
    use windows::core::*;
    use windows::Win32::System::Com::*;
    use windows::Win32::UI::Shell::*;

    unsafe {
        // Initialize COM library
        CoInitializeEx(None, COINIT_APARTMENTTHREADED).unwrap();

        // Create FileOpenDialog instance
        let file_dialog: IFileOpenDialog =
            CoCreateInstance(&FileOpenDialog, None, CLSCTX_ALL).unwrap();

        // Configure dialog options
        let options = file_dialog.GetOptions().unwrap();
        file_dialog
            .SetOptions(options | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM)
            .unwrap();

        // Set the dialog title
        file_dialog.SetTitle(w!("Select a folder")).unwrap();

        // Show the dialog
        match file_dialog.Show(None) {
            Ok(_) => {
                // Get the selected item
                match file_dialog.GetResult() {
                    Ok(result) => {
                        let path = result.GetDisplayName(SIGDN_FILESYSPATH).unwrap();

                        // Convert wide string path to PathBuf
                        let path_str = path.to_string().unwrap();
                        Some(PathBuf::from(path_str))
                    }
                    Err(_) => return None, // Handle error if GetResult fails
                }
            }
            Err(_) => None, // User cancelled or error occurred
        }
    }
}

#[cfg(not(windows))]
pub fn select_folder() -> Option<PathBuf> {
    rfd::FileDialog::new()
        .set_title("Select a folder")
        .pick_folder()
}
