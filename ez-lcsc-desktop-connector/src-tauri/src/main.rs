// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
extern crate pretty_env_logger;
#[macro_use]
extern crate log;

use axum::extract::{Json as AxumJson, State as AxumState};
use axum::http::StatusCode;
use axum::{
    http::Method,
    routing::{get, post},
    Json, Router,
};
use db::Project;
use easyeda2kicad_rs::import_component;
use file_picker_utils::select_folder;
use kicad::ActiveProjectInfo;
use serde::{Deserialize, Serialize};
use std::net::SocketAddr;
#[cfg(windows)]
use std::os::windows::process::CommandExt;
use std::path::{Path, PathBuf};
#[cfg(windows)]
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{
    CustomMenuItem, Manager, SystemTray, SystemTrayEvent, SystemTrayMenu, SystemTrayMenuItem,
    WindowEvent, Wry,
};

use tower_http::cors::{Any, CorsLayer};
mod db;
mod file_picker_utils;
#[cfg(windows)]
use crate::kicad_file_fix::KiCadSymbolFixer;
mod kicad;
mod kicad_file_fix;
use notify_rust::Notification;
use tauri_plugin_autostart::MacosLauncher;

#[derive(Serialize, Deserialize)]
struct Response {
    message: String,
}

#[derive(Serialize, Deserialize)]
struct ProjectResponse {
    message: Vec<Project>,
}

#[derive(Serialize, Deserialize)]
struct ActiveProjectResponse {
    message: Option<ActiveProjectInfo>,
}

#[derive(Serialize, Deserialize)]
struct AddProjectResponse {
    success: bool,
    message: String,
}

struct AppState {
    app_handle: Mutex<Option<tauri::AppHandle<Wry>>>,
    active_project: Mutex<Option<ActiveProjectInfo>>,
    kicad_pid: Mutex<Option<u32>>,
    quitting: AtomicBool,
}

impl Default for AppState {
    fn default() -> Self {
        Self {
            app_handle: Mutex::new(None),
            active_project: Mutex::new(None),
            kicad_pid: Mutex::new(None),
            quitting: AtomicBool::new(false),
        }
    }
}

#[derive(Default)]
struct CliArgs {
    kicad_pid: Option<u32>,
    db_path: Option<PathBuf>,
}

fn parse_cli_args() -> CliArgs {
    let mut parsed = CliArgs::default();
    let args: Vec<String> = std::env::args().collect();
    let mut index = 1;
    while index < args.len() {
        match args[index].as_str() {
            "--kicad-pid" => {
                if let Some(value) = args.get(index + 1) {
                    parsed.kicad_pid = value.parse::<u32>().ok();
                    index += 1;
                }
            }
            "--db-path" => {
                if let Some(value) = args.get(index + 1) {
                    parsed.db_path = Some(PathBuf::from(value));
                    index += 1;
                }
            }
            _ => {}
        }
        index += 1;
    }
    parsed
}

// Define the data structure for the incoming POST request
#[derive(Deserialize)]
struct Add2ProjectRequest {
    id: String,
    c: String,
}

#[derive(Deserialize)]
struct RemoveProjectRequest {
    id: String,
}

#[derive(Deserialize)]
struct ActivateKicadRequest {
    project_name: String,
    project_dir: String,
    kicad_pid: Option<u32>,
}

async fn get_health() -> Json<Response> {
    Json(Response {
        message: "Hello from EZ LCSC Handler".to_string(),
    })
}

async fn get_project_list() -> Json<ProjectResponse> {
    info!("Query for Projects!");
    let projs = db::get_all_records().unwrap_or(Vec::default());
    Json(ProjectResponse { message: projs })
}

async fn get_active_project(
    AxumState(state): AxumState<Arc<AppState>>,
) -> Json<ActiveProjectResponse> {
    let active = state.active_project.lock().unwrap().clone();
    let active = active.map(|mut project| {
        project.parts = kicad::scan_imported_parts(&project.dir);
        project
    });
    Json(ActiveProjectResponse { message: active })
}

async fn activate_kicad_project(
    AxumState(state): AxumState<Arc<AppState>>,
    AxumJson(payload): AxumJson<ActivateKicadRequest>,
) -> Result<Json<ActiveProjectResponse>, (StatusCode, Json<Response>)> {
    let dir = payload.project_dir.trim().to_string();
    if dir.is_empty() {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(Response {
                message: "project_dir is required".to_string(),
            }),
        ));
    }
    if !Path::new(&dir).is_dir() {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(Response {
                message: format!("Project directory does not exist: {}", dir),
            }),
        ));
    }

    let project = db::ensure_project(&payload.project_name, &dir).map_err(|err| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(Response {
                message: format!("Failed to register project: {}", err),
            }),
        )
    })?;

    let active = ActiveProjectInfo {
        id: project.id,
        proj_name: project.proj_name,
        dir: project.dir,
        parts: kicad::scan_imported_parts(&dir),
    };

    *state.active_project.lock().unwrap() = Some(active.clone());
    if let Some(pid) = payload.kicad_pid {
        if pid > 0 {
            *state.kicad_pid.lock().unwrap() = Some(pid);
        }
    }

    info!(
        "KiCad schematic active project: {} ({})",
        active.proj_name, active.dir
    );
    show_main_window(&state);

    Ok(Json(ActiveProjectResponse {
        message: Some(active),
    }))
}

async fn deactivate_kicad_project(
    AxumState(state): AxumState<Arc<AppState>>,
) -> Json<ActiveProjectResponse> {
    *state.active_project.lock().unwrap() = None;
    info!("KiCad schematic disconnected; active project cleared");
    Json(ActiveProjectResponse { message: None })
}

async fn get_create_project() -> Json<ProjectResponse> {
    info!("Creating a Project");
    let Some(path) = select_folder() else {
        info!("Folder selection cancelled");
        return Json(ProjectResponse {
            message: db::get_all_records().unwrap_or_default(),
        });
    };
    let full_path = path.as_os_str().to_str().unwrap().to_string();

    let folder_name = std::path::Path::new(&full_path)
        .file_name()
        .unwrap()
        .to_str()
        .unwrap()
        .to_string();
    let _ = db::add_record_with_details(&folder_name, &full_path);
    let projs = db::get_all_records().unwrap_or_default();
    Json(ProjectResponse { message: projs })
}

async fn add_2_project(
    AxumJson(payload): AxumJson<Add2ProjectRequest>,
) -> Json<AddProjectResponse> {
    info!("Received POST request with CODE: {}", &payload.c);
    let project = match db::get_record_by_id(payload.id) {
        Ok(Some(project)) => project,
        _ => {
            return Json(AddProjectResponse {
                success: false,
                message: "Project not found in the desktop connector.".to_string(),
            });
        }
    };

    let out = generate_lib_files_at_dir(&payload.c, &project.dir).await;
    match out {
        true => {
            notify_complete(
                "Part Added To Project".to_string(),
                format!(
                    "Part: {}\nProject: {}\nLocation: {}",
                    payload.c, project.proj_name, project.dir
                ),
            );
            Json(AddProjectResponse {
                success: true,
                message: format!("{} added to {}", payload.c, project.proj_name),
            })
        }
        false => {
            notify_complete(
                "Part Failed".to_string(),
                format!(
                    "Part: {} Failed\nPlease check LCSC or JLC Parts for an EASY EDA footprint, parts without footprints cannot be added!",
                    payload.c
                ),
            );
            Json(AddProjectResponse {
                success: false,
                message: format!(
                    "Could not import {}. Check that the part has an EasyEDA footprint.",
                    payload.c
                ),
            })
        }
    }
}

async fn remove_project(
    AxumJson(payload): AxumJson<RemoveProjectRequest>,
) -> Json<Response> {
    info!("Removing Project with ID {}", &payload.id);
    let _ = db::remove_record_by_id(payload.id);
    Json(Response {
        message: "record removed".to_string(),
    })
}

#[cfg(windows)]
fn generate_library_files_at_dir(
    lcsc_code: &String,
    build_dir: &String,
) -> std::option::Option<i32> {
    info!("Generating project output");
    const CREATE_NO_WINDOW: u32 = 0x08000000;
    let output = Command::new("easyeda2kicad.exe")
        .arg("--lcsc_id")
        .arg(lcsc_code)
        .arg("--full")
        .arg("--output")
        .arg(format!("{}/lib", build_dir.replace("\\", "/")))
        .arg("--overwrite")
        .creation_flags(CREATE_NO_WINDOW)
        .output()
        .expect("command failed to start");

    info!("stdout: {}", String::from_utf8_lossy(&output.stdout));

    let exit_code = output.status.code();

    let lib_dir = format!("{}", build_dir.replace("\\", "/"));
    let fixer = KiCadSymbolFixer::new().with_verbose();

    match fixer.fix_directory(&lib_dir) {
        Ok((processed, fixed)) => {
            if processed > 0 {
                info!(
                    "KiCad Symbol Fixer: Processed {} files, fixed {} files",
                    processed, fixed
                );
            }
        }
        Err(e) => {
            error!("Error running KiCad symbol fixer: {}", e);
        }
    }

    exit_code
}

async fn generate_lib_files_at_dir(lcsc_code: &String, proj_dir: &String) -> bool {
    info!("Generating project output");
    match import_component(lcsc_code, Path::new(proj_dir)).await {
        Ok(_) => {
            info!("Successfully generated library files");
            true
        }
        Err(e) => {
            error!("Failed to generate library files: {}", e);
            false
        }
    }
}

fn show_main_window(state: &Arc<AppState>) {
    let handle = state.app_handle.lock().unwrap().clone();
    if let Some(handle) = handle {
        if let Some(window) = handle.get_window("main") {
            let _ = window.show();
            let _ = window.unminimize();
            let _ = window.set_focus();
        }
    }
}

#[tokio::main]
async fn main() {
    pretty_env_logger::init();
    let cli = parse_cli_args();
    db::init_db_path(cli.db_path.clone());
    let state = Arc::new(AppState::default());
    if let Some(pid) = cli.kicad_pid {
        *state.kicad_pid.lock().unwrap() = Some(pid);
        info!("Desktop connector tied to KiCad process {}", pid);
    }

    // system tray stuff

    let quit = CustomMenuItem::new("quit".to_string(), "Quit");
    let hide = CustomMenuItem::new("hide".to_string(), "Hide");
    let tray_menu = SystemTrayMenu::new()
        .add_item(quit)
        .add_native_item(SystemTrayMenuItem::Separator)
        .add_item(hide);

    let tray = SystemTray::new().with_menu(tray_menu);

    let setup_state = state.clone();
    tauri::Builder::default()
        .manage(state.clone())
        .system_tray(tray)
        .plugin(tauri_plugin_autostart::init(
            MacosLauncher::LaunchAgent,
            Some(vec![""]), /* arbitrary number of args to pass to your app */
        ))
        .setup(move |app| {
            let app_handle = app.handle();
            *setup_state.app_handle.lock().unwrap() = Some(app_handle.clone());

            // Keep the connector alive in the tray while KiCad is running;
            // closing the window only hides it.
            if let Some(window) = app.get_window("main") {
                let close_handle = app_handle.clone();
                window.on_window_event(move |event| {
                    if let WindowEvent::CloseRequested { api, .. } = event {
                        let state = close_handle.state::<Arc<AppState>>();
                        if state.kicad_pid.lock().unwrap().is_some()
                            && !state.quitting.load(Ordering::SeqCst)
                        {
                            api.prevent_close();
                            if let Some(window) = close_handle.get_window("main") {
                                let _ = window.hide();
                            }
                        }
                    }
                });
            }

            let http_state = setup_state.clone();
            let cors = CorsLayer::new()
                .allow_origin(Any)
                .allow_methods([Method::GET, Method::POST])
                .allow_headers(tower_http::cors::Any);

            let router = Router::new()
                .route("/api/getHealth", get(get_health))
                .route("/api/getProjectList", get(get_project_list))
                .route("/api/getActiveProject", get(get_active_project))
                .route("/api/addTOProject", post(add_2_project))
                .route("/api/createNewProject", get(get_create_project))
                .route("/api/removeProject", post(remove_project))
                .route("/api/kicad/activate", post(activate_kicad_project))
                .route("/api/kicad/deactivate", post(deactivate_kicad_project))
                .with_state(http_state)
                .layer(cors);

            tauri::async_runtime::spawn(async move {
                let addr = SocketAddr::from(([127, 0, 0, 1], 3030));
                info!("HTTP server running on http://{}", addr);

                axum::Server::bind(&addr)
                    .serve(router.into_make_service())
                    .await
                    .unwrap();
            });

            // Tie the connector's lifetime to the KiCad process that launched it.
            let monitor_state = setup_state.clone();
            let monitor_handle = app_handle.clone();
            tauri::async_runtime::spawn(async move {
                loop {
                    tokio::time::sleep(Duration::from_millis(1000)).await;
                    let pid = *monitor_state.kicad_pid.lock().unwrap();
                    if let Some(pid) = pid {
                        if !kicad::process_alive(pid) {
                            info!("KiCad process {} exited; closing desktop connector", pid);
                            *monitor_state.active_project.lock().unwrap() = None;
                            monitor_handle.exit(0);
                            break;
                        }
                    }
                }
            });

            Ok(())
        })
        .on_system_tray_event(|app, event| match event {
            SystemTrayEvent::MenuItemClick { id, .. } => {
                let item_handle = app.tray_handle().get_item(&id);
                match id.as_str() {
                    "hide" => {
                        if let Some(window) = app.get_window("main") {
                            if window.is_visible().unwrap_or(false) {
                                let _ = window.hide();
                                let _ = item_handle.set_title("Show");
                            } else {
                                let _ = window.show();
                                let _ = window.set_focus();
                                let _ = item_handle.set_title("Hide");
                            }
                        }
                    }
                    "quit" => {
                        let state = app.state::<Arc<AppState>>();
                        state.quitting.store(true, Ordering::SeqCst);
                        app.exit(0);
                    }
                    _ => {}
                }
            }
            _ => {}
        })
        .invoke_handler(tauri::generate_handler![
            get_projects_invoke,
            delete_project_invoke,
            add_project_invoke,
            add_part_by_lcsc_invoke,
            open_build_dir_invoke,
            edit_project_invoke,
            get_active_project_invoke
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

#[tauri::command]
fn get_active_project_invoke(
    state: tauri::State<'_, Arc<AppState>>,
) -> Option<ActiveProjectInfo> {
    let active = state.active_project.lock().unwrap().clone()?;
    let mut refreshed = active;
    refreshed.parts = kicad::scan_imported_parts(&refreshed.dir);
    Some(refreshed)
}

#[tauri::command]
fn edit_project_invoke(original: String, new: String) -> Project {
    db::edit_record(&original, &new).expect("Project not found!")
}

#[tauri::command]
fn get_projects_invoke() -> Vec<Project> {
    db::get_all_records().unwrap_or(Vec::default())
}

#[tauri::command]
fn open_build_dir_invoke(dir: String) {
    let _ = opener::open(dir);
}

#[tauri::command]
fn delete_project_invoke(id: String) {
    info!("removing {}", id);
    let _ = db::remove_record_by_id(id);
}

#[tauri::command]
fn add_project_invoke() -> Vec<Project> {
    let full_path = select_folder();

    // check to make sure that full_path is not none, then pass it along
    if full_path.is_none() {
        info!("No folder selected, returning empty project list.");
        return db::get_all_records().unwrap_or_default();
    }
    let full_path = full_path.unwrap().as_os_str().to_str().unwrap().to_string();

    let folder_name = std::path::Path::new(&full_path)
        .file_name()
        .unwrap()
        .to_str()
        .unwrap()
        .to_string();
    let _ = db::add_record_with_details(&folder_name, &full_path);
    db::get_all_records().unwrap_or(Vec::default())
}

#[tauri::command]
async fn add_part_by_lcsc_invoke(id: String, c: String) -> bool {
    let proj = db::get_record_by_id(id).unwrap().unwrap();
    let out = generate_lib_files_at_dir(&c, &proj.dir).await;
    match out {
        true => {
            notify_complete(
                "Part Added To Project".to_string(),
                format!(
                    "Part: {}\nProject: {}\nLocation: {}",
                    c, proj.proj_name, proj.dir
                ),
            );
        }
        false => {
            notify_complete(
                "Part Failed".to_string(),
                format!(
                    "Part: {} Failed\nPlease check LCSC or JLC Parts for an EASY EDA footprint, parts without footprints cannot be added!",
                    c
                ),
            );
        }
    }
    out
}

fn notify_complete(title: String, body: String) {
    let _notification = Notification::new()
        .summary(&title)
        .body(&body)
        .appname("EZ LCSC2KICAD")
        .show();
}
