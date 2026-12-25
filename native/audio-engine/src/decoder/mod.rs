pub(crate) mod input;
mod processing;
pub(crate) mod reader;
pub(crate) mod spatial;
use processing::run_dsp_safely;
use reader::{build_resamplers, open_source, run_decoding_loop, seek_reader};

pub(crate) mod buffer;
pub(crate) mod source;
pub(crate) mod tail;
pub(crate) mod transition_source;

use std::fs::File;
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::Duration;

use anyhow::{ensure, Context, Result};
use ffmpeg_audio::{
    AudioError, AudioReader, HttpAudioSource, HttpCancelHandle, ResampleOptions, Resampler,
    SeekMode,
};
use parking_lot::Mutex;
use tracing::debug;

use crate::decoder::buffer::{AudioChunk, Shared};
use crate::dsp::equalizer::Equalizer;
use crate::dsp::loudness::LoudnessAnalyzer;
use crate::dsp::tempo::StretchProcessor;
use crate::error::{AudioErrorKind, AudioResultExt};
use crate::metadata::{self, AudioMetadata};
use crate::priority;

/// 无输出设备信息时初始化 DSP 使用的默认声道数
pub const DEFAULT_OUTPUT_CHANNELS: u16 = 2;

/// 播放输出默认采样率
pub const DEFAULT_TARGET_SAMPLE_RATE: u32 = 48_000;

/// FFT 计算所需的目标采样率
pub const FFT_TARGET_SAMPLE_RATE: u32 = 48_000;

/// FFT 始终分析双声道视图，与真实播放输出声道链路相互独立
const FFT_CHANNELS: u16 = 2;

enum RenderPath {
    Standard(Box<(Resampler, Resampler)>),
    Spatial(Box<spatial::SpatialDecoder>),
}

/// The active decoder and converters move between workers only after a seek joins the old one.
pub struct DecoderData {
    path: RenderPath,
    reader: AudioReader,
    /// 网络中断句柄仅由远端源持有，stop() 取消后可在 seek 前重置
    cancel_handle: Option<HttpCancelHandle>,
    input_failure: Arc<Mutex<Option<AudioErrorKind>>>,
}

/// 已打开且完成元数据读取的音源，等待按实际输出流采样率创建重采样器
pub struct PreparedDecoder {
    spatial: Option<(String, spatial::SpatialAudioSettings)>,
    position: f64,
    reader: AudioReader,
    metadata: AudioMetadata,
    replay_gain_db: Option<f32>,
    cancel_handle: Option<HttpCancelHandle>,
    input_failure: Arc<Mutex<Option<AudioErrorKind>>>,
}

impl PreparedDecoder {
    /// Capture settings only for local sources that could use a headphone renderer.
    /// @param source - Original file path or streaming URL.
    /// @param settings - Player preferences for this load.
    /// @returns The prepared decoder with an optional local rendering request.
    pub(crate) fn with_spatial_audio(
        mut self,
        source: &str,
        settings: spatial::SpatialAudioSettings,
    ) -> Self {
        if self.cancel_handle.is_none() && settings.enabled {
            self.spatial = Some((source.to_owned(), settings));
        }
        self
    }

    /// CUE preload seeks to the sub-track start so buffered PCM is ready on transition.
    /// @param position_secs - Target start offset in seconds.
    /// @returns `Ok(())` on success, or an error preserving the input failure kind.
    pub fn seek_start(&mut self, position_secs: f64) -> Result<()> {
        if position_secs > 0.0 {
            seek_reader(&mut self.reader, &self.input_failure, position_secs)?;
            self.position = position_secs;
        }
        Ok(())
    }

    /// 音源原始采样率，用于输出流采样率协商（设备支持时按精确采样率打开）
    pub fn original_sample_rate(&self) -> u32 {
        self.metadata.original_sample_rate
    }
}

/// 统一结束解码线程；panic 属于源错误，但仍需结束 source 迭代
fn finish_decode_thread(shared: &Shared, panicked: bool) {
    if panicked {
        shared.mark_decode_failed();
    }
    shared.mark_eof();
}

fn run_decode_safely(shared: &Shared, decode: impl FnOnce()) {
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(decode));
    finish_decode_thread(shared, result.is_err());
}

/// Open an audio source and prepare its metadata before starting playback.
///
/// @param source - Local audio path or HTTP(S) streaming URL.
/// @param cover_cache_dir - Optional destination for the cover thumbnail.
/// @param cancel_handle - Handle used to cancel network reads.
/// @returns An opened decoder with metadata ready for the player.
pub fn prepare_decode(
    source: &str,
    cover_cache_dir: Option<&str>,
    cancel_handle: HttpCancelHandle,
) -> Result<PreparedDecoder> {
    let (reader, cancel_handle, input_failure) = open_source(source, cancel_handle)?;

    let info = reader.source_info();
    let duration_secs = reader.duration().map(|d| d.as_secs_f64()).unwrap_or(0.0);
    let stream_info = metadata::extract_stream_info(info);
    ensure!(stream_info.channels > 0, "源音频没有有效声道");
    let source_channels = u16::try_from(stream_info.channels).context("源音频声道数超出范围")?;
    let codec = info.codec_name.clone().unwrap_or_default();

    let raw_metadata = reader.metadata();
    let tags = metadata::extract_tags(&raw_metadata);
    let cover =
        cover_cache_dir.and_then(|dir| metadata::extract_cover_thumbnail(&reader, source, dir));
    let cover_raw = metadata::read_attached_pic(&reader, source);
    let embedded_lyric = metadata::extract_embedded_lyric(&raw_metadata);
    let external_lyrics = metadata::find_all_external_lyrics(source);
    let replay_gain_db = metadata::extract_replay_gain(&raw_metadata);

    let metadata = AudioMetadata {
        title: tags.title,
        explicit: tags.explicit,
        artist: tags.artist,
        album: tags.album,
        genre: tags.genre,
        comment: tags.comment,
        duration_secs,
        sample_rate: stream_info.sample_rate,
        channels: source_channels,
        original_sample_rate: stream_info.sample_rate,
        bits_per_sample: stream_info.bits_per_sample,
        bit_rate: stream_info.bit_rate,
        codec,
        embedded_lyric,
        external_lyrics,
        cover,
        cover_raw,
    };

    Ok(PreparedDecoder {
        spatial: None,
        position: 0.0,
        reader,
        metadata,
        replay_gain_db,
        cancel_handle,
        input_failure,
    })
}

/// Start a decoder and DSP worker for the negotiated output format.
/// @param prepared - Source, metadata and captured rendering preferences.
/// @param shared - Bounded playback queues and output format.
/// @param equalizer - Current equalizer state.
/// @param tempo - Current speed and pitch state.
/// @returns Track metadata, worker handle and optional network cancellation handle.
pub fn start_prepared_decode(
    prepared: PreparedDecoder,
    shared: Arc<Shared>,
    equalizer: Arc<Mutex<Equalizer>>,
    tempo: Arc<Mutex<StretchProcessor>>,
) -> Result<(
    AudioMetadata,
    JoinHandle<DecoderData>,
    Option<HttpCancelHandle>,
)> {
    let PreparedDecoder {
        spatial,
        position,
        reader,
        mut metadata,
        replay_gain_db,
        cancel_handle,
        input_failure,
    } = prepared;
    let target_rate = shared.sample_rate();
    metadata.sample_rate = target_rate;

    if let Some(db) = replay_gain_db {
        shared.set_normalization_gain(metadata::db_to_linear(db));
    }
    if let Some(handle) = &cancel_handle {
        shared.bind_cancel_handle(handle.clone());
    }

    let spatial = spatial.and_then(|(path, settings)| {
        match spatial::SpatialDecoder::open(&path, &reader, &metadata, settings, &shared, position)
        {
            Ok(decoder) => decoder,
            Err(error) => {
                tracing::warn!(%error, "Headphone rendering unavailable, using standard playback");
                None
            }
        }
    });
    let path = if let Some(decoder) = spatial {
        let _ = shared.spatial_mode.set(decoder.mode);
        RenderPath::Spatial(decoder)
    } else {
        RenderPath::Standard(Box::new(build_resamplers(
            &reader,
            target_rate,
            shared.channels(),
        )?))
    };
    let data = DecoderData {
        path,
        reader,
        cancel_handle: cancel_handle.clone(),
        input_failure,
    };

    let handle = thread::Builder::new()
        .name("audio-decoder".to_string())
        .spawn(move || {
            priority::boost_current_audio_thread("audio-decoder");
            let mut data = data;
            let dsp_shared = Arc::clone(&shared);
            let dsp_handle = thread::Builder::new()
                .name("audio-dsp".to_string())
                .spawn(move || run_dsp_safely(dsp_shared, equalizer, tempo));
            let Ok(dsp_handle) = dsp_handle else {
                shared.mark_decode_failed();
                shared.mark_output_eof();
                return data;
            };
            run_decode_safely(&shared, || {
                run_decoding_loop(&mut data, &shared);
            });
            if dsp_handle.join().is_err() {
                shared.mark_decode_failed();
                shared.mark_output_eof();
            }
            data
        })
        .context("启动解码线程失败")
        .with_audio_kind(AudioErrorKind::DecodeFailed)?;

    Ok((metadata, handle, cancel_handle))
}

/// Resume the selected rendering path after a seek.
/// @param data - Repositioned decoder and converters.
/// @param shared - New playback buffers.
/// @param equalizer - Active equalizer state.
/// @param tempo - Active speed and pitch state.
/// @returns Worker that owns the resumed decoder.
pub fn resume_decode(
    data: DecoderData,
    shared: Arc<Shared>,
    equalizer: Arc<Mutex<Equalizer>>,
    tempo: Arc<Mutex<StretchProcessor>>,
) -> Result<JoinHandle<DecoderData>> {
    if let RenderPath::Spatial(decoder) = &data.path {
        let _ = shared.spatial_mode.set(decoder.mode);
    }
    if let Some(handle) = data.cancel_handle() {
        shared.bind_cancel_handle(handle);
    }
    thread::Builder::new()
        .name("audio-decoder".to_string())
        .spawn(move || {
            priority::boost_current_audio_thread("audio-decoder");
            let mut data = data;
            let dsp_shared = Arc::clone(&shared);
            let dsp_handle = thread::Builder::new()
                .name("audio-dsp".to_string())
                .spawn(move || run_dsp_safely(dsp_shared, equalizer, tempo));
            let Ok(dsp_handle) = dsp_handle else {
                shared.mark_decode_failed();
                shared.mark_output_eof();
                return data;
            };
            run_decode_safely(&shared, || {
                run_decoding_loop(&mut data, &shared);
            });
            if dsp_handle.join().is_err() {
                shared.mark_decode_failed();
                shared.mark_output_eof();
            }
            data
        })
        .context("启动解码线程失败")
        .with_audio_kind(AudioErrorKind::DecodeFailed)
}

#[cfg(test)]
#[path = "tests/mod.rs"]
mod tests;
