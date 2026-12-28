//! FFmpeg 音频解码 + CPAL 播放 + FFT 频谱分析。
//! 通过 NAPI-RS 暴露给 Node.js，作为 Electron 主进程的原生模块。

#[cfg(not(all(
    target_os = "linux",
    any(target_arch = "x86_64", target_arch = "aarch64")
)))]
compile_error!("SPlayer supports only x86_64 and aarch64 Linux");

mod analysis;
mod analysis_levels;
mod analysis_music;
mod analysis_verdict;
mod bindings;
mod decoder;
mod dsp;
mod error;
mod flac_checksum;
mod logger;
mod metadata;
mod output;
mod player;
mod priority;
mod scanner;

#[cfg(test)]
mod tests;

pub use bindings::*;
