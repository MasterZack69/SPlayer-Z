use super::*;

#[napi]
impl AudioPlayer {
    /// Load an audio source at an optional starting position and return full metadata.
    /// File reading and stream opening run on a blocking thread, checking generation on commit.
    /// @param source - Local file path or HTTP(S) URL.
    /// @param autoPlay - Whether to start playing immediately (defaults to true).
    /// @param preparedId - Optional prepared preload slot ID.
    /// @param startPosition - Optional decoding start offset in seconds.
    /// @returns Decoded metadata and optional prepared start position.
    #[napi]
    pub async fn load(
        &self,
        source: String,
        #[napi(ts_arg_type = "boolean")] auto_play: Option<bool>,
        prepared_id: Option<String>,
        start_position: Option<f64>,
    ) -> Result<JsMusicMetadata> {
        self.load_at(
            source,
            auto_play.unwrap_or(true),
            prepared_id,
            start_position,
            None,
        )
        .await
    }

    /// 设置封面缓存目录（在 load 前调用一次即可）
    #[napi]
    pub fn set_cover_cache_dir(&self, dir: String) {
        self.inner.lock().set_cover_cache_dir(dir);
    }
}

impl AudioPlayer {
    /// Prepare decoding at an optional start position and commit atomically.
    /// @param source - Local path or authorized stream URL.
    /// @param auto_play - Whether playback should start immediately.
    /// @param prepared_id - Pending standby slot to reuse.
    /// @param start_position - Initial offset in seconds.
    /// @param expected_generation - Generation required when recovering a previous source.
    /// @returns Loaded track metadata.
    pub(super) async fn load_at(
        &self,
        source: String,
        auto_play: bool,
        prepared_id: Option<String>,
        start_position: Option<f64>,
        expected_generation: Option<u64>,
    ) -> Result<JsMusicMetadata> {
        info!(auto_play, remote = source.starts_with("http"), "加载音频源");

        let handle = HttpCancelHandle::new();
        let (
            prepared_playback,
            old_threads,
            token,
            load_token,
            cover_dir,
            normalization_enabled,
            spatial,
            device_id,
            output_generation,
            failure_callback,
            fft,
            equalizer,
            tempo,
            pause_revision,
        ) = {
            let mut player = self.inner.lock();
            if expected_generation
                .is_some_and(|generation| !player.is_load_token_current(generation))
            {
                return Err(Error::from_reason(LOAD_SUPERSEDED_REASON));
            }
            let prepared_playback = player
                .take_prepared(prepared_id.as_deref(), &source)
                .filter(|prepared| {
                    start_position.is_none_or(|start| start == prepared.start_position)
                });
            let (old_threads, token) = player.take_for_async_load(handle.clone());
            let output_generation = player.reserve_output_generation();
            let failure_callback = player.make_failure_callback(output_generation);
            (
                prepared_playback,
                old_threads,
                token,
                player.load_token_handle(),
                player.cover_cache_dir().map(String::from),
                player.is_normalization_enabled(),
                player.spatial,
                player.selected_device().map(String::from),
                output_generation,
                failure_callback,
                player.fft_handle(),
                player.equalizer_handle(),
                player.tempo_handle(),
                player.pause_revision(),
            )
        };

        let source_for_decoder = source.clone();

        let inner = Arc::clone(&self.inner);
        // 解码器及未提交结果均在阻塞线程释放，避免销毁 HTTP 运行时引发崩溃。
        tokio::task::spawn_blocking(move || {
            let result = (|| {
                if let Some(h) = old_threads.join_aux() {
                    let _ = h.join();
                }
                let mut prepared_playback = prepared_playback;
                let mut prepared = if prepared_playback.is_none() {
                    Some(decoder::prepare_decode(
                        &source_for_decoder,
                        cover_dir.as_deref(),
                        handle.clone(),
                    )?)
                } else {
                    None
                };
                if load_token.load(std::sync::atomic::Ordering::Acquire) != token {
                    anyhow::bail!(LOAD_SUPERSEDED_REASON);
                }
                let rate = if let Some(ready) = &prepared_playback {
                    ready.metadata.original_sample_rate
                } else {
                    prepared.as_ref().unwrap().original_sample_rate()
                };
                let output = output::AudioOutput::new(
                    device_id.as_deref(),
                    Some(rate),
                    output_generation,
                    failure_callback,
                )?;
                let buffer = prepared_playback
                    .as_ref()
                    .map(|ready| Arc::clone(&ready.shared));
                let (output, shared, playback) =
                    PlaybackHandle::prepare_with_buffer(output, fft, buffer)?;
                shared.set_normalization_enabled(normalization_enabled);
                if let Some(mut ready) = prepared_playback.take() {
                    if Arc::ptr_eq(&shared, &ready.shared) {
                        shared.set_preloading(false);
                        let decode_handle = ready.decoder.take().unwrap();
                        return Ok((
                            ready.metadata.clone(),
                            decode_handle,
                            shared,
                            output,
                            playback,
                            ready.cancel.clone(),
                            Arc::clone(&ready.equalizer),
                            Arc::clone(&ready.tempo),
                            Some(ready.start_position),
                        ));
                    }
                    // Re-decode using the final negotiated device sample rate.
                    drop(ready);
                    prepared = Some(decoder::prepare_decode(
                        &source_for_decoder,
                        cover_dir.as_deref(),
                        handle,
                    )?);
                }
                if let (Some(prepared), Some(position)) = (&mut prepared, start_position) {
                    prepared.seek_start(position)?;
                }
                equalizer
                    .lock()
                    .set_output_format(output.sample_rate(), output.channels());
                equalizer.lock().reset_state();
                tempo
                    .lock()
                    .set_output_format(output.sample_rate(), output.channels());
                tempo.lock().reset();
                let (metadata, decode_handle, cancel) = decoder::start_prepared_decode(
                    prepared
                        .unwrap()
                        .with_spatial_audio(&source_for_decoder, spatial),
                    Arc::clone(&shared),
                    Arc::clone(&equalizer),
                    Arc::clone(&tempo),
                )?;
                Ok::<_, anyhow::Error>((
                    metadata,
                    decode_handle,
                    shared,
                    output,
                    playback,
                    cancel,
                    equalizer,
                    tempo,
                    start_position,
                ))
            })();

            let (
                metadata,
                decode_handle,
                shared,
                output,
                playback,
                cancel,
                equalizer,
                tempo,
                prepared_position,
            ) = match result {
                Ok(result) => result,
                Err(error) => {
                    let mut player = inner.lock();
                    if !player.is_load_token_current(token) {
                        return Err(Error::from_reason(LOAD_SUPERSEDED_REASON));
                    }
                    player.clear_pending_load(token);
                    player.enter_paused_for_recovery();
                    return Err(error).into_napi();
                }
            };

            let returned_meta = {
                let mut player = inner.lock();
                if player.is_load_token_current(token) {
                    player.replace_dsp(equalizer, tempo);
                }
                let auto_play = auto_play && pause_revision == player.pause_revision();
                player
                    .commit_loaded(
                        token,
                        &source,
                        auto_play,
                        crate::player::LoadedPlayback {
                            start_position: prepared_position.unwrap_or(0.0),
                            metadata,
                            decode_handle,
                            shared,
                            output,
                            playback,
                            cancel,
                        },
                    )
                    .into_napi()?
            };

            match returned_meta {
                Some(meta) => {
                    let mut meta = Self::meta_to_js(meta);
                    meta.prepared_position = prepared_position;
                    Ok(meta)
                }
                None => Err(Error::from_reason(LOAD_SUPERSEDED_REASON)),
            }
        })
        .await
        .map_err(|e| Error::from_reason(format!("load task join error: {e}")))?
    }

    /// Convert decoded metadata for normal loads and prepared transitions.
    /// @param meta - Metadata read from the selected source.
    /// @returns Playback metadata for the main process.
    pub(super) fn meta_to_js(meta: crate::metadata::AudioMetadata) -> JsMusicMetadata {
        JsMusicMetadata {
            prepared_position: None,
            title: meta.title,
            explicit: meta.explicit,
            artist: meta.artist,
            album: meta.album,
            genre: meta.genre,
            comment: meta.comment,
            duration: meta.duration_secs,
            sample_rate: meta.sample_rate,
            channels: meta.channels as u32,
            original_sample_rate: meta.original_sample_rate,
            bits_per_sample: meta.bits_per_sample,
            bit_rate: meta.bit_rate,
            codec: meta.codec,
            embedded_lyric: meta.embedded_lyric,
            external_lyrics: meta
                .external_lyrics
                .into_iter()
                .map(|l| JsExternalLyric {
                    format: l.format,
                    path: l.path,
                })
                .collect(),
            cover: meta.cover,
        }
    }
}
