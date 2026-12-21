{
  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
    systems.url = "github:nix-systems/default-linux";
  };

  outputs =
    { self, nixpkgs, ... }:
    let
      spatialSourceHashes = {
        "orender_engine-0.8.0" = "sha256-wVFArzFkhOXa2cAeHZEDcF6svayIaPaRpDOgSRVi7Os=";
        "harletty-dolby-bridge-0.10.0" = "sha256-rVzhHAJKBvT4PoF8kDm4ka/XIMZGIXshL4rDOQ1Q3Fk=";
        "oamd-0.1.3" = "sha256-VyTwmexHswMdscQpGNEs3vY+KZ2x0Ti2QIX1Lw5p+Iw=";
        "truehd-0.9.0" = "sha256-/+genZhQHu2IZBqROuw+ohqhtheNWO/ZuqfDjDuhhN0=";
      };
      cargoDepsFor =
        pkgs:
        let
          # Harletty expects a sibling Omniphony checkout. Nix runs cargo metadata
          # in isolation before Cargo can apply the root bridge_api patch.
          importLock = pkgs.rustPlatform.importCargoLock.override {
            fetchgit =
              args:
              let
                src = pkgs.fetchgit args;
                manifest = builtins.fromTOML (builtins.readFile ./Cargo.toml);
                api = manifest.patch."https://github.com/harletty/harletty-bridge".bridge_api;
              in
              if args.url == "https://github.com/harletty/harletty-bridge" then
                pkgs.runCommand "harletty-bridge-source" { } ''
                  cp -R ${src} "$out"
                  chmod -R u+w "$out"
                  substituteInPlace "$out"/*/Cargo.toml \
                    --replace-quiet 'path = "../../Omniphony/omniphony-renderer/bridge_api"' \
                      'git = "${api.git}", rev = "${api.rev}"' \
                    --replace-quiet ', path = "../../Omniphony/omniphony-renderer/spdif"' ""
                ''
              else
                src;
          };
        in
        importLock {
          lockFile = ./Cargo.lock;
          outputHashes = spatialSourceHashes;
        };
      eachSystem = nixpkgs.lib.genAttrs [ "x86_64-linux" "aarch64-linux" ];
    in
    {
      packages = eachSystem (
        system:
        let
          pkgs = import nixpkgs { inherit system; };
          inherit (pkgs) lib;

          electron = pkgs.electron_44;

          packageJson = builtins.fromJSON (builtins.readFile ./package.json);

          splayer-z = pkgs.stdenv.mkDerivation (finalAttrs: {
            inherit (packageJson) version;

            pname = "splayer-z";
            src = ./.;

            pnpmDeps = pkgs.fetchPnpmDeps {
              inherit (finalAttrs) pname version src;
              hash = "sha256-UWUJGBbyw6sRAdUFUlDbSl13izxIagtemc3ilFGfmmI=";
              fetcherVersion = 4;
            };

            cargoDeps = cargoDepsFor pkgs;

            nativeBuildInputs = [
              pkgs.pnpmConfigHook
              pkgs.pnpm
              pkgs.nodejs_24
              pkgs.rustPlatform.cargoSetupHook
              pkgs.rustPlatform.bindgenHook
              pkgs.cargo
              pkgs.rustc
              pkgs.python3
              pkgs.makeWrapper
              pkgs.copyDesktopItems
              pkgs.pkg-config
            ];

            buildInputs = [
              pkgs.pipewire
              pkgs.libpulseaudio
              pkgs.openssl
              pkgs.ffmpeg-headless
              pkgs.alsa-lib
              pkgs.dbus
            ];

            strictDeps = true;
            __structuredAttrs = true;

            env = {
              ELECTRON_SKIP_BINARY_DOWNLOAD = "1";
              FFMPEG_MODE = "system";
              SPLAYER_COMMIT = self.rev or self.dirtyRev or "";
              SOURCE_DATE_EPOCH = toString (self.lastModified or 0);
            };

            postPatch = ''
              # Workaround for https://github.com/electron/electron/issues/31121
              substituteInPlace electron/main/utils/nativeLoader.ts \
                --replace-fail 'process.resourcesPath' "'$out/share/splayer-z/resources'"

              sed -i '/^[[:space:]]*\.atleast_version/d' \
                "$cargoDepsCopy"/{.,*}/ffmpeg_audio_sys-*/build.rs
            '';

            buildPhase = ''
              runHook preBuild

              for f in $(find . -path '*/node_modules/better-sqlite3' -type d); do
                (cd "$f" && (
                  npm run build-release --offline -- --nodedir="${electron.headers}"
                  rm -rf prebuilds
                  rm -rf build/Release/{.deps,obj,obj.target,test_extension.node}
                  find build -type f -exec \
                    ${lib.getExe pkgs.removeReferencesTo} \
                    -t "${electron.headers}" {} \;
                ))
              done

              pnpm build

              npm exec electron-builder -- \
                --dir \
                --config electron-builder.config.ts \
                -c.electronDist=${electron.dist} \
                -c.electronVersion=${electron.version}

              runHook postBuild
            '';

            installPhase = ''
              runHook preInstall

              mkdir -p "$out/share/splayer-z"
              cp -Pr --no-preserve=ownership dist/*-unpacked/{locales,resources{,.pak}} $out/share/splayer-z

              _icon_sizes=(16x16 32x32 96x96 192x192 256x256 512x512)
              for _icons in "''${_icon_sizes[@]}";do
                install -D public/icons/favicon-$_icons.png $out/share/icons/hicolor/$_icons/apps/splayer-z.png
              done

              makeWrapper '${lib.getExe electron}' "$out/bin/splayer-z" \
                --add-flags $out/share/splayer-z/resources/app.asar \
                --add-flags "\''${NIXOS_OZONE_WL:+\''${WAYLAND_DISPLAY:+--ozone-platform-hint=auto --enable-features=WaylandWindowDecorations --enable-wayland-ime=true --wayland-text-input-version=3}}" \
                --set-default ELECTRON_FORCE_IS_PACKAGED 1 \
                --set-default ELECTRON_IS_DEV 0 \
                --prefix LD_PRELOAD : "${pkgs.ffmpeg-headless.lib}/lib/libavformat.so" \
                --prefix LD_PRELOAD : "${pkgs.ffmpeg-headless.lib}/lib/libavcodec.so" \
                --prefix LD_PRELOAD : "${pkgs.ffmpeg-headless.lib}/lib/libavutil.so" \
                --prefix LD_PRELOAD : "${pkgs.ffmpeg-headless.lib}/lib/libswresample.so" \
                --prefix PATH : "${lib.makeBinPath [ pkgs.pulseaudio ]}" \
                --inherit-argv0

              runHook postInstall
            '';

            desktopItems = [
              (pkgs.makeDesktopItem {
                name = "io.github.MasterZack69.SPlayerZ";
                desktopName = "SPlayer-Z";
                exec = "splayer-z %U";
                terminal = false;
                type = "Application";
                icon = "splayer-z";
                startupWMClass = "io.github.MasterZack69.SPlayerZ";
                comment = "Linux desktop music player with rich lyric support and wide audio format compatibility";
                categories = [
                  "AudioVideo"
                  "Audio"
                  "Music"
                ];
                mimeTypes = [ "x-scheme-handler/orpheus" ];
                extraConfig.X-KDE-Protocols = "orpheus";
              })
            ];

            meta = {
              description = "Linux desktop music player with rich lyric support";
              homepage = "https://github.com/MasterZack69/SPlayer-Z";
              license = lib.licenses.agpl3Only;
              mainProgram = "splayer-z";
              platforms = [ "x86_64-linux" "aarch64-linux" ];
            };
          });
        in
        {
          default = splayer-z;
          inherit splayer-z;
        }
      );

      # Run via: `nix flake check` or `nix build .#checks.<system>.cargo-test`
      checks = eachSystem (
        system:
        let
          pkgs = import nixpkgs { inherit system; };

          commonArgs = {
            pname = "splayer-z-rust";
            version = "0.0.0";
            src = ./.;

            cargoDeps = cargoDepsFor pkgs;

            nativeBuildInputs = [
              pkgs.rustPlatform.cargoSetupHook
              pkgs.rustPlatform.bindgenHook
              pkgs.cargo
              pkgs.rustc
              pkgs.pkg-config
            ];

            buildInputs = [
              pkgs.pipewire
              pkgs.libpulseaudio
              pkgs.openssl
              pkgs.ffmpeg-headless
              pkgs.alsa-lib
              pkgs.dbus
            ];

            env = {
              FFMPEG_MODE = "system";
              SPLAYER_COMMIT = self.rev or self.dirtyRev or "";
              SOURCE_DATE_EPOCH = toString (self.lastModified or 0);
            };

            postPatch = ''
              sed -i '/^[[:space:]]*\.atleast_version/d' \
                "$cargoDepsCopy"/{.,*}/ffmpeg_audio_sys-*/build.rs 2>/dev/null || true
            '';
          };
        in
        {
          cargo-check = pkgs.stdenv.mkDerivation (
            commonArgs
            // {
              pname = "splayer-z-cargo-check";
              buildPhase = ''
                runHook preBuild
                cargo check --all-targets --locked
                runHook postBuild
              '';
              installPhase = "touch $out";
            }
          );

          cargo-test = pkgs.stdenv.mkDerivation (
            commonArgs
            // {
              pname = "splayer-z-cargo-test";
              buildPhase = ''
                runHook preBuild
                cargo test --locked
                runHook postBuild
              '';
              installPhase = "touch $out";
            }
          );
        }
      );

      # Run via: `nix develop`
      devShells = eachSystem (
        system:
        let
          pkgs = import nixpkgs { inherit system; };
        in
        {
          default = pkgs.mkShell {
            nativeBuildInputs = [
              pkgs.cargo
              pkgs.rustc
              pkgs.clippy
              pkgs.rustfmt
              pkgs.rustPlatform.bindgenHook
              pkgs.pkg-config
              pkgs.nodejs_24
              pkgs.pnpm
            ];

            buildInputs = [
              pkgs.pipewire
              pkgs.libpulseaudio
              pkgs.openssl
              pkgs.ffmpeg-headless
              pkgs.alsa-lib
              pkgs.dbus
            ];

            env = {
              FFMPEG_MODE = "system";
              SPLAYER_COMMIT = self.rev or self.dirtyRev or "";
              SOURCE_DATE_EPOCH = toString (self.lastModified or 0);
              # Expose dynamic libraries for tests running inside dev shell
              LD_LIBRARY_PATH = pkgs.lib.makeLibraryPath [
                pkgs.ffmpeg-headless
                pkgs.alsa-lib
                pkgs.libpulseaudio
                pkgs.pipewire
              ];
            };
          };
        }
      );
    };
}
