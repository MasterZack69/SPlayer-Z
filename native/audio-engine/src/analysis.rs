use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use anyhow::{bail, ensure, Result};
use ffmpeg_audio::{sys, AudioError, HttpCancelHandle, ResampleOptions, SeekMode};
use parking_lot::Mutex;
use rustfft::{num_complex::Complex, FftPlanner};

use crate::analysis_levels::{
    AnalysisTimeline, ChannelLevel, LevelTracker, LoudnessDetails, SilenceDetail, StereoDetail,
};
use crate::analysis_music::MusicStats;
use crate::analysis_verdict::{SpectrumEvidence, UpsampleScan};
use crate::decoder::reader::open_source_inspecting;
use crate::decoder::spatial::probe_atmos;
use crate::flac_checksum::FlacChecksum;

static ACTIVE_ANALYSES: Mutex<Vec<(Arc<AtomicBool>, HttpCancelHandle)>> = Mutex::new(Vec::new());

/** Cancel the active decoders and interrupt their blocked HTTP reads. */
pub(crate) fn cancel() {
    for (cancelled, handle) in ACTIVE_ANALYSES.lock().drain(..) {
        cancelled.store(true, Ordering::Relaxed);
        handle.cancel();
    }
}

pub(crate) struct AnalysisRequest {
    cancelled: Arc<AtomicBool>,
    http: HttpCancelHandle,
}

impl AnalysisRequest {
    /** Register one request so it can be cancelled independently of later requests.
     * @returns Cancellation state owned by the worker.
     */
    pub(crate) fn new() -> Self {
        let cancelled = Arc::new(AtomicBool::new(false));
        let http = HttpCancelHandle::new();
        ACTIVE_ANALYSES
            .lock()
            .push((cancelled.clone(), http.clone()));
        Self { cancelled, http }
    }
}

impl Drop for AnalysisRequest {
    /** Remove the worker's cancellation state on success, error, or unwind. */
    fn drop(&mut self) {
        ACTIVE_ANALYSES
            .lock()
            .retain(|(cancelled, _)| !Arc::ptr_eq(cancelled, &self.cancelled));
    }
}

pub(crate) struct AudioAnalysis {
    pub sample_rate: u32,
    pub channels: u32,
    pub bit_depth: u32,
    pub bit_rate: i64,
    pub codec: String,
    pub duration_ms: f64,
    pub frames_per_channel: f64,
    pub encoder: Option<String>,
    pub peak_db: f64,
    pub rms_db: f64,
    pub crest_db: f64,
    pub clipped_samples: f64,
    pub lufs: Option<f64>,
    pub loudness_details: Option<LoudnessDetails>,
    pub true_peak_dbtp: f64,
    pub dr_tt: Option<f64>,
    pub effective_bit_depth: Option<u32>,
    pub bit_depth_basis: String,
    pub channel_stats: Vec<ChannelLevel>,
    pub dc_offsets: Vec<f64>,
    pub correlation: Option<f64>,
    pub balance_db: Option<f64>,
    pub stereo: Option<StereoDetail>,
    pub silence: SilenceDetail,
    pub music: Option<MusicStats>,
    pub timeline: Option<AnalysisTimeline>,
    pub upper_band_hz: Option<f64>,
    pub verdict: String,
    pub checksum_verified: Option<bool>,
    pub cutoff_hz: Option<f64>,
    pub verdict_confidence: u32,
    pub sections_judged: u32,
    pub sections_agreeing: u32,
    pub columns: u32,
    pub bins: u32,
    pub spectrogram: Vec<u8>,
    pub spectrum_avg: Vec<f32>,
    pub spectrum_peak: Vec<f32>,
}

const FFT_SIZE: usize = 4096;
const HOP_SIZE: usize = FFT_SIZE / 2;
const COLUMNS: usize = 768;
const BINS: usize = 256;
const SPECTROGRAM_FLOOR_DB: f64 = -110.0;
const AUDIBLE_COLUMN_DB: f64 = -60.0;

/** Convert a linear amplitude into a finite decibel display value. */
fn db(amplitude: f64) -> f64 {
    20.0 * amplitude.max(1e-6).log10()
}

/** Decode a track independently of the player and measure its spectrum and levels.
 * @param source - Local path or authenticated server URL held only by the main process.
 * @param start_ms - Start of an optional CUE range in milliseconds.
 * @param end_ms - End of an optional CUE range, or zero for the full source.
 * @param request - Cancellation state for this decoder.
 * @returns Bounded spectrogram data and measured audio levels.
 */
pub(crate) fn analyze(
    source: &str,
    start_ms: f64,
    end_ms: f64,
    request: &AnalysisRequest,
) -> Result<AudioAnalysis> {
    ensure!(
        start_ms.is_finite() && start_ms >= 0.0,
        "Invalid analysis start"
    );
    ensure!(
        end_ms.is_finite() && (end_ms == 0.0 || end_ms > start_ms),
        "Invalid analysis end"
    );
    if request.cancelled.load(Ordering::Relaxed) {
        bail!("Analysis cancelled");
    }
    let mut checksum = None;
    let mut encoder = None;
    let (mut reader, remote, input_failure) =
        open_source_inspecting(source, request.http.clone(), |input| {
            let header = FlacChecksum::read(input);
            encoder = header.encoder;
            if start_ms == 0.0 && end_ms == 0.0 {
                checksum = header.checksum;
            }
            input.rewind()?;
            Ok(())
        })?;
    let info = reader.source_info().clone();
    let codec = info.codec_name.as_deref().unwrap_or_default();
    let dolby_atmos = probe_atmos(source, codec, remote.as_ref())?.unwrap_or(false);
    let rate = info.sample_rate.max(0) as u32;
    ensure!(rate > 0 && info.channels > 0, "Audio stream has no samples");
    let channels = info.channels as usize;
    checksum = checksum.filter(|header| {
        info.codec_name.as_deref() == Some("flac") && header.channels() == channels
    });
    let verify_full_stream = checksum.is_some();
    let duration_ms = if end_ms > start_ms {
        end_ms - start_ms
    } else {
        reader
            .duration()
            .map(|value| value.as_secs_f64() * 1000.0)
            .unwrap_or(0.0)
            - start_ms
    };
    if start_ms > 0.0 {
        reader.seek(
            Duration::from_secs_f64(start_ms / 1000.0),
            SeekMode::Accurate,
        )?;
    }
    let mut converter = reader.build_resampler(
        ResampleOptions::new()
            .sample_rate(info.sample_rate)
            .channels(info.channels)
            .format::<f32>(),
    )?;
    let fft = FftPlanner::<f32>::new().plan_fft_forward(FFT_SIZE);
    let mut fft_scratch = vec![Complex::new(0.0, 0.0); fft.get_inplace_scratch_len()];
    let window: Vec<f32> = (0..FFT_SIZE)
        .map(|index| 0.5 - 0.5 * (std::f32::consts::TAU * index as f32 / FFT_SIZE as f32).cos())
        .collect();
    let mut frame = vec![Complex::new(0.0, 0.0); FFT_SIZE];
    let mut auth_frame = vec![Complex::new(0.0, 0.0); FFT_SIZE];
    let mut auth_power = vec![0.0_f64; FFT_SIZE / 2];
    let mut spectrum_sum = vec![0.0_f64; FFT_SIZE / 2];
    let mut spectrum_peak = vec![SPECTROGRAM_FLOOR_DB as f32; FFT_SIZE / 2];
    let mut auth_windows = 0_u64;
    let mut auth_audible = 0_u64;
    let mut samples = Vec::<f32>::with_capacity(FFT_SIZE * 2 * channels);
    let mut spectrogram_peaks = vec![0.0_f32; COLUMNS * BINS];
    let mut band_sum = vec![0.0_f64; BINS];
    let mut evidence = SpectrumEvidence::new(FFT_SIZE / 2);
    let mut band_count = 0_u64;
    let mut count = 0_u64;
    let mut corrupt_packets = 0_u32;
    let mut window_start = 0_u64;
    let max_samples = if duration_ms > 0.0 {
        (duration_ms * rate as f64 / 1000.0).ceil() as u64
    } else {
        u64::MAX
    };
    let mut levels = LevelTracker::new(rate, channels, (max_samples != u64::MAX).then_some(max_samples));
    let expected_windows = if max_samples == u64::MAX {
        0
    } else {
        max_samples.div_ceil(HOP_SIZE as u64)
    };
    let auth_stride = expected_windows.div_ceil(1200).max(1);
    let sampled_columns = expected_windows.div_ceil(auth_stride).min(1200);
    let section_count = (sampled_columns / 6).min(24);
    let mut upsample = (!dolby_atmos).then(|| {
        UpsampleScan::new(if max_samples == u64::MAX {
            0
        } else {
            max_samples
        })
    });

    loop {
        if request.cancelled.load(Ordering::Relaxed) {
            bail!("Analysis cancelled");
        }
        let decoded = match reader.receive_frame() {
            Ok(Some(decoded)) => {
                corrupt_packets = 0;
                decoded
            }
            Ok(None) | Err(AudioError::Eof) => break,
            Err(error @ AudioError::FFmpeg(sys::AVERROR_INVALIDDATA, _)) => {
                // The decoder has consumed the damaged packet, so the next read can continue.
                corrupt_packets += 1;
                if corrupt_packets >= 32 {
                    return Err(error.into());
                }
                continue;
            }
            Err(error) => return Err(error.into()),
        };
        converter.process::<f32>(Some(&decoded))?;
        let output = converter.output_as::<f32>();
        if let Some(checksum) = &mut checksum {
            checksum.update(output);
        }
        let available_frames = output.len() / channels;
        let usable_frames = if verify_full_stream {
            available_frames
        } else {
            available_frames.min(max_samples.saturating_sub(count) as usize)
        };
        levels.process(&output[..usable_frames * channels], usable_frames);
        for decoded_frame in output[..usable_frames * channels].chunks_exact(channels) {
            if let Some(scan) = &mut upsample {
                scan.add(decoded_frame[0], count);
            }
            for &sample in decoded_frame {
                if let Some(scan) = &mut upsample {
                    scan.observe_depth(sample);
                }
                samples.push(if f64::from(sample).is_finite() {
                    sample
                } else {
                    0.0
                });
            }
            count += 1;
        }
        while samples.len() >= FFT_SIZE * channels {
            for (index, target) in frame.iter_mut().enumerate() {
                let mixed = samples[index * channels..(index + 1) * channels]
                    .iter()
                    .copied()
                    .sum::<f32>()
                    / channels as f32;
                *target = Complex::new(mixed * window[index], 0.0);
            }
            fft.process_with_scratch(&mut frame, &mut fft_scratch);
            let window_index = window_start / HOP_SIZE as u64;
            if window_index % auth_stride == 0 && window_index / auth_stride < 1200 {
                auth_power.fill(0.0);
                for channel in 0..channels {
                    for (index, target) in auth_frame.iter_mut().enumerate() {
                        *target =
                            Complex::new(samples[index * channels + channel] * window[index], 0.0);
                    }
                    fft.process_with_scratch(&mut auth_frame, &mut fft_scratch);
                    for (bin, value) in auth_frame.iter().take(FFT_SIZE / 2).enumerate() {
                        let amplitude = f64::from(value.norm()) * 4.0 / FFT_SIZE as f64;
                        auth_power[bin] += amplitude * amplitude / channels as f64;
                    }
                }
                let section = if section_count >= 2 {
                    Some(
                        (window_index * section_count / expected_windows).min(section_count - 1)
                            as usize,
                    )
                } else {
                    None
                };
                evidence.add(&auth_power, section, rate);
                // Track full-resolution average and peak spectra from per-channel power without extra FFTs.
                let mut loud = false;
                for (bin, &power) in auth_power.iter().enumerate() {
                    let level = (10.0 * power.max(1e-11).log10()).min(0.0);
                    let level_f32 = level as f32;
                    if auth_windows == 0 || level_f32 > spectrum_peak[bin] {
                        spectrum_peak[bin] = level_f32;
                    }
                    if bin > 0 && level > AUDIBLE_COLUMN_DB {
                        loud = true;
                    }
                }
                auth_windows += 1;
                if loud {
                    auth_audible += 1;
                    for (sum, &power) in spectrum_sum.iter_mut().zip(&auth_power) {
                        *sum += (10.0 * power.max(1e-11).log10()).min(0.0);
                    }
                }
            }
            let column = if expected_windows > 1 {
                ((window_start / HOP_SIZE as u64) * (COLUMNS - 1) as u64 / (expected_windows - 1))
                    .min((COLUMNS - 1) as u64) as usize
            } else {
                ((window_start / HOP_SIZE as u64) as usize).min(COLUMNS - 1)
            };
            let column_peaks = &mut spectrogram_peaks[column * BINS..(column + 1) * BINS];
            for (bin, value) in frame.iter().enumerate().take(FFT_SIZE / 2).skip(1) {
                let mapped = bin * BINS / (FFT_SIZE / 2);
                let magnitude = value.norm();
                column_peaks[mapped] = column_peaks[mapped].max(magnitude);
                let amplitude = f64::from(magnitude) * 4.0 / FFT_SIZE as f64;
                band_sum[mapped] += amplitude * amplitude;
            }
            band_count += 1;
            samples.drain(..HOP_SIZE * channels);
            window_start += HOP_SIZE as u64;
        }
        if !verify_full_stream && count >= max_samples {
            break;
        }
    }
    ensure!(count > 0, "No audio samples were decoded");
    let level_summary = levels.finish();
    let effective_depth = upsample.as_ref().and_then(UpsampleScan::effective_depth);
    let (effective_bit_depth, bit_depth_basis) = match effective_depth {
        Some((bits, basis)) => (Some(bits), basis),
        None => (None, "unknown"),
    };
    let verdict = evidence.assess(
        rate,
        codec,
        dolby_atmos,
        info.bits_per_sample.max(0) as u32,
        effective_bit_depth,
        upsample.as_ref().and_then(|scan| scan.finding(rate)),
    );
    let checksum_verified = checksum
        .filter(|_| input_failure.lock().is_none())
        .map(FlacChecksum::matches);
    let damaged = checksum_verified == Some(false);
    let reference = band_sum.iter().copied().fold(0.0_f64, f64::max);
    let threshold = (reference * 1e-6).max(1e-12);
    let upper_band_hz = if band_count > 0 && reference > 1e-9 {
        band_sum
            .iter()
            .rposition(|&power| power >= threshold)
            .map(|bin| bin as f64 * (rate as f64 / 2.0) / (BINS - 1) as f64)
    } else {
        None
    };
    // Quantization is monotonic, so each cell can be converted after finding its peak.
    let spectrogram = spectrogram_peaks
        .into_iter()
        .map(|magnitude| {
            let amplitude = f64::from(magnitude) * 4.0 / FFT_SIZE as f64;
            let level = db(amplitude).clamp(SPECTROGRAM_FLOOR_DB, 0.0);
            ((level - SPECTROGRAM_FLOOR_DB) * 255.0 / -SPECTROGRAM_FLOOR_DB).round() as u8
        })
        .collect();
    let spectrum_avg = if auth_audible == 0 {
        vec![SPECTROGRAM_FLOOR_DB as f32; FFT_SIZE / 2]
    } else {
        spectrum_sum
            .into_iter()
            .map(|sum| (sum / auth_audible as f64) as f32)
            .collect()
    };
    let codec_name = info.codec_name.unwrap_or_default();
    let flac_encoder = encoder.filter(|_| codec_name == "flac");
    Ok(AudioAnalysis {
        sample_rate: rate,
        channels: info.channels as u32,
        bit_depth: info.bits_per_sample.max(0) as u32,
        bit_rate: info.bit_rate,
        codec: codec_name,
        duration_ms: count as f64 * 1000.0 / rate as f64,
        frames_per_channel: level_summary.frames_per_channel,
        encoder: flac_encoder,
        peak_db: level_summary.peak_db,
        rms_db: level_summary.rms_db,
        crest_db: level_summary.crest_db,
        clipped_samples: level_summary.clipped_samples as f64,
        lufs: level_summary.lufs,
        loudness_details: level_summary.loudness_details,
        true_peak_dbtp: level_summary.true_peak_dbtp,
        dr_tt: level_summary.dr_tt,
        effective_bit_depth,
        bit_depth_basis: bit_depth_basis.to_string(),
        channel_stats: level_summary.channel_stats,
        dc_offsets: level_summary.dc_offsets,
        correlation: level_summary.correlation,
        balance_db: level_summary.balance_db,
        stereo: level_summary.stereo,
        silence: level_summary.silence,
        music: level_summary.music,
        timeline: level_summary.timeline,
        upper_band_hz,
        verdict: if damaged { "damaged" } else { verdict.kind }.to_string(),
        checksum_verified,
        cutoff_hz: verdict.cutoff_hz,
        verdict_confidence: if damaged { 100 } else { verdict.confidence },
        sections_judged: verdict.sections_judged,
        sections_agreeing: verdict.sections_agreeing,
        columns: COLUMNS as u32,
        bins: BINS as u32,
        spectrogram,
        spectrum_avg,
        spectrum_peak,
    })
}
