#!/usr/bin/env python3
"""Builds the desktop connector and Chrome extension, bundles them into the
KiCad 11 plugin, and writes a KiCad PCM repository (schema v2) next to it.

Usage:
    python build_repository.py
    python build_repository.py --skip-build
    python build_repository.py --base-url https://example.com/ez-lcsc

The generated repository contains:
    repository.json           (hosted/remote URLs)
    packages.json
    resources.zip
    packages/<id>-<version>.zip
    repository.local.json     (file:// URLs, for trying it locally)
    packages.local.json
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import zipfile
from pathlib import Path
from typing import Dict, Iterable, List, Optional

IDENTIFIER = "com.petertools.ezlcsc2kicad"
PACKAGE_NAME = "EZ LCSC2KiCAD"
REPO_URL = "https://github.com/BiggiePete/easyeda2kicad-App"
DEFAULT_BASE_URL = (
    "https://raw.githubusercontent.com/BiggiePete/easyeda2kicad-App/"
    "kicad11/ez-lcsc-kicad-repository"
)
DEFAULT_VERSION = "0.1.11"
PCM_SCHEMA = "https://go.kicad.org/pcm/schemas/v2"

AUTHOR = {
    "name": "Peter Cross",
    "contact": {
        "email": "peter.cross222@gmail.com",
        "web": "https://novanora.net/",
    },
}

PLUGIN_DIR = Path(__file__).resolve().parent
REPO_ROOT = PLUGIN_DIR.parent
CONNECTOR_DIR = REPO_ROOT / "ez-lcsc-desktop-connector"
CHROME_DIR = REPO_ROOT / "ez-lcsc-chrome-ex"
REPOSITORY_DIR = REPO_ROOT / "ez-lcsc-kicad-repository"


def log(message: str) -> None:
    print(f"[build] {message}", flush=True)


def run(command: List[str], cwd: Path) -> None:
    log(f"Running {' '.join(command)} in {cwd}")
    env = os.environ.copy()
    if os.name == "nt":
        # npm/cargo are usually .cmd shims on Windows; subprocess list lookup
        # does not resolve them without shell support.
        executable = shutil.which(command[0] + ".cmd") or shutil.which(command[0])
        if not executable:
            raise RuntimeError(f"Could not find {command[0]} on PATH")
        command = [executable] + command[1:]
    result = subprocess.run(command, cwd=str(cwd), env=env)
    if result.returncode != 0:
        raise RuntimeError(f"Command failed ({result.returncode}): {' '.join(command)}")


def current_platform() -> str:
    if sys.platform == "win32":
        return "windows"
    if sys.platform == "darwin":
        return "macos"
    return "linux"


def read_version() -> str:
    try:
        config = json.loads((CONNECTOR_DIR / "src-tauri" / "tauri.conf.json").read_text(encoding="utf-8"))
        version = str(config.get("package", {}).get("version", "")).strip()
        if version:
            return version
    except Exception:
        pass
    return DEFAULT_VERSION


def build_applications() -> None:
    run(["npm", "run", "build"], CHROME_DIR)
    run(["npm", "run", "build"], CONNECTOR_DIR)
    run(
        ["cargo", "build", "--release", "--features", "custom-protocol"],
        CONNECTOR_DIR / "src-tauri",
    )


def find_release_binary() -> Path:
    release_dir = CONNECTOR_DIR / "src-tauri" / "target" / "release"
    names = (
        ["ezLCSC2KiCad.exe", "ez-lcsc-desktop-connector.exe"]
        if os.name == "nt"
        else ["ezLCSC2KiCad", "ez-lcsc-desktop-connector"]
    )
    for name in names:
        candidate = release_dir / name
        if candidate.is_file():
            return candidate
    raise RuntimeError(f"Could not find the desktop connector release binary in {release_dir}")


def copy_tree_contents(source: Path, destination: Path) -> None:
    if destination.exists():
        shutil.rmtree(destination)
    shutil.copytree(source, destination)


def bundle_into_plugin() -> Path:
    extension_build = CHROME_DIR / "build"
    if not (extension_build / "manifest.json").is_file():
        raise RuntimeError("Chrome extension build is missing manifest.json")

    app_dir = PLUGIN_DIR / "app"
    app_dir.mkdir(parents=True, exist_ok=True)
    binary = find_release_binary()
    for old in list(app_dir.glob("ezLCSC2KiCad*")) + list(app_dir.glob("ez-lcsc-desktop-connector*")):
        if old.is_file():
            old.unlink()
    destination_binary = app_dir / binary.name
    shutil.copy2(binary, destination_binary)
    log(f"Bundled desktop connector: {destination_binary.name} ({destination_binary.stat().st_size} bytes)")

    extension_destination = PLUGIN_DIR / "chrome-extension"
    copy_tree_contents(extension_build, extension_destination)
    log(f"Bundled Chrome extension in {extension_destination}")
    return binary


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def write_text_lf(path: Path, text: str) -> None:
    """Writes UTF-8 text with LF endings on every platform.

    The hashes in repository.json are hashes of the exact bytes, so text-mode
    newline translation (Windows CRLF) would make committed copies mismatch.
    """
    path.write_bytes(text.encode("utf-8"))


def iter_plugin_payload(plugin_dir: Path) -> Iterable[tuple[str, Path]]:
    top_files = ["plugin.json", "ezlcsc_plugin.py", "register_kicad_project.py", "requirements.txt"]
    for name in top_files:
        path = plugin_dir / name
        if not path.is_file():
            raise RuntimeError(f"Missing plugin file: {path}")
        yield name, path

    for directory in ("icons", "app", "chrome-extension"):
        root = plugin_dir / directory
        if not root.is_dir():
            raise RuntimeError(f"Missing bundled plugin directory: {root}")
        for path in sorted(root.rglob("*")):
            if path.is_file():
                if "__pycache__" in path.parts:
                    continue
                relative = path.relative_to(plugin_dir).as_posix()
                yield relative, path


def archive_metadata(version: str, platform: str) -> Dict:
    return {
        "$schema": PCM_SCHEMA,
        "name": PACKAGE_NAME,
        "description": "Import LCSC parts from your browser into the KiCad schematic you have open",
        "description_full": (
            "KiCad 11 schematic IPC plugin with the bundled EZ LCSC2KiCAD desktop connector "
            "and Chrome extension. Open a schematic in KiCad, click EZ LCSC2KiCAD in the toolbar "
            "to start the background connector for that project, then use the Chrome extension on "
            "LCSC product pages to Quick Import parts into the open project."
        ),
        "identifier": IDENTIFIER,
        "type": "plugin",
        "author": AUTHOR,
        "maintainer": AUTHOR,
        "license": "GPL-3.0",
        "resources": {
            "homepage": REPO_URL,
            "repository": REPO_URL,
        },
        "tags": ["lcsc", "schematic", "browser", "import", "kicad11"],
        "versions": [
            {
                "version": version,
                "status": "testing",
                "kicad_version": "11.0",
                "platforms": [platform],
                "runtime": "ipc",
            }
        ],
    }


def make_package_zip(version: str, platform: str, destination: Path) -> Dict:
    destination.parent.mkdir(parents=True, exist_ok=True)
    if destination.exists():
        destination.unlink()

    metadata = archive_metadata(version, platform)
    metadata_bytes = (json.dumps(metadata, indent=2, ensure_ascii=False) + "\n").encode("utf-8")

    icon = PLUGIN_DIR / "icon.png"
    if not icon.is_file():
        raise RuntimeError(f"Missing PCM icon: {icon}")

    with tempfile.TemporaryDirectory() as tmp:
        metadata_path = Path(tmp) / "metadata.json"
        metadata_path.write_bytes(metadata_bytes)

        with zipfile.ZipFile(destination, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
            archive.write(metadata_path, "metadata.json")
            archive.write(icon, "resources/icon.png")
            for relative, path in iter_plugin_payload(PLUGIN_DIR):
                arcname = f"plugins/{relative}"
                info = zipfile.ZipInfo.from_file(path, arcname)
                if relative.startswith("app/"):
                    # Preserve execute permission on Unix archives.
                    info.external_attr = 0o755 << 16
                info.compress_type = zipfile.ZIP_DEFLATED
                with path.open("rb") as source, archive.open(info, "w") as target:
                    shutil.copyfileobj(source, target)

    install_size = 0
    with zipfile.ZipFile(destination) as archive:
        install_size = sum(info.file_size for info in archive.infolist())

    return {
        "path": destination,
        "sha256": sha256_file(destination),
        "download_size": destination.stat().st_size,
        "install_size": install_size,
    }


def make_resources_zip(destination: Path) -> Dict:
    icon = PLUGIN_DIR / "icon.png"
    if destination.exists():
        destination.unlink()
    with zipfile.ZipFile(destination, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        archive.write(icon, f"{IDENTIFIER}/icon.png")
    return {
        "path": destination,
        "sha256": sha256_file(destination),
        "download_size": destination.stat().st_size,
    }


def package_metadata(version: str, platform: str, base_url: str, package_info: Dict) -> Dict:
    metadata = archive_metadata(version, platform)
    version_entry = dict(metadata["versions"][0])
    version_entry.update(
        {
            "download_url": f"{base_url}/packages/{package_info['path'].name}",
            "download_sha256": package_info["sha256"],
            "download_size": package_info["download_size"],
            "install_size": package_info["install_size"],
        }
    )
    metadata["versions"] = [version_entry]
    return metadata


def write_metadata_set(
    out_dir: Path,
    repository_filename: str,
    packages_filename: str,
    base_url: str,
    version: str,
    platform: str,
    package_info: Dict,
    resources_info: Dict,
    timestamp: int,
) -> None:
    packages_obj = {
        "packages": [package_metadata(version, platform, base_url, package_info)],
    }
    packages_path = out_dir / packages_filename
    write_text_lf(
        packages_path,
        json.dumps(packages_obj, indent=4, ensure_ascii=False) + "\n",
    )
    time_utc = time.strftime("%Y-%m-%d %H:%M:%S", time.gmtime(timestamp))
    repository_obj = {
        "$schema": PCM_SCHEMA,
        "schema_version": 2,
        "name": "EZ LCSC2KiCAD Repository",
        "maintainer": AUTHOR,
        "packages": {
            "url": f"{base_url}/{packages_filename}",
            "sha256": sha256_file(packages_path),
            "update_timestamp": timestamp,
            "update_time_utc": time_utc,
        },
        "resources": {
            "url": f"{base_url}/resources.zip",
            "sha256": resources_info["sha256"],
            "update_timestamp": timestamp,
            "update_time_utc": time_utc,
        },
    }
    write_text_lf(
        out_dir / repository_filename,
        json.dumps(repository_obj, indent=4, ensure_ascii=False) + "\n",
    )


def build_repository(version: str, platform: str, base_url: str, repository_dir: Path) -> None:
    base_url = base_url.rstrip("/")
    repository_dir.mkdir(parents=True, exist_ok=True)
    packages_dir = repository_dir / "packages"
    packages_dir.mkdir(parents=True, exist_ok=True)

    for old in packages_dir.glob(f"{IDENTIFIER}-*.zip"):
        old.unlink()

    package_zip = packages_dir / f"{IDENTIFIER}-{version}.zip"
    package_info = make_package_zip(version, platform, package_zip)
    resources_info = make_resources_zip(repository_dir / "resources.zip")
    timestamp = int(time.time())

    write_metadata_set(
        repository_dir,
        "repository.json",
        "packages.json",
        base_url,
        version,
        platform,
        package_info,
        resources_info,
        timestamp,
    )

    local_base = repository_dir.resolve().as_uri()
    write_metadata_set(
        repository_dir,
        "repository.local.json",
        "packages.local.json",
        local_base,
        version,
        platform,
        package_info,
        resources_info,
        timestamp,
    )

    log(f"PCM package: {package_zip} ({package_info['download_size']} bytes)")
    log(f"PCM package sha256: {package_info['sha256']}")
    log(f"Repository written to {repository_dir}")
    log(f"Remote repository URL: {base_url}/repository.json")
    log(f"Local repository file URL: {(repository_dir / 'repository.local.json').resolve().as_uri()}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--skip-build", action="store_true", help="Reuse existing build outputs")
    parser.add_argument("--version", default=None, help="PCM package version")
    parser.add_argument("--platform", default=current_platform(), choices=["windows", "macos", "linux"])
    parser.add_argument("--base-url", default=DEFAULT_BASE_URL, help="Public URL hosting the repository files")
    parser.add_argument("--output", default=str(REPOSITORY_DIR), help="Repository output directory")
    args = parser.parse_args()

    version = args.version or read_version()

    try:
        if not args.skip_build:
            build_applications()
        bundle_into_plugin()
        build_repository(version, args.platform, args.base_url, Path(args.output))
    except Exception as error:
        print(f"[build] ERROR: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
