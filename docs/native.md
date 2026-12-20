# Native modules

SPlayer-Z uses Rust and NAPI-RS for decoding, output, metadata, and operating-system integration. Native modules are loaded in the Electron main process through `electron/main/utils/nativeLoader.ts`.

## Active build targets

`scripts/build-native.ts` builds:

| Module         | Responsibility                                                 | Platforms              |
| -------------- | -------------------------------------------------------------- | ---------------------- |
| `audio-engine` | FFmpeg decoding, CPAL output, DSP, metadata, covers and lyrics | x86_64 / aarch64 Linux |
| `media-ctrl`   | Linux MPRIS system media controls                              | x86_64 / aarch64 Linux |
| `opencc`       | Text conversion used by lyric settings                         | x86_64 / aarch64 Linux |

Recognition capture and Windows taskbar modules have been deleted. Do not re-enable removed subsystems to satisfy a stale reference.

## Audio architecture

`audio-engine` decodes through `ffmpeg_audio` and outputs through **CPAL**, with Linux PipeWire/PulseAudio support. Only x86_64 and aarch64 Linux are supported; the obsolete WASAPI, CoreAudio, Windows taskbar, and recognition capture modules have been removed. DSP includes equalization, normalization, speed/pitch processing, limiting, and FFT.

Loading and cancellation use generation ownership so a late decoder result cannot replace a newer track. Streaming HTTP sources and authentication resolution must preserve cancellation and avoid exposing credentials to the renderer.

Track analysis uses a separate FFmpeg decoder on a Rust worker thread, leaving playback state untouched. The native worker returns a bounded linear-frequency spectrogram, level measurements, format details, and an observed upper spectral band. Its Rust verdict adapts [Specty's](https://github.com/RoTatsuLabs/Specty) fixed 4096-point authentication spectrum, section agreement, cutoff signs, quiet-passage noise floor, top-band peak hold, effective bit depth, and exact upsampling fingerprints. Following Specty's November 2026 reassurance rule, an uncorroborated cutoff or roll-off is shown as Lossless with its frequency retained as an observation. Verified high-resolution audio also appears under Lossless. The track report retains the evidence for high-resolution detail. Files with too little audible signal remain Unclear. The noise-floor and upsampling checks originate from [Mornye](https://github.com/mornyeapp/Mornye). Main-process IPC resolves authorized media-server sources and keeps authenticated URLs out of the renderer.

Analyze All processes up to three tracks at a time. Pause lets dispatched tracks finish and keeps their results. Resume continues with the remaining tracks from the same library snapshot, skipping removed or replaced entries.

The library database saves successful local verdicts across restarts. Each analyzed library track or CUE range can keep its full report in the configured cache directory, including a 192 KiB spectrogram. The main process reads reports on demand by file version and removes unreferenced files when it first opens the cache. Clearing the report cache keeps the library verdicts. Opening a missing report measures that track again.

The main process keeps up to 16,384 recent verdicts in memory. Up to 256 temporary reports can be kept for tracks outside the local library. Server results last for the current session. Bulk and detail requests share active measurements.

Opening a report or running Analyze All checks the current local audio file before reusing a result. For CUE tracks, this check uses the underlying audio file. Select **Failed** to find tracks that could not be analyzed. Open a track or run Analyze All to retry it. A successful retry replaces the failure with the new verdict.

For whole 16-bit or 24-bit mono and stereo FLAC streams, analysis compares the decoded samples with the stored MD5 when present. A mismatch takes precedence over the spectral verdict and displays **Damaged**. Analysis also flags local filenames whose extension identifies a different codec.

JavaScript-facing times are milliseconds. Rust works in seconds internally; conversion occurs at the main-process boundary.

## Build prerequisites

Use the Node and pnpm versions required by `package.json`, a Rust toolchain with Cargo, the platform C/C++ toolchain, and Python for native Node dependencies. Linux builds also require development packages for the selected audio backends and system libraries.

Do not assume there are zero system dependencies. The Nix flake uses `FFMPEG_MODE=system`, with FFmpeg, PipeWire, PulseAudio, ALSA, OpenSSL, D-Bus, and `pkg-config` declared in the derivation. Other FFmpeg build modes depend on `ffmpeg_audio` configuration. See [Nix diagnostics](troubleshooting/nix.md).

```bash
pnpm build:native --dev
pnpm build:native
cargo check --all-targets --locked
cargo test --locked
```

`--all-targets` checks the current Linux host. CI runs native tests and packaging on separate x64 and ARM64 Linux runners. No cross-platform compatibility backend is maintained.

## Exclusive playback on Linux

Enable **Exclusive Mode** in playback settings to follow the direct ALSA playback device behind the default desktop output. **Output Device** can also pin a specific hardware device. The player opens a single-substream playback PCM directly. Shared endpoints and Bluetooth sinks managed by the desktop audio server are unavailable in this mode. A busy device must be released by its current client. Pausing retains the hardware stream and decoder position. Stopping playback releases the stream.

With an exclusive output selected, the slider follows the default desktop sink through PulseAudio or PipeWire’s PulseAudio service. Install pactl for this integration. Desktop volume keys keep their usual bindings. Moving the slider or restoring a track volume updates the system level. While a mixer update is in progress, the player keeps only the latest requested volume for the next update. **Remember Track Volume** restores the player gain for each track. Enabling device volume memory also scopes these records to the selected output.

## Generated declarations

NAPI-RS generates `native/*/index.d.ts`. Import those declarations through the `@splayer/*` aliases; do not hand-write or manually edit them. Rebuild the relevant module when its bindings change.

`SKIP_NATIVE_BUILD=true` skips the native build step, but does not supply a working addon. Use it only when suitable native outputs already exist or for renderer-only work that does not load them.

## Audio-engine tests

From the repository root:

```bash
cargo test -p audio-engine --lib
cargo fmt -p audio-engine --check
pnpm --dir native/audio-engine build:debug
pnpm --dir native/audio-engine test:integration
bash scripts/test-pipewire.sh
```

The Node integration suite needs a built `.node` module and a usable audio output. Real PipeWire tests need their own runtime dependencies and are distinct from normal unit tests. The module's `native/audio-engine/README.md` describes its source layout and test fixtures.
