# Releasing SPlayer-Z

Releases are built and published by `.github/workflows/release.yml` when a lowercase `v*` tag is pushed (or via `workflow_dispatch` with the `tag` input).

## Checklist

1. Bump `version` in `package.json` (stable `X.Y.Z`, or prerelease `X.Y.Z-alpha.N` / `X.Y.Z-beta.N`). Other prerelease suffixes are rejected by the workflow.
2. If dependencies changed, update `pnpmDeps.hash` and `spatialSourceHashes` in `flake.nix`, then verify `nix build .#default`.
3. Push the release commit to `dev` (the default branch).
4. Create and push a matching lowercase tag on that commit:

```bash
git tag -a v1.2.0 -m "SPlayer-Z v1.2.0"
git push origin v1.2.0
```

The tag must match `v<package.json version>` exactly; uppercase `V` will not trigger the workflow.

## What CI does

- Builds `linux-x64` (`ubuntu-24.04`) and `linux-arm64` (`ubuntu-24.04-arm`) packages and uploads release assets.
- Stable tags create a **draft** GitHub Release; `alpha` and `beta` tags publish immediately as prereleases.
- Builds `.#default` with Nix for both `x86_64-linux` and `aarch64-linux`, pushes only the runtime closure to `masterzack69.cachix.org`, and pins the latest 5 revisions per channel and architecture (`splayer-z-<system>`, `splayer-z-beta-<system>`, `splayer-z-alpha-<system>`).
- For stable releases, wait for the `Cachix` jobs to pass before publishing the draft release.

## Notes

- Pushing to Cachix requires the `CACHIX_AUTH_TOKEN` repository secret (write token scoped to `masterzack69`).
- Older unpinned revisions stay downloadable until the cache hits its storage limit, after which Cachix evicts unpinned paths by LRU; older tags remain buildable from source via Nix.
