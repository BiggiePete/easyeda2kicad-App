# GitHub Actions workflows

## `build_release.yml` (main branch release builds)

`build_release.yml` runs on every push to `main` and:

1. Builds the desktop connector for Linux (`.deb`) and Windows (`.msi` and NSIS `.exe` installer).
2. Builds the Chrome extension and zips the contents of `ez-lcsc-chrome-ex/build` as `chrome-extension.zip`.
3. Creates a new release tag (`v<app version>-build.<run number>`) and publishes a GitHub Release with all installers and the extension zip attached.

The release uses the built-in `GITHUB_TOKEN`; the workflow declares `contents: write` for the release job.

## `build_kicad11_plugin.yml` (kicad11 branch plugin builds)

`build_kicad11_plugin.yml` builds the KiCad 11 plugin on Windows and updates
the committed PCM repository in `ez-lcsc-kicad-repository/`.

It runs when:

- You push to `kicad11`: rebuilds the desktop connector and Chrome extension,
  re-bundles them into `ez-lcsc-kicad-plugin/`, regenerates the PCM v2
  repository, and commits the resulting files back to `kicad11`. The workflow's
  own commit uses `GITHUB_TOKEN`, so it does not trigger another run.
- The hourly schedule (or a `repository_dispatch` event of type
  `easyeda2kicad-rs-updated`) detects a new commit on
  `https://github.com/BiggiePete/easyeda2kicad.rs` (`main`): runs
  `cargo update -p easyeda2kicad-rs` in
  `ez-lcsc-desktop-connector/src-tauri`, rebuilds the plugin/repository, and
  commits the updated `Cargo.lock` and repository files back to `kicad11`.
  If the upstream library has not changed, the scheduled run exits without
  building.
- Manual `workflow_dispatch`: rebuilds the plugin/repository on demand.

The packaged installer is Windows-only, matching the committed PCM package
(`platforms: ["windows"]`).
