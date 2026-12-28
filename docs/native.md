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

## Linux media controls

Clearing the queue or removing its last entry publishes `Stopped` to MPRIS, clears the track metadata, resets the position to zero and deletes temporary artwork. Pausing and switching tracks keep the media session visible.

Run `dbus-run-session -- cargo test --locked -p media-ctrl -- --include-ignored` to check the MPRIS state changes on a private session bus.

## Audio architecture

`audio-engine` decodes through `ffmpeg_audio` and outputs through **CPAL**, with Linux PipeWire/PulseAudio support. Only x86_64 and aarch64 Linux are supported; the obsolete WASAPI, CoreAudio, Windows taskbar, and recognition capture modules have been removed. DSP includes equalization, normalization, speed/pitch processing, limiting, and FFT.

Loading and cancellation use generation ownership so a late decoder result cannot replace a newer track. Streaming HTTP sources and authentication resolution must preserve cancellation and avoid exposing credentials to the renderer.

Track analysis uses a separate FFmpeg decoder on a Rust worker thread, leaving playback state untouched. The native worker returns a bounded linear-frequency spectrogram, level measurements, format details, and an observed upper spectral band. Its Rust verdict adapts [Specty's](https://github.com/RoTatsuLabs/Specty) fixed 4096-point authentication spectrum, section agreement, cutoff signs, quiet-passage noise floor, top-band peak hold, effective bit depth, and exact upsampling fingerprints. Following Specty's November 2026 reassurance rule, an uncorroborated cutoff or roll-off is shown as Lossless with its frequency retained as an observation. Verified high-resolution audio also appears under Lossless. The track report retains the evidence for high-resolution detail. Files with too little audible signal remain Unclear. The noise-floor and upsampling checks originate from [Mornye](https://github.com/mornyeapp/Mornye). Main-process IPC resolves authorized media-server sources and keeps authenticated URLs out of the renderer.

Analysis follows [Specty’s Atmos verdict](https://github.com/RoTatsuLabs/Specty/blob/30b70629e87452db4537af0336eb5ab6020c79e4/core/audio/src/main/kotlin/com/rotatsulabs/specty/audio/AuthenticityAnalyzer.kt#L269-L281). The scanner and analyzer check FFmpeg’s selected E-AC-3 or TrueHD profile. For MP4 audio without an Atmos profile, they also check the selected E-AC-3 track’s `dec3` box for the [JOC flag](https://github.com/RoTatsuLabs/Specty/blob/30b70629e87452db4537af0336eb5ab6020c79e4/core/audio/src/main/kotlin/com/rotatsulabs/specty/audio/AtmosProbe.kt). Confirmed Atmos gets a format confidence of 99. The report retains measured levels, spectrum, cutoff and section counts without inferring lossy origin, upsampling or high-resolution detail.

Analyze All processes up to three tracks at a time. Pause lets dispatched tracks finish and keeps their results. Resume continues with the remaining tracks from the same library snapshot, skipping removed or replaced entries.

The library database keeps successful local verdicts across restarts, even when Linux renumbers drives at boot. SPlayer-Z verifies the path, inode, file size, modification and change timestamps, CUE range, and analyzer revision before reusing a result. It checks older reports against their original device-dependent keys and saves the verified identity for future launches.

Each analyzed library track or CUE range can keep its full report in the configured cache directory, including a 192 KiB spectrogram. The main process reads reports on demand by file version and removes unreferenced files when it first opens the cache. Clearing analysis or all file caches in Settings removes reports, saved verdicts and session results. Outstanding measurements cannot repopulate the cleared cache. Changing the cache directory preserves the database verdicts. Opening a missing report measures that track again.

The main process keeps up to 16,384 recent verdicts in memory. Up to 256 temporary reports can be kept for tracks outside the local library. Server results last for the current session. Bulk and detail requests share active measurements.

Opening a report or running Analyze All checks the current local audio file before reusing a result. For CUE tracks, this check uses the underlying audio file. Select **Failed** to find tracks that could not be analyzed. Open a track or run Analyze All to retry it. A successful retry replaces the failure with the new verdict.

For whole 16-bit or 24-bit mono and stereo FLAC streams, analysis compares the decoded samples with the stored MD5 when present. A mismatch takes precedence over the spectral verdict and displays **Damaged**. Analysis also flags local filenames whose extension identifies a different codec.

JavaScript-facing times are milliseconds. Rust works in seconds internally; conversion occurs at the main-process boundary.

## Headphone rendering

The audio engine links [Omniphony v0.8.0](https://github.com/mgth/Omniphony/tree/v0.8.0) and the Dolby family of [Harletty Bridge v0.10.0](https://github.com/harletty/harletty-bridge/tree/v0.10.0) directly. The app supplies the renderer configuration and a single in-process bridge. It starts no external process, bridge discovery or network control service. Cargo pins the shared bridge ABI and the matching TrueHD and OAMD decoder revisions. Nix resolves Harletty’s sibling workspace paths when vendoring those revisions. License notices ship in `public/licenses/spatial/`.

For local E-AC-3 and TrueHD, the decoder probes up to 64 compressed packets and retains the first rendered audio. The Dolby bridge renders detected objects and TrueHD Atmos presentations that use only fixed channels. Ordinary channel mixes use FFmpeg and opt-in headphone rendering. Failed initialization falls back to the original reader. Both paths feed the existing bounded DSP queues, output limiter and spectrum analysis. Each active or preloaded decoder owns its render history. Seeking clears delayed samples and prerolls compressed packets to recover object state.

For KEMAR Atmos playback, the decoder applies a −8.5 dB high shelf at 2.1 kHz to the rendered stereo pair before resampling. The reference is FFmpeg’s `treble=f=2100:g=-8.5:t=q:w=0.7071:precision=f64`. Seeking resets both channels and uses the decoded preroll to warm the filter. Synthetic and ordinary surround or stereo renders bypass this correction.

To run the optional Atmos regression, point `SPLAYER_JOC_FIXTURE` at `harletty/tests/fixtures/joc_atmos_1s.eac3` from the pinned Harletty checkout, then run `cargo test -p audio-engine --locked spatial_joc -- --ignored`.

To check channel-based TrueHD Atmos, remux the pinned truehdd checkout’s `truehd/tests/assets/fba_atmos_cbi.mlp` with `ffmpeg -f truehd -i fba_atmos_cbi.mlp -c:a copy cbi.mka`. Set `SPLAYER_TRUEHD_FIXTURE` to the absolute path of `cbi.mka` and run `cargo test -p audio-engine --locked spatial_truehd -- --ignored`.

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
