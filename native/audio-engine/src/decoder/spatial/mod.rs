//! Local headphone rendering. All session state belongs to a single decoder, including preloads.
mod joc;
mod kemar;
mod output;
mod packets;

use super::{
    AudioMetadata, AudioReader, ResampleOptions, Resampler, Shared, FFT_TARGET_SAMPLE_RATE,
};
use anyhow::{ensure, Result};
use bridge_api::{RChannelLabel, RDecodedFrame};
use kemar::KemarShelf;
use napi_derive::napi;
use orender_engine::{
    bridge_loader::{BridgeLibs, LoadedBridge},
    engine::{Engine, RenderedAudio},
    renderer_build::{
        build_spatial_renderer, seed_runtime_state_from_render_config, SpatialRendererParams,
    },
};
use output::Output;
pub(crate) use packets::probe_atmos;
use packets::Packets;
use renderer::{
    config::{BinauralConfig, ReflectionsConfig, RenderConfig, ReverbConfig},
    speaker_layout::SpeakerLayout,
};
use std::sync::OnceLock;

#[napi(object)]
#[derive(Clone, Copy, Default, PartialEq)]
pub struct SpatialAudioSettings {
    pub enabled: bool,
    pub stereo: bool,
    pub multichannel: bool,
    pub synthetic_hrtf: bool,
    pub reflections: bool,
    pub reverb: bool,
}

enum Input {
    Dolby(Packets),
    Pcm {
        resampler: Box<Resampler>,
        frame: RDecodedFrame,
    },
}

pub(super) struct SpatialDecoder {
    pub(super) mode: &'static str,
    engine: Engine,
    input: Input,
    kemar_shelf: Option<KemarShelf>,
    rate: u32,
    player: Output,
    fft: Output,
    samples: Vec<f32>,
    trim_until: i64,
    next_frame: i64,
    ended: bool,
}

/// Construct a headless renderer with one statically linked Dolby bridge.
/// @param config - Per-load headphone preferences.
/// @param codec - FFmpeg codec name.
/// @param rate - Source sample rate.
/// @returns A private two-channel render session.
fn build_engine(config: SpatialAudioSettings, codec: &str, rate: u32) -> Result<Engine> {
    static LIBS: OnceLock<BridgeLibs> = OnceLock::new();
    let libs = LIBS.get_or_init(|| BridgeLibs::single(harletty_dolby_bridge::library()));
    let mut bridge = LoadedBridge::open(libs.clone())?;
    if matches!(codec, "truehd" | "eac3") {
        bridge.configure("input_codec", codec);
    }
    let render = RenderConfig {
        osc: Some(false),
        binaural: Some(BinauralConfig {
            output_mode: Some("binaural".into()),
            hrir_source: Some(
                if config.synthetic_hrtf {
                    "synthetic"
                } else {
                    "saf"
                }
                .into(),
            ),
            reflections: Some(ReflectionsConfig {
                enabled: Some(config.reflections),
                ..Default::default()
            }),
            reverb: Some(ReverbConfig {
                enabled: Some(config.reverb),
                ..Default::default()
            }),
            ..Default::default()
        }),
        ..Default::default()
    };
    let mut renderer = build_spatial_renderer(
        &SpatialRendererParams::from_render_config(Some(&render)),
        SpeakerLayout::preset_7_1_4()?,
        rate,
        bridge.vbap_cartesian_defaults(),
        bridge.preferred_vbap_table_mode(),
        Some(&render),
    )?;
    seed_runtime_state_from_render_config(&renderer.renderer_control(), Some(&render));
    renderer.prepare_speaker_stage()?;
    let engine = Engine::new(bridge, renderer, rate);
    engine.set_channel_render_mode_code(1);
    ensure!(engine.channel_count() == 2, "Expected binaural output");
    Ok(engine)
}

/// Map the default layouts produced by FFmpeg's packed PCM resampler.
/// @param channels - Number of decoded input channels.
/// @returns Labels in FFmpeg channel order for supported layouts.
fn labels(channels: u16) -> Option<&'static [RChannelLabel]> {
    use RChannelLabel::*;
    Some(match channels {
        2 => &[L, R],
        3 => &[L, R, LFE],
        4 => &[L, R, C, Cb],
        5 => &[L, R, C, Lb, Rb],
        6 => &[L, R, C, LFE, Lb, Rb],
        7 => &[L, R, C, LFE, Cb, Ls, Rs],
        8 => &[L, R, C, LFE, Lb, Rb, Ls, Rs],
        _ => return None,
    })
}

impl SpatialDecoder {
    /// Probe Dolby metadata independently of the ordinary reader so fallback starts at the correct sample.
    /// @param path - Local file path.
    /// @param reader - Open FFmpeg decoder for channel-based playback.
    /// @param meta - Original stream information.
    /// @param config - Settings captured for this load.
    /// @param shared - Negotiated playback format and cancellation state.
    /// @param position - Initial playback offset in seconds.
    /// @returns A render session for eligible sources, or None to use ordinary playback.
    pub fn open(
        path: &str,
        reader: &AudioReader,
        meta: &AudioMetadata,
        config: SpatialAudioSettings,
        shared: &Shared,
        position: f64,
    ) -> Result<Option<Box<Self>>> {
        let rate = meta.original_sample_rate;
        let channels = meta.channels;
        let dolby = matches!(meta.codec.as_str(), "eac3" | "truehd");
        let spatialize = if channels == 2 {
            config.stereo
        } else {
            channels > 2 && config.multichannel
        };
        if !config.enabled || (!dolby && !spatialize) || shared.is_stopping() {
            return Ok(None);
        }
        let mut engine = build_engine(config, &meta.codec, rate)?;
        let mut pending = Vec::new();
        let mut atmos_input = None;
        if dolby {
            let mut packets = Packets::open(path)?;
            // Examine a bounded prefix. The compressed format alone does not identify Atmos.
            for _ in 0..64 {
                if shared.is_stopping() {
                    return Ok(None);
                }
                let Some((pts, bytes)) = packets.next()? else {
                    break;
                };
                engine.set_input_pts(pts);
                let blocks = engine.process_raw(bytes)?;
                for block in &blocks {
                    ensure!(
                        block.sample_rate == rate && block.n_channels == 2,
                        "Incompatible Dolby output"
                    );
                    pending.extend_from_slice(&block.samples);
                }
                engine.recycle(blocks);
                if !pending.is_empty() {
                    break;
                }
            }
            // A TrueHD Atmos bed can carry no object metadata at all.
            if !pending.is_empty()
                && ((meta.codec == "truehd" && packets.atmos_profile)
                    || engine.object_count() > 0
                    || engine.source_label().contains("Atmos"))
            {
                tracing::info!(codec = meta.codec, "Binaural Atmos playback");
                atmos_input = Some(packets);
            } else if spatialize {
                // Keep FFmpeg's channel layout and gapless trimming for ordinary Dolby tracks.
                pending.clear();
                engine.reset();
            } else {
                return Ok(None);
            }
        }
        let atmos = atmos_input.is_some();
        let mut kemar_shelf = (atmos && !config.synthetic_hrtf).then(|| KemarShelf::new(rate));
        if let Some(shelf) = &mut kemar_shelf {
            shelf.process(&mut pending);
        }
        let input = if let Some(packets) = atmos_input {
            Input::Dolby(packets)
        } else {
            let Some(labels) = labels(channels) else {
                return Ok(None);
            };
            let resampler = reader.build_resampler(
                ResampleOptions::new()
                    .sample_rate(rate as i32)
                    .channels(i32::from(channels))
                    .format::<f32>(),
            )?;
            Input::Pcm {
                resampler: Box::new(resampler),
                frame: RDecodedFrame {
                    sampling_frequency: rate,
                    sample_count: 0,
                    channel_count: channels.into(),
                    pcm: Default::default(),
                    channel_labels: labels.to_vec().into(),
                    metadata: Default::default(),
                    drc_gain: 1.0,
                    drc_ramp_duration: 0,
                    dialogue_level: Default::default(),
                    is_new_segment: false,
                },
            }
        };
        let mut decoder = Box::new(Self {
            mode: if atmos { "atmos" } else { "binaural" },
            engine,
            input,
            kemar_shelf,
            rate,
            player: Output::new(rate, shared.sample_rate(), shared.channels())?,
            fft: Output::new(rate, FFT_TARGET_SAMPLE_RATE, 2)?,
            samples: pending,
            trim_until: 0,
            next_frame: 0,
            ended: false,
        });
        if atmos && position > 0.0 {
            decoder.seek(position)?;
        }
        Ok(Some(decoder))
    }

    /// @returns Whether the Dolby demuxer owns seeking for this stream.
    pub fn uses_packets(&self) -> bool {
        matches!(self.input, Input::Dolby(_))
    }

    /// Reset render history after seeking, including the queued probe and both rate converters.
    /// @param position - Target position in seconds.
    pub fn seek(&mut self, position: f64) -> Result<()> {
        match &mut self.input {
            Input::Dolby(packets) => {
                let micros = (position * 1_000_000.0).round() as i64;
                packets.seek(micros)?;
                self.trim_until = (position * self.rate as f64).round() as i64;
                self.next_frame = ((position - 0.25).max(0.0) * self.rate as f64).round() as i64;
            }
            Input::Pcm { resampler, .. } => resampler.flush()?,
        }
        self.engine.reset();
        if let Some(shelf) = &mut self.kemar_shelf {
            shelf.reset();
        }
        self.samples.clear();
        self.ended = false;
        self.fft = Output::new(self.rate, FFT_TARGET_SAMPLE_RATE, 2)?;
        self.player.reset()?;
        Ok(())
    }

    /// Update the device converter while keeping the renderer at the source rate.
    /// @param rate - Negotiated device sample rate.
    /// @param channels - Negotiated device channel count.
    pub fn reconfigure(&mut self, rate: u32, channels: u16) -> Result<()> {
        self.player = Output::new(self.rate, rate, channels)?;
        Ok(())
    }

    /// Decode one access unit or drain delayed bridge output at EOF.
    fn read_packet(&mut self) -> Result<()> {
        let Input::Dolby(packets) = &mut self.input else {
            unreachable!()
        };
        let mut blocks = if let Some((pts, bytes)) = packets.next()? {
            self.engine.set_input_pts(pts);
            self.engine.process_raw(bytes)?
        } else {
            let blocks = self.engine.drain()?;
            self.ended = blocks.is_empty();
            blocks
        };
        for block in &mut blocks {
            // Warm the filter with the preroll that append trims from playback.
            if let Some(shelf) = &mut self.kemar_shelf {
                shelf.process(&mut block.samples);
            }
            self.append(block)?;
        }
        self.engine.recycle(blocks);
        Ok(())
    }

    /// Retain the portion of a rendered block after any seek preroll.
    /// @param block - Interleaved renderer output at the source sample rate.
    fn append(&mut self, block: &RenderedAudio) -> Result<()> {
        ensure!(
            block.sample_rate == self.rate && block.n_channels == 2,
            "Spatial format changed"
        );
        let mut skip = 0;
        if self.trim_until > 0 {
            let start = block.input_pts_us.map_or(self.next_frame, |pts| {
                (pts as f64 * self.rate as f64 / 1_000_000.0).round() as i64
            });
            skip = (self.trim_until.saturating_sub(start).max(0) as usize).min(block.n_frames);
            self.next_frame = start.saturating_add(block.n_frames as i64);
            if skip < block.n_frames {
                self.trim_until = 0;
            }
        }
        self.samples.extend_from_slice(&block.samples[skip * 2..]);
        Ok(())
    }

    /// Feed one compressed packet or PCM frame through the renderer and both converters.
    /// @param reader - Reader positioned by the normal seek path.
    /// @param player - Pooled device buffer.
    /// @param fft - Pooled analysis buffer.
    /// @returns True after the converters have drained.
    pub fn read(
        &mut self,
        reader: &mut AudioReader,
        player: &mut Vec<f32>,
        fft: &mut Vec<f32>,
    ) -> Result<bool> {
        if self.samples.is_empty() && !self.ended {
            match &mut self.input {
                Input::Dolby(_) => self.read_packet()?,
                Input::Pcm { resampler, frame } => {
                    let decoded = match reader.receive_frame() {
                        Ok(frame) => frame,
                        Err(ffmpeg_audio::AudioError::Eof) => None,
                        Err(error) => return Err(error.into()),
                    };
                    self.ended = decoded.is_none();
                    resampler.process::<f32>(decoded.as_ref())?;
                    let samples = resampler.output_as::<f32>();
                    if !samples.is_empty() {
                        frame.sample_count = samples.len() as u32 / frame.channel_count;
                        frame.pcm.clear();
                        // Omniphony uses signed 24-bit PCM in i32 containers.
                        frame
                            .pcm
                            .extend(samples.iter().map(|s| (s * 8_388_608.0).round() as i32));
                        if let Some(block) = self.engine.render_host_pcm(frame)? {
                            self.append(&block)?;
                            self.engine.recycle(vec![block]);
                        }
                    }
                }
            }
        }
        if self.samples.is_empty() && !self.ended {
            return Ok(false);
        }
        let drained = self.samples.is_empty();
        self.player.convert(&self.samples, player)?;
        self.fft.convert(&self.samples, fft)?;
        self.samples.clear();
        Ok(drained)
    }
}
