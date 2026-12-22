#!/usr/bin/env python3
"""Registers an additional open KiCad project with an already-running connector.

The desktop connector only allows one process instance. When the EZ LCSC2KiCAD
plugin action is clicked in a second KiCad project, spawning the connector exits
with the ALREADY_RUNNING exit code; the plugin then runs this script to tell the
running connector that this KiCad project is also online.
"""

from __future__ import annotations

import argparse
import json
import sys
import time
import urllib.error
import urllib.request

CONNECTOR_URL = "http://127.0.0.1:3030"
_HTTP = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def register_project(name: str, directory: str, kicad_pid: int, timeout: float = 15.0) -> dict:
    payload = json.dumps(
        {
            "project_name": name,
            "project_dir": directory,
            "kicad_pid": kicad_pid,
        }
    ).encode("utf-8")

    deadline = time.monotonic() + timeout
    last_error: Exception | None = None

    while time.monotonic() < deadline:
        request = urllib.request.Request(
            f"{CONNECTOR_URL}/api/kicad/register",
            data=payload,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with _HTTP.open(request, timeout=4.0) as response:
                raw = response.read().decode("utf-8")
                return json.loads(raw) if raw else {}
        except urllib.error.HTTPError as error:
            detail = ""
            try:
                detail = error.read().decode("utf-8", errors="replace")
            except Exception:
                pass
            raise RuntimeError(
                f"Desktop connector rejected registration ({error.code}): "
                f"{detail or error.reason}"
            ) from error
        except Exception as error:
            last_error = error
            time.sleep(0.2)

    raise RuntimeError(f"Could not reach the desktop connector: {last_error}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project-name", required=True)
    parser.add_argument("--project-dir", required=True)
    parser.add_argument("--kicad-pid", required=True, type=int)
    args = parser.parse_args()

    try:
        response = register_project(args.project_name, args.project_dir, args.kicad_pid)
    except Exception as error:
        print(f"[EZ LCSC2KiCAD] {error}", file=sys.stderr, flush=True)
        return 1

    active = response.get("message") if isinstance(response, dict) else None
    if not isinstance(active, dict) or not active.get("id"):
        print(
            "[EZ LCSC2KiCAD] Desktop connector did not return the registered project.",
            file=sys.stderr,
            flush=True,
        )
        return 1

    print(
        f"[EZ LCSC2KiCAD] Registered additional online project "
        f"'{active.get('proj_name', args.project_name)}' at "
        f"{active.get('dir', args.project_dir)}",
        flush=True,
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
