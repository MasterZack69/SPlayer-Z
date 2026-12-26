use napi::bindgen_prelude::Buffer;
use napi_derive::napi;

use crate::analysis::{analyze, cancel, AnalysisRequest};
use crate::bindings::IntoNapiResult;

#[napi(object)]
pub struct JsChannelLevel {
    pub peak_db: f64,
    pub rms_db: f64,
}

#[napi(object)]
pub struct JsAnalysisTimeline {
    pub loudness: Vec<f64>,
    pub peak_db: Vec<f64>,
    pub clips: Vec<u32>,
}

#[napi(object)]
pub struct JsAudioAnalysis {
    pub sample_rate: u32,
    pub channels: u32,
    pub bit_depth: u32,
    pub bit_rate: i64,
    pub codec: String,
    pub duration_ms: f64,
    pub peak_db: f64,
    pub rms_db: f64,
    pub crest_db: f64,
    pub clipped_samples: f64,
    pub lufs: Option<f64>,
    pub true_peak_dbtp: f64,
    pub dr_tt: Option<f64>,
    pub effective_bit_depth: Option<u32>,
    pub bit_depth_basis: String,
    pub channel_stats: Vec<JsChannelLevel>,
    pub dc_offsets: Vec<f64>,
    pub correlation: Option<f64>,
    pub balance_db: Option<f64>,
    pub timeline: Option<JsAnalysisTimeline>,
    pub upper_band_hz: Option<f64>,
    pub verdict: String,
    pub checksum_verified: Option<bool>,
    pub cutoff_hz: Option<f64>,
    pub verdict_confidence: u32,
    pub sections_judged: u32,
    pub sections_agreeing: u32,
    pub columns: u32,
    pub bins: u32,
    pub spectrogram: Buffer,
}

/** Analyze an audio source on a worker thread without affecting playback.
 * @param source - Local path or main-process authenticated URL.
 * @param start_ms - CUE range start in milliseconds.
 * @param end_ms - CUE range end, or zero for the whole source.
 * @returns Measured levels and a bounded spectrogram.
 */
#[napi]
pub async fn analyze_audio(
    source: String,
    start_ms: f64,
    end_ms: f64,
) -> napi::Result<JsAudioAnalysis> {
    let request = AnalysisRequest::new();
    let result = tokio::task::spawn_blocking(move || analyze(&source, start_ms, end_ms, &request))
        .await
        .map_err(|error| napi::Error::from_reason(error.to_string()))?
        .into_napi()?;
    Ok(JsAudioAnalysis {
        sample_rate: result.sample_rate,
        channels: result.channels,
        bit_depth: result.bit_depth,
        bit_rate: result.bit_rate,
        codec: result.codec,
        duration_ms: result.duration_ms,
        peak_db: result.peak_db,
        rms_db: result.rms_db,
        crest_db: result.crest_db,
        clipped_samples: result.clipped_samples,
        lufs: result.lufs,
        true_peak_dbtp: result.true_peak_dbtp,
        dr_tt: result.dr_tt,
        effective_bit_depth: result.effective_bit_depth,
        bit_depth_basis: result.bit_depth_basis,
        channel_stats: result
            .channel_stats
            .into_iter()
            .map(|channel| JsChannelLevel {
                peak_db: channel.peak_db,
                rms_db: channel.rms_db,
            })
            .collect(),
        dc_offsets: result.dc_offsets,
        correlation: result.correlation,
        balance_db: result.balance_db,
        timeline: result.timeline.map(|timeline| JsAnalysisTimeline {
            loudness: timeline.loudness,
            peak_db: timeline.peak_db,
            clips: timeline.clips,
        }),
        upper_band_hz: result.upper_band_hz,
        verdict: result.verdict,
        checksum_verified: result.checksum_verified,
        cutoff_hz: result.cutoff_hz,
        verdict_confidence: result.verdict_confidence,
        sections_judged: result.sections_judged,
        sections_agreeing: result.sections_agreeing,
        columns: result.columns,
        bins: result.bins,
        spectrogram: result.spectrogram.into(),
    })
}

/** Cancel all active analysis requests. */
#[napi]
pub fn cancel_audio_analysis() {
    cancel();
}
