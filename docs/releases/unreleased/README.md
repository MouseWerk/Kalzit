# Unreleased release notes

Every pull request with a user-facing change adds one fragment here instead of editing
`docs/releases/v<version>.md`, so parallel pull requests never conflict on the same file.

## Format

- File name: `<pr-number>-<short-topic>.md`, for example `224-ops-guides.md`.
- Content: only the sections the change needs, in this order and spelling:

  ```
  ## Improved

  - ...

  ## Fixed

  - ...

  ## Checklist for Windows (manual)

  - ...
  ```

- User-facing lines only, written like the existing release notes; no headline, no internal
  details.
- Links are relative to this folder (`../../guide/...`); the release pull request adjusts them
  to `../guide/...` when it moves the lines into `v<version>.md`.

## Release

The release pull request assembles all fragments into `docs/releases/v<version>.md` with the three
sections above and deletes the fragments it used, in the same pull request that bumps the version.
Settings > About shows the lead and the "Improved" and "Fixed" sections of every release inside
Kalzit, offline; the checklist for Windows stays out. Links into the guide open the built-in
handbook there, and any other link shows as its text, so write lines that read well without
their links. The UI build fails when `v<version>.md` for the version in `server/Cargo.toml` is
missing or has neither "Improved" nor "Fixed".
