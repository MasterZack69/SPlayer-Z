use std::sync::Once;

use napi::bindgen_prelude::Error;
use napi_derive::napi;
use tracing::info;

mod analysis;
mod player;
mod scanner;
mod tags;

pub use analysis::*;
pub use player::*;
pub use scanner::*;
pub use tags::*;

/// anyhow::Error -> napi::Error unified conversion.
///
/// Classified via `AudioErrorKind::classify` and tagged with `[CODE]` so JS can branch on errors.
trait IntoNapiResult<T> {
    fn into_napi(self) -> napi::Result<T>;
}

impl<T> IntoNapiResult<T> for anyhow::Result<T> {
    fn into_napi(self) -> napi::Result<T> {
        self.map_err(|err| {
            let classified = crate::error::AudioErrorKind::classify(&err);
            Error::from_reason(classified.napi_reason(format_args!("{err:#}")))
        })
    }
}

/// 初始化原生日志系统。重复调用是无害的（HMR 重载时主进程可能多次注入）
#[napi]
pub fn init_logger(log_dir: String, is_dev: bool) {
    static INIT: Once = Once::new();
    INIT.call_once(|| {
        crate::logger::init_logger(&log_dir, is_dev);
        ffmpeg_audio::log::set_log_level(ffmpeg_audio::sys::LogLevel::Fatal);
        info!(log_dir, is_dev, "audio-engine 日志系统已初始化");
    });
}
