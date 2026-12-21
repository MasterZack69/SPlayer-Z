use super::input::{AudioInput, ObservedInput};
use super::*;

impl DecoderData {
    /// Reposition the active decoder and clear delayed audio.
    /// @param position_secs - Target position in seconds.
    pub fn seek(&mut self, position_secs: f64) -> Result<()> {
        if let Some(handle) = &self.cancel_handle {
            handle.reset();
        }
        match &mut self.path {
            RenderPath::Standard(converters) => {
                let (player, fft) = converters.as_mut();
                seek_reader(&mut self.reader, &self.input_failure, position_secs)?;
                player.flush()?;
                fft.flush()?;
            }
            RenderPath::Spatial(spatial) => {
                if !spatial.uses_packets() {
                    seek_reader(&mut self.reader, &self.input_failure, position_secs)?;
                }
                spatial.seek(position_secs)?;
            }
        }
        Ok(())
    }

    /// 获取网络中断句柄，恢复解码时绑定到新的共享状态
    pub fn cancel_handle(&self) -> Option<HttpCancelHandle> {
        self.cancel_handle.clone()
    }

    /// Reconfigure the device converter while preserving the FFT sample rate.
    /// @param sample_rate - New device sample rate.
    /// @param channels - New device channel count.
    pub fn reconfigure_player_output(&mut self, sample_rate: u32, channels: u16) -> Result<()> {
        match &mut self.path {
            RenderPath::Standard(converters) => {
                converters.0 = build_player_resampler(&self.reader, sample_rate, channels)?;
            }
            RenderPath::Spatial(spatial) => spatial.reconfigure(sample_rate, channels)?,
        }
        Ok(())
    }
}

/// Try accurate seeking first and fall back to coarse seeking while preserving input failures.
/// @param reader - Active audio reader.
/// @param failure - Shared slot capturing transport failures from `ObservedInput`.
/// @param position - Target position in seconds.
/// @returns `Ok(())` on success, or the underlying error tagged with `AudioErrorKind`.
pub(super) fn seek_reader(
    reader: &mut AudioReader,
    failure: &Mutex<Option<AudioErrorKind>>,
    position: f64,
) -> Result<()> {
    let target = Duration::try_from_secs_f64(position)?;
    failure.lock().take();
    let first = reader.seek(target, SeekMode::Accurate);
    if first.is_ok() {
        return Ok(());
    }
    if let Some(kind) = failure.lock().take() {
        return first.map_err(Into::into).with_audio_kind(kind);
    }
    let second = reader.seek(target, SeekMode::Coarse);
    let kind = failure
        .lock()
        .take()
        .unwrap_or(AudioErrorKind::DecodeFailed);
    second.map_err(Into::into).with_audio_kind(kind)
}

/// Open a local file or HTTP(S) stream with observed input error tracking.
/// @param source - Local file path or HTTP(S) URL.
/// @param cancel_handle - Abort handle for HTTP requests.
/// @returns Reader, optional HTTP cancel handle, and shared input failure slot.
pub(crate) fn open_source(
    source: &str,
    cancel_handle: HttpCancelHandle,
) -> Result<(
    AudioReader,
    Option<HttpCancelHandle>,
    Arc<Mutex<Option<AudioErrorKind>>>,
)> {
    open_source_inspecting(source, cancel_handle, |_| Ok(()))
}

/// Open a decoder after inspecting the buffered input.
/// @param source - Local path or authorized HTTP source.
/// @param cancel_handle - Shared network cancellation handle.
/// @param inspect - Callback that restores the input position after reading the header.
/// @returns The reader, cancellation handle and input error slot.
pub(crate) fn open_source_inspecting(
    source: &str,
    cancel_handle: HttpCancelHandle,
    inspect: impl FnOnce(&mut dyn ffmpeg_audio::decode::io::ReadSeek) -> std::io::Result<()>,
) -> Result<(
    AudioReader,
    Option<HttpCancelHandle>,
    Arc<Mutex<Option<AudioErrorKind>>>,
)> {
    let failure = Arc::new(Mutex::new(None));
    let remote = source.starts_with("http://") || source.starts_with("https://");
    let (reader, cancel) = if remote {
        let http = HttpAudioSource::new_with_cancel_handle(source, &cancel_handle)?;
        let input = ObservedInput {
            inner: http,
            failure: Arc::clone(&failure),
            remote,
        };
        let mut input = AudioInput::new(input)?;
        inspect(&mut input)?;
        let reader = AudioReader::new(input);
        (reader, Some(cancel_handle))
    } else {
        let file = File::open(source).with_context(|| format!("打开本地文件失败: {source}"))?;
        let input = ObservedInput {
            inner: file,
            failure: Arc::clone(&failure),
            remote,
        };
        let mut input = AudioInput::new(input)?;
        inspect(&mut input)?;
        let reader = AudioReader::new(input);
        (reader, None)
    };

    let reader = reader.context("打开音频失败").or_else(|error| {
        let kind = failure
            .lock()
            .take()
            .unwrap_or(AudioErrorKind::DecodeFailed);
        Err(error).with_audio_kind(kind)
    })?;
    Ok((reader, cancel, failure))
}

fn build_player_resampler(
    reader: &AudioReader,
    target_rate: u32,
    target_channels: u16,
) -> Result<Resampler> {
    let player_opts = ResampleOptions::new()
        .sample_rate(target_rate as i32)
        .channels(i32::from(target_channels))
        .format::<f32>();
    reader
        .build_resampler(player_opts)
        .with_context(|| "构建播放重采样器失败")
}

pub(super) fn build_resamplers(
    reader: &AudioReader,
    target_rate: u32,
    target_channels: u16,
) -> Result<(Resampler, Resampler)> {
    let player_resampler = build_player_resampler(reader, target_rate, target_channels)?;

    let fft_opts = ResampleOptions::new()
        .sample_rate(FFT_TARGET_SAMPLE_RATE as i32)
        .channels(i32::from(FFT_CHANNELS))
        .format::<f32>();
    let fft_resampler = reader
        .build_resampler(fft_opts)
        .with_context(|| "构建 FFT 重采样器失败")?;

    Ok((player_resampler, fft_resampler))
}

impl DecoderData {
    /// Produce one block for the device and spectrum from the same audio frame.
    /// @param player - Pooled playback samples.
    /// @param fft - Pooled analysis samples.
    /// @returns True when the final delayed samples have been emitted.
    fn read_block(&mut self, player: &mut Vec<f32>, fft: &mut Vec<f32>) -> Result<bool> {
        let (player_resampler, fft_resampler) = match &mut self.path {
            RenderPath::Spatial(spatial) => return spatial.read(&mut self.reader, player, fft),
            RenderPath::Standard(converters) => converters.as_mut(),
        };
        let frame = match self.reader.receive_frame() {
            Ok(frame) => frame,
            Err(AudioError::Eof) => None,
            Err(error) => return Err(error.into()),
        };
        player_resampler.process::<f32>(frame.as_ref())?;
        fft_resampler.process::<f32>(frame.as_ref())?;
        player.extend_from_slice(player_resampler.output_as::<f32>());
        fft.extend_from_slice(fft_resampler.output_as::<f32>());
        Ok(frame.is_none())
    }
}

/// Feed the bounded DSP queue while observing input failures, cancellation and replay gain.
/// @param data - Decoder and converters retained across seeks.
/// @param shared - Playback buffers and control flags.
pub(super) fn run_decoding_loop(data: &mut DecoderData, shared: &Shared) {
    let has_replay_gain = (shared.normalization_gain() - 1.0).abs() > f32::EPSILON;
    let mut loudness = LoudnessAnalyzer::new(shared.sample_rate(), shared.channels());
    loudness.set_has_replay_gain(has_replay_gain);

    while shared.wait_for_space() {
        let mut player_samples = shared.take_player_buffer();
        let mut fft_samples = shared.take_fft_buffer();
        let result = data.read_block(&mut player_samples, &mut fft_samples);
        if shared.is_stopping() {
            return;
        }
        if !matches!(result, Ok(false)) {
            if let Some(kind) = data.input_failure.lock().take() {
                shared.mark_decode_failure(kind);
                return;
            }
        }
        let eof = match result {
            Ok(eof) => eof,
            Err(error) => {
                debug!(%error, "Audio decoding failed");
                shared.mark_decode_failed();
                return;
            }
        };
        if player_samples.is_empty() && fft_samples.is_empty() {
            shared.recycle_player_buffer(player_samples);
            shared.recycle_fft_buffer(fft_samples);
        } else {
            if shared.is_normalization_enabled() && !player_samples.is_empty() {
                let gain = if has_replay_gain {
                    shared.normalization_gain()
                } else {
                    loudness.process(&player_samples)
                };
                if (gain - 1.0).abs() > f32::EPSILON {
                    for sample in &mut player_samples {
                        *sample *= gain;
                    }
                }
            }
            shared.push(AudioChunk {
                source_sample_count: player_samples.len() as u64,
                player_samples,
                fft_samples,
            });
        }
        if eof {
            return;
        }
    }
}

#[cfg(test)]
#[path = "tests/reader.rs"]
mod tests;
