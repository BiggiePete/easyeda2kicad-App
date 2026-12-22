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

## PCM package / repository (recommended)

From the repository root:

```powershell
python .\ez-lcsc-kicad-plugin\build_repository.py
```

This builds the desktop connector in release mode and the Chrome extension,
copies both into `ez-lcsc-kicad-plugin/app` and `ez-lcsc-kicad-plugin/chrome-extension`,
and writes a KiCad PCM v2 repository to `ez-lcsc-kicad-repository/`:
`repository.json`, `packages.json`, `resources.zip`, and the package zip.
It also writes `repository.local.json` / `packages.local.json` with `file://`
URLs so you can add the repository locally in KiCad before publishing it.

In KiCad 11: Plugin and Content Manager → Manage Repositories → add the
repository URL → Plugins tab → install **EZ LCSC2KiCAD**. The package contains
the plugin, connector executable, and Chrome extension.

## Manual install (development)

From the repository root:

```powershell
.\ez-lcsc-kicad-plugin\install.ps1
```

This copies the plugin files (including the bundled `app/` and
`chrome-extension/` directories if built) to:

```text
<My Documents>\KiCad\11.0\plugins\ez-lcsc2kicad
```

## Usage

1. Open a schematic in KiCad 11.
2. Click **EZ LCSC2KiCAD** in the Schematic Editor toolbar.
3. The bundled desktop connector starts (or comes to the foreground) in the
   background and shows the open project and its imported parts.
4. If Chrome does not have the extension yet, load unpacked from
   `%LOCALAPPDATA%\EZ LCSC2KiCAD\chrome-extension` once via
   `chrome://extensions` (Developer mode). The plugin syncs that folder from
   the package automatically.
5. Browse LCSC in Chrome. The open project appears at the top of the project
   panel, and the **Quick Import** button next to the `C#####` part number
   imports directly into it.
6. Closing KiCad closes the desktop connector automatically.

## Notes / limitations

- KiCad IPC plugins are launched as external processes and have no dockable UI
  API, and the plugin schema has no on-open/background hook. The plugin action
  is therefore the trigger that starts the connector; once started, the
  connector stays running in the background until KiCad exits.
- Multiple KiCad projects can register with one connector instance. The
  connector only allows one instance; a duplicate launch exits with code `20`.
  The plugin then calls `register_kicad_project.py` to add the new project over
  HTTP. The connector exits when the last registered KiCad process exits.
- When more than one KiCad project is open, all open projects appear at the top
  of the LCSC project list and the Quick Import button next to `C#####` is
  faded/disabled with a tooltip; use the project panel's per-project Add button
  to choose explicitly.
- The plugin action prints the Chrome extension folder and instructions for
  loading it in `chrome://extensions` when it runs.
- Desktop notifications use the app ID `EZ LCSC2KiCAD` instead of the default
  Windows PowerShell source.
- The desktop app project list marks open KiCad projects with a green dot. The
  options menu provides **Show BOM**, **Edit**, and **Delete**; Show BOM opens a
  separate project page listing the imported parts and LCSC codes.
- Chrome does not allow an extension to be silently installed from disk; the
  folder is prepared automatically, but loading it once in `chrome://extensions`
  needs a user confirmation.
- One open KiCad project is supported for now.
- The project database is shared at `%APPDATA%\EZ LCSC2KiCAD\db.csv`; older
  `db.csv` files in the app working directory are migrated automatically on
  first launch.
