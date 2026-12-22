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

KiCad 11 workflow (experiment)

1. Build the desktop connector (`npm run tauri build` or `npm run tauri dev`) and the Chrome extension (`npm run build`, then load `ez-lcsc-chrome-ex/build` in Chrome).
2. Install the KiCad plugin: `.\ez-lcsc-kicad-plugin\install.ps1`, then restart KiCad 11.
3. Open a schematic in KiCad 11 and click **EZ LCSC2KiCAD** in the toolbar. The connector starts in the background tied to KiCad's lifetime and shows the open project and its imported parts.
4. On an LCSC product page, the open project appears at the top of the project panel with an **Open in KiCad** badge, and a **Quick Import** button appears next to the `C#####` part number to import directly into it.
5. Closing KiCad closes the desktop connector automatically.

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
