# GitHub Actions workflows (release builds)

`build_release.yml` runs on every push to `main` and:

1. Builds the desktop connector for Linux (`.deb`) and Windows (`.msi` and NSIS `.exe` installer).
2. Builds the Chrome extension and zips the contents of `ez-lcsc-chrome-ex/build` as `chrome-extension.zip`.
3. Creates a new release tag (`v<app version>-build.<run number>`) and publishes a GitHub Release with all installers and the extension zip attached.

The release uses the built-in `GITHUB_TOKEN`; the workflow declares `contents: write` for the release job.
