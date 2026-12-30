# Releases and updates

`pnpm release` on a developer machine makes a release; GitHub builds Windows and Mac installers from it; installed
apps find the new version and update (Windows by itself, Mac after a popup).

## Releasing

```
pnpm release            # or: pnpm release minor / pnpm release --required
```

- [scripts/release.mjs](../scripts/release.mjs): typecheck and lint:ui, bump the version, commit, annotated tag (message
  "Artex x.y.z, required" for `--required`), push. The notes are written beforehand under "## Next" in
  [RELEASE_NOTES.md](../RELEASE_NOTES.md); it refuses an empty Next and renames it to the version.
- [.github/workflows/release.yml](../.github/workflows/release.yml): Windows (x64) and Mac (arm64) builds on the tag,
  then one job publishes both as a release of this repository, so users never see a half-uploaded release. It uses the
  workflow's `GITHUB_TOKEN` with `contents: write`; no secret is needed. `min-version.json` carries the last required
  version forward.
- [.github/workflows/check.yml](../.github/workflows/check.yml): typecheck and lint:ui on pushes to main and on PRs.
- [scripts/package.mjs](../scripts/package.mjs) (`pnpm package`) builds the installer for the platform it runs on.

## Update feed

Release builds are made with `ARTEX_UPDATE_URL=https://github.com/MatrixRex/Artex/releases/latest/download/`
(electron-builder's `generic` provider, so [updates.cjs](../apps/desktop/updates.cjs) reads the same files on both
platforms): `latest.yml`, `latest-mac.yml` and `min-version.json` (a missing file means no required version). The
repository has to be public: the apps download without a token. Each installed app only knows the feed it was built
with, so to move the feed, first publish a release to the old address that points to the new one.

## Updating on each platform

- **Windows:** electron-updater downloads in the background and asks to restart once no jobs run.
- **Mac:** electron-updater's Mac path only accepts updates signed with the same Developer ID, and Artex is ad-hoc
  signed, so it replaces itself: download the `.zip`, check its sha512 against the feed, unpack, check the signature,
  and on restart a detached script swaps the new `Artex.app` in. When it cannot (translocated, not writable, or macOS
  refuses under App Management), it downloads the `.dmg` and opens it. User steps: [install-mac.md](install-mac.md).

`ARTEX_UPDATE_DRY_RUN=1` only checks and logs.

## Signing

None. Windows shows SmartScreen once ("More info → Run anyway"), Mac needs Privacy & Security → Open Anyway once. A
Windows certificate or an Apple Developer ID can be added later as workflow secrets.
