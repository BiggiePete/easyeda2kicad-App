#!/usr/bin/env python3
"""KiCad 11 schematic plugin entrypoint for EZ LCSC2KiCAD.

KiCad launches this file as an external process with KICAD_API_SOCKET and
KICAD_API_TOKEN set. It asks KiCad which schematic is open, starts the desktop
connector if it is not already running, and registers the open project with it
so the Chrome extension can show it at the top of the LCSC project list.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

CONNECTOR_HOST = "127.0.0.1"
CONNECTOR_PORT = 3030
CONNECTOR_URL = f"http://{CONNECTOR_HOST}:{CONNECTOR_PORT}"
PLUGIN_DIR = Path(__file__).resolve().parent
ALREADY_RUNNING_EXIT_CODE = 20


def log(message: str) -> None:
    print(f"[EZ LCSC2KiCAD] {message}", flush=True)


# Local requests must not go through a system proxy.
_HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def request_json(
    method: str,
    path: str,
    body: Optional[Dict[str, Any]] = None,
    timeout: float = 5.0,
) -> Any:
    data = None
    headers = {}
    if body is not None:
        data = json.dumps(body).encode("utf-8")
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(
        f"{CONNECTOR_URL}{path}", data=data, headers=headers, method=method
    )
    with _HTTP.open(request, timeout=timeout) as response:
        raw = response.read()
        if not raw:
            return None
        return json.loads(raw.decode("utf-8"))


def connector_is_running() -> bool:
    try:
        request_json("GET", "/api/getHealth", timeout=1.0)
        return True
    except Exception:
        return False


def get_open_schematic() -> Optional[Dict[str, str]]:
    """Uses the KiCad IPC API to find the project of the open schematic."""
    from kipy import KiCad
    from kipy.proto.common.types import DocumentType

    kicad = KiCad(timeout_ms=5000)
    try:
        documents = kicad.get_open_documents(DocumentType.DOCTYPE_SCHEMATIC)
        if not documents:
            return None

        document = documents[0]
        project = document.project
        project_name = (project.name or "").strip()
        project_dir = (project.path or "").strip()

        if not project_name:
            project_name = Path(
                project_dir).name if project_dir else "KiCad Project"

        return {
            "name": project_name,
            "dir": project_dir,
        }
    finally:
        try:
            kicad.close()
        except Exception:
            pass


def candidate_executables() -> Tuple[list[Path], list[str]]:
    searched: list[str] = []
    candidates: list[Path] = []

    def add(path: Optional[str]) -> None:
        if not path:
            return
        candidate = Path(path).expanduser()
        searched.append(str(candidate))
        candidates.append(candidate)

    add(os.environ.get("EZLCSC_DESKTOP_EXE"))

    names = ["ezLCSC2KiCad.exe", "ez-lcsc-desktop-connector.exe",
             "ez-lcsc-desktop-connector"]
    repo_root = PLUGIN_DIR.parent
    # Bundled app shipped inside the KiCad PCM package.
    for name in names:
        add(str(PLUGIN_DIR / "app" / name))
        add(str(PLUGIN_DIR / "app" / "bin" / name))
    for root in (repo_root, PLUGIN_DIR):
        for name in names:
            for profile in ("release", "debug"):
                add(str(root / "ez-lcsc-desktop-connector" /
                    "src-tauri" / "target" / profile / name))

    local_app_data = os.environ.get("LOCALAPPDATA")
    program_files = os.environ.get("PROGRAMFILES")
    if local_app_data:
        for install_dir in (
            Path(local_app_data) / "Programs" / "ez-lcsc-desktop-connector",
            Path(local_app_data) / "ez-lcsc-desktop-connector",
        ):
            for name in names:
                add(str(install_dir / name))
    if program_files:
        for install_dir in (Path(program_files) / "ez-lcsc-desktop-connector",):
            for name in names:
                add(str(install_dir / name))

    # Common Unix install locations / names for development builds.
    for name in names:
        add(str(repo_root / "ez-lcsc-desktop-connector" /
            "src-tauri" / "target" / "release" / name))

    return candidates, searched


def find_connector_executable() -> Tuple[Optional[Path], list[str]]:
    candidates, searched = candidate_executables()
    for candidate in candidates:
        if candidate.is_file():
            return candidate, searched
    return None, searched


def ensure_user_extension_dir() -> Optional[Path]:
    """Copies the bundled Chrome extension to a stable per-user folder.

    Chrome cannot be made to load an unpacked extension without a one-time
    confirmation, but keeping a stable copy means PCM updates do not change
    the folder the user selected in chrome://extensions.
    """
    bundled = PLUGIN_DIR / "chrome-extension"
    if not (bundled / "manifest.json").is_file():
        return None

    if os.name == "nt":
        base = Path(os.environ.get("LOCALAPPDATA")
                    or Path.home() / "AppData" / "Local")
    elif sys.platform == "darwin":
        base = Path.home() / "Library" / "Application Support"
    else:
        base = Path(os.environ.get("XDG_DATA_HOME")
                    or Path.home() / ".local" / "share")

    destination = base / "EZ LCSC2KiCAD" / "chrome-extension"
    destination.mkdir(parents=True, exist_ok=True)

    for source in bundled.rglob("*"):
        if not source.is_file():
            continue
        relative = source.relative_to(bundled)
        target = destination / relative
        try:
            if (
                target.is_file()
                and target.stat().st_size == source.stat().st_size
                and target.stat().st_mtime >= source.stat().st_mtime
            ):
                continue
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source, target)
        except OSError:
            return destination
    return destination


def launch_connector(
    executable: Path, project: Dict[str, str], kicad_pid: int
) -> subprocess.Popen:
    kwargs: Dict[str, Any] = {}
    if os.name == "nt":
        # DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP
        kwargs["creationflags"] = 0x00000008 | 0x00000200
    else:
        kwargs["start_new_session"] = True

    return subprocess.Popen(
        [
            str(executable),
            "--kicad-pid",
            str(kicad_pid),
            "--project-name",
            project["name"],
            "--project-dir",
            project["dir"],
        ],
        cwd=str(executable.parent),
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        close_fds=True,
        **kwargs,
    )


def wait_for_connector(timeout_seconds: float = 15.0) -> bool:
    deadline = time.monotonic() + timeout_seconds
    while time.monotonic() < deadline:
        if connector_is_running():
            return True
        time.sleep(0.25)
    return False


def _process_table() -> Dict[int, Tuple[int, str]]:
    """Returns {pid: (parent_pid, executable_name)} for the current machine."""
    table: Dict[int, Tuple[int, str]] = {}
    if os.name == "nt":
        try:
            import ctypes
            from ctypes import wintypes

            class PROCESSENTRY32W(ctypes.Structure):
                _fields_ = [
                    ("dwSize", wintypes.DWORD),
                    ("cntUsage", wintypes.DWORD),
                    ("th32ProcessID", wintypes.DWORD),
                    ("th32DefaultHeapID", ctypes.c_void_p),
                    ("th32ModuleID", wintypes.DWORD),
                    ("cntThreads", wintypes.DWORD),
                    ("th32ParentProcessID", wintypes.DWORD),
                    ("pcPriClassBase", ctypes.c_long),
                    ("dwFlags", wintypes.DWORD),
                    ("szExeFile", wintypes.WCHAR * 260),
                ]

            kernel32 = ctypes.windll.kernel32
            kernel32.CreateToolhelp32Snapshot.restype = wintypes.HANDLE
            snapshot = kernel32.CreateToolhelp32Snapshot(0x00000002, 0)
            if not snapshot or snapshot == wintypes.HANDLE(-1).value:
                return table
            try:
                entry = PROCESSENTRY32W()
                entry.dwSize = ctypes.sizeof(PROCESSENTRY32W)
                ok = kernel32.Process32FirstW(snapshot, ctypes.byref(entry))
                while ok:
                    table[int(entry.th32ProcessID)] = (
                        int(entry.th32ParentProcessID),
                        str(entry.szExeFile),
                    )
                    ok = kernel32.Process32NextW(snapshot, ctypes.byref(entry))
            finally:
                kernel32.CloseHandle(snapshot)
        except Exception:
            return table
        return table

    proc_root = Path("/proc")
    if proc_root.is_dir():
        for entry in proc_root.iterdir():
            if not entry.name.isdigit():
                continue
            try:
                stat = (entry / "stat").read_text(encoding="utf-8",
                                                  errors="replace")
                open_paren = stat.find("(")
                close_paren = stat.rfind(")")
                if open_paren < 0 or close_paren < 0:
                    continue
                name = stat[open_paren + 1: close_paren]
                fields = stat[close_paren + 2:].split()
                if fields:
                    table[int(entry.name)] = (int(fields[1]), name)
            except (OSError, IndexError, ValueError):
                continue
        return table

    # macOS and other Unixes where /proc is not available.
    try:
        output = subprocess.check_output(
            ["ps", "-axo", "pid=,ppid=,comm="], text=True, timeout=2
        )
        for line in output.splitlines():
            parts = line.strip().split(None, 2)
            if len(parts) == 3:
                table[int(parts[0])] = (int(parts[1]), parts[2])
    except Exception:
        pass
    return table


def find_kicad_pid() -> int:
    """Finds the KiCad GUI process above the plugin (venv launchers add layers)."""
    override = os.environ.get("EZLCSC_KICAD_PID", "").strip()
    if override.isdigit():
        return int(override)

    table = _process_table()
    current = os.getpid()
    seen: set[int] = set()
    kicad_names = {"kicad", "kicad.exe", "kicad-bin"}

    for _ in range(64):
        if current in seen or current not in table:
            break
        seen.add(current)
        parent, _ = table[current]
        if parent == 0 or parent in seen:
            break
        parent_info = table.get(parent)
        if parent_info:
            parent_name = os.path.basename(
                parent_info[1].replace("\\", "/")).lower()
            if parent_name in kicad_names:
                return parent
            if parent_name.startswith("kicad-cli"):
                return parent
        current = parent

    return os.getppid()


def activate_project(project: Dict[str, str], kicad_pid: int) -> Dict[str, Any]:
    response = request_json(
        "POST",
        "/api/kicad/register",
        {
            "project_name": project["name"],
            "project_dir": project["dir"],
            "kicad_pid": kicad_pid,
        },
        timeout=10.0,
    )
    return response or {}


def get_active_projects() -> list[Dict[str, Any]]:
    response = request_json("GET", "/api/getActiveProjects", timeout=5.0)
    if isinstance(response, dict) and isinstance(response.get("message"), list):
        return response["message"]
    return []


def normalized_dir(path: str) -> str:
    try:
        return os.path.normcase(str(Path(path).resolve()))
    except Exception:
        return os.path.normcase(path)


def find_online_project(project: Dict[str, str]) -> Optional[Dict[str, Any]]:
    target = normalized_dir(project["dir"])
    for active in get_active_projects():
        if not isinstance(active, dict):
            continue
        if normalized_dir(str(active.get("dir", ""))) == target:
            return active
    return None


def register_additional_project(project: Dict[str, str], kicad_pid: int) -> bool:
    """Runs the helper script used when the connector is already running."""
    script = PLUGIN_DIR / "register_kicad_project.py"
    if script.is_file():
        try:
            result = subprocess.run(
                [
                    sys.executable,
                    str(script),
                    "--project-name",
                    project["name"],
                    "--project-dir",
                    project["dir"],
                    "--kicad-pid",
                    str(kicad_pid),
                ],
                capture_output=True,
                text=True,
                timeout=20,
            )
        except Exception as error:
            log(f"Could not run {script.name}: {error}")
            return False
        for line in (result.stdout or "").splitlines():
            print(line, flush=True)
        for line in (result.stderr or "").splitlines():
            print(line, file=sys.stderr, flush=True)
        return result.returncode == 0

    # Fallback if the helper file was stripped from the installation.
    try:
        response = activate_project(project, kicad_pid)
        active = response.get("message") if isinstance(
            response, dict) else None
        return isinstance(active, dict) and bool(active.get("id"))
    except Exception as error:
        log(f"Could not register with the running desktop connector: {error}")
        return False


def main() -> int:
    try:
        project = get_open_schematic()
    except ImportError as error:
        log(
            f"kicad-python is not available in this plugin environment: {error}")
        return 1
    except Exception as error:
        log(f"Could not talk to KiCad: {error}")
        return 1

    if not project or not project.get("dir"):
        log("No saved schematic is open. Open a schematic and try again.")
        return 1

    project_dir = Path(project["dir"])
    if not project_dir.is_dir():
        log(f"The open project directory does not exist: {project_dir}")
        return 1

    kicad_pid = find_kicad_pid()
    if kicad_pid <= 0:
        log("Could not determine the KiCad process id.")
        return 1

    executable, searched = find_connector_executable()
    connector_process: Optional[subprocess.Popen] = None
    already_running = False
    started = False

    if executable is None:
        if connector_is_running():
            already_running = True
            log("Desktop connector is already running; registering this KiCad project.")
        else:
            log("Could not find the EZ LCSC desktop connector executable.")
            log("Build it (npm run tauri build) or set EZLCSC_DESKTOP_EXE to its full path.")
            log("Searched: " + "; ".join(searched[:6]))
            return 1
    else:
        log(f"Starting desktop connector: {executable}")
        try:
            connector_process = launch_connector(
                executable, project, kicad_pid)
        except Exception as error:
            log(f"Failed to start the desktop connector: {error}")
            return 1

        # The connector checks its single-instance lock before initializing the
        # UI/HTTP server and exits with ALREADY_RUNNING_EXIT_CODE if another
        # instance is already active. Give it a short grace period to exit
        # before treating an existing healthy server as our new instance.
        launch_started = time.monotonic()
        deadline = launch_started + 2.5
        while time.monotonic() < deadline:
            exit_code = connector_process.poll()
            if exit_code is not None:
                if exit_code == ALREADY_RUNNING_EXIT_CODE:
                    already_running = True
                    log(
                        "Desktop connector reported it is already running; "
                        "registering this additional KiCad project."
                    )
                else:
                    log(
                        f"Desktop connector exited during startup with code {exit_code}.")
                    if connector_is_running():
                        already_running = True
                    else:
                        return 1
                break
            if (
                time.monotonic() - launch_started >= 0.75
                and connector_is_running()
            ):
                started = True
                break
            time.sleep(0.05)

        if not already_running and not started:
            if connector_is_running():
                started = True
            elif not wait_for_connector():
                log("The desktop connector did not start responding on localhost:3030.")
                return 1
            else:
                started = True

    if already_running:
        if not register_additional_project(project, kicad_pid):
            return 1
    else:
        # Startup arguments register the first project; verify and fall back to
        # the registration request if needed.
        try:
            online = find_online_project(project) is not None
        except Exception as error:
            log(f"Could not verify the online project: {error}")
            online = False
        if not online and not register_additional_project(project, kicad_pid):
            return 1

    try:
        active = find_online_project(project)
    except Exception:
        active = None
    active = active or {"proj_name": project["name"], "dir": project["dir"]}

    log(
        f"Connected project '{active.get('proj_name', project['name'])}' at {active.get('dir', project['dir'])}")
    extension_dir = ensure_user_extension_dir()
    if extension_dir:
        log(f"Chrome extension files ready at {extension_dir}")
        log(
            "To use the Chrome extension: open chrome://extensions in Chrome, "
            "enable Developer mode, click 'Load unpacked', and use the directory above."
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
