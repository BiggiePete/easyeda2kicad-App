# EZ_LCSC2KiCAD

A small toolkit to help create KiCad projects by pulling parts and metadata from LCSC.

This repository contains three main pieces:

- `ez-lcsc-chrome-ex` — a browser extension (Svelte) used to scrape or integrate with LCSC pages, show the project list, and Quick Import parts.
- `ez-lcsc-desktop-connector` — a Tauri desktop app that helps import parts into KiCad projects and manage local data.
- `ez-lcsc-kicad-plugin` — a KiCad 11 schematic IPC plugin that starts the desktop connector for the open schematic and registers it with the Chrome extension.

Quick links

- Chrome extension: `ez-lcsc-chrome-ex`
- Desktop connector: `ez-lcsc-desktop-connector`
- KiCad 11 plugin: `ez-lcsc-kicad-plugin`
- Rust EasyEDA-to-KiCad library: [easyeda2kicad-rs on crates.io](https://crates.io/crates/easyeda2kicad-rs)
- CI/release workflows: `.github/workflows`

KiCad 11 workflow

The easiest installation is through KiCad's Plugin and Content Manager using the generated PCM repository:

1. Build and package everything (desktop connector release binary, Chrome extension, KiCad plugin and PCM repository):

   ```powershell
   python .\ez-lcsc-kicad-plugin\build_repository.py
   ```

   The desktop connector enforces a single running instance. Its process exits with code `20` when another instance already owns the lock; the KiCad plugin detects that code and runs `register_kicad_project.py` to register the additional open KiCad project with the running connector. All open projects stay listed as active, the connector stays alive until the last KiCad process closes, and Quick Import is disabled with a tooltip whenever more than one project is online.

2. In KiCad 11 open **Plugin and Content Manager → Manage Repositories** and add either:
   - After pushing this repository to GitHub: `https://raw.githubusercontent.com/BiggiePete/easyeda2kicad-App/kicad11/ez-lcsc-kicad-repository/repository.json`
   - Or locally right away: `file:///F:/Desktop/Projects/EZ_LCSC2KiCAD/ez-lcsc-kicad-repository/repository.local.json`
3. Install **EZ LCSC2KiCAD** from the Plugins tab. The package already contains:
   - the KiCad IPC plugin (`plugin.json`, `ezlcsc_plugin.py`)
   - the built desktop connector (`app/ezLCSC2KiCad.exe`)
   - the built Chrome extension (`chrome-extension/`)
4. Open a schematic in KiCad 11 and click **EZ LCSC2KiCAD** in the toolbar. The bundled desktop connector starts in the background tied to KiCad's lifetime and shows the open project and its imported parts.
5. In Chrome, load the unpacked extension from `%LOCALAPPDATA%\EZ LCSC2KiCAD\chrome-extension` once via `chrome://extensions` → Developer mode → Load unpacked (the plugin keeps this folder updated automatically).
6. On an LCSC product page, the open project appears at the top of the project panel with an **Open in KiCad** badge, and a **Quick Import** button appears next to the `C#####` part number to import directly into it.
7. Closing KiCad closes the desktop connector automatically.

Manual/development fallback: build with `npm run tauri build` and `npm run build` in `ez-lcsc-chrome-ex`, then run `.\ez-lcsc-kicad-plugin\install.ps1` to install the plugin folder directly under `Documents/KiCad/11.0/plugins`.

Quick start

1. Clone the repository:

```powershell
git clone https://github.com/BiggiePete/easyeda2kicad-App.git
cd EZ_LCSC2KiCAD
```

1. Build the production Chrome extension:

```powershell
npm i
npm run build
```

1. Build the desktop connector (Windows example):

```powershell
cd ..\ez-lcsc-desktop-connector
npm i
npm run tauri build
```
