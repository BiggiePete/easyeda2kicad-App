# GitHub Actions workflows (release builds)

`build_release.yml` runs on every push to `main` and:

1. Builds the desktop connector for Linux (`.deb`) and Windows (`.msi`).
2. Creates a new release tag (`v<app version>-build.<run number>`) and publishes a GitHub Release with both installers attached.

The release uses the built-in `GITHUB_TOKEN`; the workflow declares `contents: write` for the release job.
