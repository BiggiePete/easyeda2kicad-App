use serde::{Deserialize, Serialize};
use std::error::Error;
use std::fs::{File, OpenOptions};
use std::io::{BufReader, BufWriter};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use uuid::Uuid;

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct Project {
    pub id: String,
    pub proj_name: String,
    pub dir: String,
}

static DB_PATH: OnceLock<PathBuf> = OnceLock::new();

fn db_path() -> &'static Path {
    DB_PATH
        .get()
        .map(|p| p.as_path())
        .unwrap_or_else(|| Path::new("db.csv"))
}

/// Picks the project database file to use.
///
/// The desktop connector can be started manually or launched from the KiCad
/// plugin (including from the PCM 3rdparty directory), so its working directory
/// is not a reliable place for user data. Use:
///   1. an explicit path (`--db-path` or `EZLCSC_DB_PATH`)
///   2. a shared per-user application data file
///
/// If the shared file does not exist yet, migrate a legacy `db.csv` from the
/// current directory / executable folder (older builds stored it there).
pub fn init_db_path(explicit: Option<PathBuf>) -> PathBuf {
    let path = if let Some(path) = explicit {
        path
    } else if let Ok(path) = std::env::var("EZLCSC_DB_PATH") {
        let path = PathBuf::from(path);
        if !path.as_os_str().is_empty() {
            path
        } else {
            shared_db_path()
        }
    } else {
        shared_db_path()
    };

    let _ = DB_PATH.set(path.clone());
    log::info!("Using project database at {}", path.display());
    path
}

fn shared_db_path() -> PathBuf {
    let target = default_app_data_db_path();
    if !target.exists() {
        migrate_legacy_db(&target);
    }
    target
}

fn default_app_data_db_path() -> PathBuf {
    #[cfg(windows)]
    {
        let base = std::env::var_os("APPDATA")
            .map(PathBuf::from)
            .or_else(|| std::env::var_os("LOCALAPPDATA").map(PathBuf::from))
            .unwrap_or_else(|| PathBuf::from("."));
        return base.join("EZ LCSC2KiCAD").join("db.csv");
    }

    #[cfg(target_os = "macos")]
    {
        let home = std::env::var_os("HOME")
            .map(PathBuf::from)
            .unwrap_or_else(|| PathBuf::from("."));
        return home
            .join("Library")
            .join("Application Support")
            .join("EZ LCSC2KiCAD")
            .join("db.csv");
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    {
        let base = std::env::var_os("XDG_DATA_HOME")
            .map(PathBuf::from)
            .or_else(|| {
                std::env::var_os("HOME").map(|home| PathBuf::from(home).join(".local").join("share"))
            })
            .unwrap_or_else(|| PathBuf::from("."));
        return base.join("EZ LCSC2KiCAD").join("db.csv");
    }
}

fn migrate_legacy_db(target: &Path) {
    let mut candidates: Vec<PathBuf> = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("db.csv"));
    }
    if let Ok(exe) = std::env::current_exe() {
        let mut dir = exe.parent();
        for _ in 0..4 {
            if let Some(current) = dir {
                candidates.push(current.join("db.csv"));
                dir = current.parent();
            } else {
                break;
            }
        }
    }

    for candidate in candidates {
        if candidate == target || !candidate.is_file() {
            continue;
        }
        if let Some(parent) = target.parent() {
            if let Err(error) = std::fs::create_dir_all(parent) {
                log::warn!(
                    "Could not create database directory {}: {}",
                    parent.display(),
                    error
                );
                return;
            }
        }
        match std::fs::copy(&candidate, target) {
            Ok(_) => {
                log::info!(
                    "Migrated existing project database {} to {}",
                    candidate.display(),
                    target.display()
                );
                return;
            }
            Err(error) => {
                log::warn!(
                    "Could not migrate project database {} to {}: {}",
                    candidate.display(),
                    target.display(),
                    error
                );
            }
        }
    }
}

// Helper function to check if a project name already exists
fn project_name_exists(proj_name: &str) -> Result<bool, Box<dyn Error>> {
    let records = get_all_records()?;
    Ok(records.iter().any(|project| project.proj_name == proj_name))
}

// Helper function to check if the file is empty
fn is_file_empty() -> bool {
    match File::open(db_path()) {
        Ok(file) => {
            let metadata = file
                .metadata()
                .unwrap_or_else(|_| panic!("Failed to get metadata for {}", db_path().display()));
            metadata.len() == 0
        }
        Err(_) => true, // File doesn't exist, consider it "empty"
    }
}

fn normalize_dir(dir: &str) -> String {
    let path = Path::new(dir);
    let normalized = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let text = normalized.to_string_lossy().replace('\\', "/");
    let trimmed = text.trim_end_matches('/').to_string();
    if cfg!(windows) {
        trimmed.to_lowercase()
    } else {
        trimmed
    }
}

/// Returns the project with the given directory, registering it if needed.
pub fn ensure_project(proj_name: &str, dir: &str) -> Result<Project, Box<dyn Error>> {
    let records = get_all_records()?;
    let target_dir = normalize_dir(dir);
    if let Some(existing) = records
        .iter()
        .find(|project| normalize_dir(&project.dir) == target_dir)
    {
        return Ok(existing.clone());
    }

    let folder_name = Path::new(dir)
        .file_name()
        .and_then(|name| name.to_str())
        .unwrap_or("KiCad Project");
    let base_name = match proj_name.trim() {
        "" => folder_name,
        name => name,
    };

    let mut candidate = base_name.to_string();
    let mut suffix = 2u32;
    while project_name_exists(&candidate)? {
        candidate = format!("{} ({})", base_name, suffix);
        suffix += 1;
    }

    let new_record = Project {
        id: Uuid::new_v4().to_string(),
        proj_name: candidate,
        dir: dir.to_string(),
    };
    add_record(&new_record)?;
    Ok(new_record)
}

pub fn edit_record(proj_name: &str, new_project_name: &str) -> Result<Project, Box<dyn Error>> {
    let mut records = get_all_records()?;
    let mut found = false;
    let mut edited_project = None;

    // Check if new project name already exists
    if project_name_exists(new_project_name)? {
        return Err(format!("Project with name '{}' already exists", new_project_name).into());
    }

    for project in records.iter_mut() {
        if project.proj_name == proj_name {
            project.proj_name = new_project_name.to_string();
            found = true;
            edited_project = Some(project.clone());
            break;
        }
    }

    if !found {
        return Err(format!("Project with name '{}' not found", proj_name).into());
    }

    // Write all records back to the file
    let file = OpenOptions::new()
        .write(true)
        .truncate(true)
        .open(db_path())?;
    let mut wtr = csv::Writer::from_writer(BufWriter::new(file));
    for record in records {
        wtr.serialize(record)?;
    }
    wtr.flush()?;

    Ok(edited_project.unwrap())
}

pub fn add_record(record: &Project) -> Result<(), Box<dyn Error>> {
    // Check if project with the same name already exists
    if project_name_exists(&record.proj_name)? {
        return Err(format!("Project with name '{}' already exists", record.proj_name).into());
    }

    if let Some(parent) = db_path().parent() {
        if !parent.as_os_str().is_empty() && !parent.exists() {
            std::fs::create_dir_all(parent)?;
        }
    }

    let file_exists = db_path().exists();
    let is_empty = is_file_empty();

    let file = OpenOptions::new()
        .write(true)
        .append(!is_empty) // Only append if the file is not empty
        .create(true)
        .open(db_path())?;

    let mut wtr = csv::WriterBuilder::new()
        .has_headers(file_exists && is_empty || !file_exists)
        .from_writer(file);

    wtr.serialize(record)?;
    wtr.flush()?;
    Ok(())
}

pub fn remove_record_by_id(record_id: String) -> Result<(), Box<dyn Error>> {
    if !db_path().exists() || is_file_empty() {
        return Ok(());
    }

    let file = OpenOptions::new().read(true).open(db_path())?;
    let mut rdr = csv::Reader::from_reader(BufReader::new(file));
    let records: Vec<Project> = rdr
        .deserialize()
        .filter_map(Result::ok)
        .filter(|rec: &Project| rec.id != record_id)
        .collect();

    let file = OpenOptions::new()
        .write(true)
        .truncate(true)
        .open(db_path())?;

    // If we have records to write, write them with headers
    if !records.is_empty() {
        let mut wtr = csv::Writer::from_writer(BufWriter::new(file));
        for record in records {
            wtr.serialize(record)?;
        }
        wtr.flush()?;
    }

    Ok(())
}

pub fn get_record_by_id(record_id: String) -> Result<Option<Project>, Box<dyn Error>> {
    if !db_path().exists() || is_file_empty() {
        return Ok(None);
    }

    let file = OpenOptions::new().read(true).open(db_path())?;
    let mut rdr = csv::Reader::from_reader(BufReader::new(file));
    for result in rdr.deserialize() {
        let record: Project = result?;
        if record.id == record_id {
            return Ok(Some(record));
        }
    }
    Ok(None)
}

pub fn get_all_records() -> Result<Vec<Project>, Box<dyn Error>> {
    // Handle the case when the file doesn't exist yet or is empty
    if !db_path().exists() || is_file_empty() {
        return Ok(Vec::new());
    }

    let file = File::open(db_path())?;
    let mut rdr = csv::Reader::from_reader(BufReader::new(file));
    let mut records = Vec::new();
    for result in rdr.deserialize() {
        let record: Project = result?;
        records.push(record);
    }
    Ok(records)
}

pub fn add_record_with_details(proj_name: &str, dir: &str) -> Result<(), Box<dyn Error>> {
    let new_record = Project {
        id: Uuid::new_v4().to_string(),
        proj_name: proj_name.to_string(),
        dir: dir.to_string(),
    };

    add_record(&new_record)
}
