use std::sync::Arc;

use crate::decoder::buffer::Shared;
use crate::error::AudioErrorKind;

/// 播放器推送给 JS 侧的事件类型
#[derive(Clone, Debug)]
pub enum PlayerEvent {
    /// 状态变化
    StateChanged { state: PlayerState },
    /// 播放结束
    Ended,
    /// Audio source failed due to stream interruption or expired auth/URL.
    SourceError { reason: String, position: f64 },
    /// 位置更新（秒）—— 由内部定时器推送
    Position { position: f64, duration: f64 },
    /// Active transition state change on the real-time output stream.
    TransitionChanged {
        active: bool,
        mode: String,
        reason: Option<String>,
        fade_seconds: Option<f64>,
    },
    /// FFT 频谱数据推送
    FftData { ldata: Vec<f32>, rdata: Vec<f32> },
    /// 输出流停滞（输出回调长时间未消费样本，需要外部重建输出）
    OutputStalled,
    /// 输出流在运行期失效（CPAL 流错误），由 JS 侧触发输出重建
    OutputFailed,
}

/// 事件发射器类型（跨线程安全）
pub type EventEmitter = Arc<dyn Fn(PlayerEvent, u64) + Send + Sync>;

/// Determine the completion event from the decoder failure kind and current position.
/// @param shared - Shared decoder state for the active track.
/// @param duration - Track duration in seconds (0 when unknown).
/// @param position - Playback position when consumption ended, in seconds.
/// @returns `Ended` when complete or within the trailing 3s decode tolerance, otherwise `SourceError`.
pub(super) fn playback_completion_event(
    shared: &Shared,
    duration: f64,
    position: f64,
) -> PlayerEvent {
    match shared.decode_failure() {
        // Tolerate trailing decode corruption near EOF while routing explicit input faults to recovery.
        Some(AudioErrorKind::DecodeFailed) if duration > 0.0 && duration - position <= 3.0 => {
            PlayerEvent::Ended
        }
        Some(kind) => PlayerEvent::SourceError {
            reason: kind.napi_reason("播放期间输入中断"),
            position,
        },
        None => PlayerEvent::Ended,
    }
}

/// 播放状态
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum PlayerState {
    Idle,
    Playing,
    Paused,
    Stopped,
}
