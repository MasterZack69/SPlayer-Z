# Downloads and installation

Use [SPlayer-Z Releases](https://github.com/MasterZack69/SPlayer-Z/releases) for this fork. Assets and platforms depend on what has actually been published; if a channel has no release, choose another channel or build from source.

## Choose a package

SPlayer-Z supports **x86_64 Linux** and **ARM64 Linux** only. Choose the package matching your CPU architecture; x64 and ARM64 binaries are not interchangeable. AppImage is the general-purpose option when published. Distribution packages require compatible system libraries. Windows, macOS, 32-bit Linux, and universal packages are not supported.

## Build from source

```bash
git clone https://github.com/MasterZack69/SPlayer-Z.git
cd SPlayer-Z
git switch dev
pnpm install
pnpm build:linux
```

Build on the matching Linux architecture with `pnpm build:linux --x64` or `pnpm build:linux --arm64`. Native dependencies are required; see [Native modules](native.md) and [Contributing](contributing.md). Packages use the `splayer-z` executable and the `SPlayer-Z` application data directory.

## NixOS and Nix

```nix
# Specific release tag (recommended for Cachix hits)
inputs.splayer-z.url = "github:MasterZack69/SPlayer-Z/v1.2.0";

# Or track dev (only hits Cachix when dev is at a tagged release commit)
inputs.splayer-z.url = "github:MasterZack69/SPlayer-Z";

# environment.systemPackages or home.packages
inputs.splayer-z.packages.${pkgs.stdenv.hostPlatform.system}.default
```

Leave `inputs.nixpkgs.follows` unset for binary cache hits:

```nix
nix.settings = {
  extra-substituters = [ "https://masterzack69.cachix.org" ];
  extra-trusted-public-keys = [
    "masterzack69.cachix.org-1:bY93ObKV50q1i4YAv3ZevSFIa5+t5qjnX8k4KpJMCac="
  ];
};
```

For a one-off run or local build:

```bash
nix run github:MasterZack69/SPlayer-Z/v1.2.0
nix build .
./result/bin/splayer-z
```

For development, use `nix develop`. See [Nix and PipeWire diagnostics](troubleshooting/nix.md) for development dependencies and audio tests.

## Updates

Install new versions from [SPlayer-Z Releases](https://github.com/MasterZack69/SPlayer-Z/releases) or through your package manager. The application does not check for, download, or install its own updates.

See [Linux Wayland](troubleshooting/wayland.md), [Ubuntu startup](troubleshooting/ubuntu-sandbox.md) for platform-specific issues.
