# EZ LCSC2KiCAD KiCad 11 schematic plugin

A small KiCad 11 IPC API plugin that ties the EZ LCSC desktop connector to the
schematic currently open in KiCad.

## What it does

- Adds an **EZ LCSC2KiCAD** action to the Schematic Editor (and Project Manager)
  toolbar.
- Uses KiCad's IPC API to detect the open schematic's project name and directory.
- Starts the desktop connector in the background if it is not already running
  (the connector is tied to KiCad's PID and exits when KiCad exits).
- Registers the open project with the connector on `localhost:3030`, which the
  Chrome extension reads automatically to put the open project first and enable
  the Quick Import button next to LCSC part codes.

## Install (Windows)

From the repository root:

```powershell
.\ez-lcsc-kicad-plugin\install.ps1
```

This copies `plugin.json`, `requirements.txt`, and `ezlcsc_plugin.py` to:

```text
<My Documents>\KiCad\11.0\plugins\ez-lcsc2kicad
```

Restart KiCad 11. On first launch, KiCad creates a Python virtual environment
for the plugin and installs `kicad-python` in the background. The action appears
in the Schematic Editor toolbar once the environment is ready (Preferences →
Plugins also shows plugin status/errors).

Make sure the desktop connector executable can be found:

- Build it in this repository with `npm run tauri build` or `npm run tauri dev`
  (the plugin searches the local `src-tauri/target/{release,debug}` folders), or
- set `EZLCSC_DESKTOP_EXE` to the full path of the built executable.

## Usage

1. Open a schematic in KiCad 11.
2. Click **EZ LCSC2KiCAD** in the Schematic Editor toolbar.
3. The desktop connector starts (or comes to the foreground) and shows the open
   project and its imported parts.
4. Browse LCSC in Chrome with the extension loaded. The open project appears at
   the top of the project panel, and the **Quick Import** button next to the
   `C#####` part number imports directly into it.
5. Closing KiCad closes the desktop connector automatically.

## Notes / limitations

- KiCad IPC plugins are launched as external processes and have no dockable UI
  API, and the plugin schema has no on-open/background hook. The plugin action
  is therefore the trigger that starts the connector; once started, the
  connector stays running in the background until KiCad exits.
- One open KiCad project is supported for now.
