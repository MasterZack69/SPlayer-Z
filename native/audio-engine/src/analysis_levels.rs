use std::cmp::Ordering;
use std::f64::consts::PI;

pub(crate) const TIMELINE_POINTS: usize = 240;
const CLIP_LEVEL: f64 = 0.99996;
const MIN_CLIP_RUN: usize = 3;
const TP_HALF: usize = 12;
const TP_TAPS: usize = TP_HALF * 2;
const TP_LEAD: usize = TP_TAPS - 1;
const SHELF_FREQ: f64 = 1681.974450955533;
const SHELF_GAIN_DB: f64 = 3.999843853973347;
const SHELF_Q: f64 = 0.7071752369554196;
const HP_FREQ: f64 = 38.13547087602444;
const HP_Q: f64 = 0.5003270373238773;

pub(crate) struct ChannelLevel {
    pub peak_db: f64,
    pub rms_db: f64,
}

pub(crate) struct AnalysisTimeline {
    pub loudness: Vec<f64>,
    pub peak_db: Vec<f64>,
    pub clips: Vec<u32>,
}

pub(crate) struct LevelSummary {
    pub peak_db: f64,
    pub rms_db: f64,
    pub crest_db: f64,
    pub clipped_samples: u64,
    pub lufs: Option<f64>,
    pub true_peak_dbtp: f64,
    pub dr_tt: Option<f64>,
    pub channel_stats: Vec<ChannelLevel>,
    pub dc_offsets: Vec<f64>,
    pub correlation: Option<f64>,
    pub balance_db: Option<f64>,
    pub timeline: Option<AnalysisTimeline>,
}

/**
 * Convert linear amplitude to decibels matching Specty's silence floor.
 * @param linear - Linear sample amplitude.
 * @returns Decibel value, or -200.0 for near-zero silence.
 */
pub(crate) fn level_db(linear: f64) -> f64 {
    if linear <= 1e-10 {
        -200.0
    } else {
        20.0 * linear.log10()
    }
}

struct Biquad {
    b0: f64,
    b1: f64,
    b2: f64,
    a1: f64,
    a2: f64,
    z1: f64,
    z2: f64,
}

impl Biquad {
    /**
     * Build the ITU-R BS.1770-4 high-shelf pre-filter.
     * @param sample_rate - Audio sample rate in hertz.
     * @returns Initialized biquad stage.
     */
    fn shelf(sample_rate: f64) -> Self {
        let k = (PI * SHELF_FREQ / sample_rate).tan();
        let vh = 10.0_f64.powf(SHELF_GAIN_DB / 20.0);
        let vb = vh.powf(0.4996667741545416);
        let a0 = 1.0 + k / SHELF_Q + k * k;
        Self {
            b0: (vh + vb * k / SHELF_Q + k * k) / a0,
            b1: 2.0 * (k * k - vh) / a0,
            b2: (vh - vb * k / SHELF_Q + k * k) / a0,
            a1: 2.0 * (k * k - 1.0) / a0,
            a2: (1.0 - k / SHELF_Q + k * k) / a0,
            z1: 0.0,
            z2: 0.0,
        }
    }

    /**
     * Build the ITU-R BS.1770-4 revised low-frequency B-weighting high-pass filter.
     * @param sample_rate - Audio sample rate in hertz.
     * @returns Initialized biquad stage.
     */
    fn high_pass(sample_rate: f64) -> Self {
        let k = (PI * HP_FREQ / sample_rate).tan();
        let a0 = 1.0 + k / HP_Q + k * k;
        Self {
            b0: 1.0,
            b1: -2.0,
            b2: 1.0,
            a1: 2.0 * (k * k - 1.0) / a0,
            a2: (1.0 - k / HP_Q + k * k) / a0,
            z1: 0.0,
            z2: 0.0,
        }
    }

    /**
     * Run one sample through the transposed Direct Form II filter.
     * @param x - Input sample.
     * @returns Filtered sample.
     */
    fn process(&mut self, x: f64) -> f64 {
        let y = self.b0 * x + self.z1;
        self.z1 = self.b1 * x - self.a1 * y + self.z2;
        self.z2 = self.b2 * x - self.a2 * y;
        y
    }
}

struct LoudnessMeter {
    channels: usize,
    shelves: Vec<Biquad>,
    high_passes: Vec<Biquad>,
    weights: Vec<f64>,
    hop_frames: usize,
    sub: Vec<f64>,
    sub_count: usize,
    history: Vec<Vec<f64>>,
    history_index: usize,
    history_filled: usize,
    energies: Vec<f64>,
}

impl LoudnessMeter {
    /**
     * Allocate BS.1770-4 K-weighting state for the decoded channel layout.
     * @param sample_rate - Sample rate in hertz.
     * @param channels - Interleaved channel count.
     * @returns Empty loudness meter.
     */
    fn new(sample_rate: u32, channels: usize) -> Self {
        let fs = f64::from(sample_rate);
        let weights = (0..channels)
            .map(|channel| {
                if channels >= 6 && channel == 3 {
                    0.0
                } else if channels >= 6 && (channel == 4 || channel == 5) {
                    1.41
                } else {
                    1.0
                }
            })
            .collect();
        Self {
            channels,
            shelves: (0..channels).map(|_| Biquad::shelf(fs)).collect(),
            high_passes: (0..channels).map(|_| Biquad::high_pass(fs)).collect(),
            weights,
            hop_frames: (0.1 * fs).round().max(1.0) as usize,
            sub: vec![0.0; channels],
            sub_count: 0,
            history: vec![vec![0.0; channels]; 4],
            history_index: 0,
            history_filled: 0,
            energies: Vec::with_capacity(1024),
        }
    }

    /**
     * Feed one sanitized frame of channel samples.
     * @param frame - Channel values for a single sample frame.
     */
    fn push_frame(&mut self, frame: &[f64]) {
        for (channel, &value) in frame.iter().enumerate() {
            let filtered = self.high_passes[channel].process(self.shelves[channel].process(value));
            self.sub[channel] += filtered * filtered;
        }
        self.sub_count += 1;
        if self.sub_count == self.hop_frames {
            self.finish_sub_block();
        }
    }

    /** Commit one 100 ms sub-block and emit a 400 ms block energy once filled. */
    fn finish_sub_block(&mut self) {
        let slot = &mut self.history[self.history_index];
        for channel in 0..self.channels {
            slot[channel] = self.sub[channel] / self.hop_frames as f64;
            self.sub[channel] = 0.0;
        }
        self.sub_count = 0;
        self.history_index = (self.history_index + 1) % 4;
        if self.history_filled < 4 {
            self.history_filled += 1;
        }
        if self.history_filled == 4 {
            let mut energy = 0.0;
            for channel in 0..self.channels {
                let mean_square = (self.history[0][channel]
                    + self.history[1][channel]
                    + self.history[2][channel]
                    + self.history[3][channel])
                    / 4.0;
                energy += self.weights[channel] * mean_square;
            }
            self.energies.push(energy);
        }
    }

    /**
     * Compute two-stage gated integrated loudness per ITU-R BS.1770-4.
     * @returns Integrated LUFS, or None when too short or fully gated out.
     */
    fn integrated_lufs(&self) -> Option<f64> {
        if self.energies.is_empty() {
            return None;
        }
        let absolute_gate = 10.0_f64.powf((-70.0 + 0.691) / 10.0);
        let mut sum = 0.0;
        let mut count = 0_u64;
        for &energy in &self.energies {
            if energy > absolute_gate {
                sum += energy;
                count += 1;
            }
        }
        if count == 0 {
            return None;
        }
        let relative_gate = (sum / count as f64) * 0.1;
        let mut gated_sum = 0.0;
        let mut gated_count = 0_u64;
        for &energy in &self.energies {
            if energy > absolute_gate && energy > relative_gate {
                gated_sum += energy;
                gated_count += 1;
            }
        }
        if gated_count == 0 {
            return None;
        }
        Some(-0.691 + 10.0 * (gated_sum / gated_count as f64).log10())
    }

    /**
     * Bucket 400 ms block energies into equal slices across the track duration.
     * @param points - Number of output timeline slices.
     * @param duration_sec - Actual decoded duration in seconds.
     * @returns Per-slice loudness in LUFS, floored at -70.0.
     */
    fn series(&self, points: usize, duration_sec: f64) -> Vec<f64> {
        let mut sums = vec![0.0_f64; points];
        let mut counts = vec![0_u64; points];
        if duration_sec > 0.0 {
            for (index, &energy) in self.energies.iter().enumerate() {
                let centre = index as f64 * 0.1 + 0.2;
                let slice = ((centre / duration_sec * points as f64) as isize)
                    .clamp(0, points as isize - 1) as usize;
                sums[slice] += energy;
                counts[slice] += 1;
            }
        }
        let mut out = Vec::with_capacity(points);
        let mut last = -70.0;
        for slice in 0..points {
            if counts[slice] > 0 {
                let mean = sums[slice] / counts[slice] as f64;
                last = if mean <= 0.0 {
                    -70.0
                } else {
                    (-0.691 + 10.0 * mean.log10()).max(-70.0)
                };
            }
            out.push(last);
        }
        out
    }
}

struct TruePeakChannel {
    coefficients: Vec<[f64; TP_TAPS]>,
    l1_bound: f64,
    history: [f64; TP_LEAD],
    work: Vec<f64>,
    peak: f64,
}

impl TruePeakChannel {
    /**
     * Precompute normalized windowed-sinc oversampling phases for one channel.
     * @param sample_rate - Audio sample rate in hertz.
     * @returns Initialized inter-sample peak detector.
     */
    fn new(sample_rate: u32) -> Self {
        let factor = if sample_rate < 96_000 { 4 } else { 2 };
        let mut coefficients = Vec::with_capacity(factor - 1);
        let mut l1_bound = 0.0_f64;
        for phase in 1..factor {
            let fraction = phase as f64 / factor as f64;
            let mut raw = [0.0_f64; TP_TAPS];
            let mut gain = 0.0_f64;
            for (index, slot) in raw.iter_mut().enumerate() {
                let distance = (index as f64 - TP_HALF as f64 + 1.0) - fraction;
                let sinc = if distance == 0.0 {
                    1.0
                } else {
                    (PI * distance).sin() / (PI * distance)
                };
                let hann = if distance.abs() >= TP_HALF as f64 {
                    0.0
                } else {
                    0.5 * (1.0 + (PI * distance / TP_HALF as f64).cos())
                };
                *slot = sinc * hann;
                gain += *slot;
            }
            let mut norm = 0.0_f64;
            for value in &mut raw {
                // Unity DC gain per phase prevents the truncated window from inflating peaks.
                *value /= gain;
                norm += value.abs();
            }
            l1_bound = l1_bound.max(norm);
            coefficients.push(raw);
        }
        Self {
            coefficients,
            l1_bound,
            history: [0.0; TP_LEAD],
            work: Vec::new(),
            peak: 0.0,
        }
    }

    /**
     * Measure sample and inter-sample peaks for one channel from an interleaved chunk.
     * @param samples - Interleaved PCM samples.
     * @param frames - Number of valid frames in `samples`.
     * @param channels - Channel stride between consecutive samples of this channel.
     * @param channel - Zero-based channel index.
     */
    fn process(&mut self, samples: &[f32], frames: usize, channels: usize, channel: usize) {
        if frames == 0 {
            return;
        }
        let end = TP_LEAD + frames;
        if self.work.len() < end {
            self.work.resize(end, 0.0);
        }
        self.work[..TP_LEAD].copy_from_slice(&self.history);
        for frame in 0..frames {
            let value = f64::from(samples[frame * channels + channel]);
            self.work[TP_LEAD + frame] = if value.is_finite() { value } else { 0.0 };
        }
        let mut max_val = 0.0_f64;
        let mut max_idx = 0_usize;
        for index in 0..TP_LEAD {
            let abs_val = self.work[index].abs();
            if abs_val >= max_val {
                max_val = abs_val;
                max_idx = index;
            }
        }
        let mut peak = self.peak;
        for index in TP_LEAD..end {
            let abs_val = self.work[index].abs();
            if abs_val > peak {
                peak = abs_val;
            }
            if abs_val >= max_val {
                max_val = abs_val;
                max_idx = index;
            } else if max_idx < index - TP_LEAD {
                max_val = 0.0;
                for scan in index - TP_LEAD..=index {
                    let v = self.work[scan].abs();
                    if v >= max_val {
                        max_val = v;
                        max_idx = scan;
                    }
                }
            }
            if max_val * self.l1_bound <= peak {
                continue;
            }
            let window = &self.work[index - TP_LEAD..=index];
            for phase in &self.coefficients {
                let mut acc = 0.0_f64;
                for (&coeff, &sample) in phase.iter().zip(window.iter()) {
                    acc += coeff * sample;
                }
                let interp_abs = acc.abs();
                if interp_abs > peak {
                    peak = interp_abs;
                }
            }
        }
        self.peak = peak;
        self.history.copy_from_slice(&self.work[end - TP_LEAD..end]);
    }
}

struct DynamicsMeter {
    channels: usize,
    block_frames: usize,
    block_fill: usize,
    block_squares: Vec<f64>,
    block_peaks: Vec<f64>,
    rms_squares: Vec<Vec<f64>>,
    peaks_per_block: Vec<Vec<f64>>,
    sums: Vec<f64>,
    squares: Vec<f64>,
    cross_lr: f64,
    frames: u64,
}

impl DynamicsMeter {
    /**
     * Allocate 3-second DR block accumulators, DC sums, and stereo accumulators.
     * @param channels - Interleaved channel count.
     * @param sample_rate - Sample rate in hertz.
     * @returns Empty dynamics meter.
     */
    fn new(channels: usize, sample_rate: u32) -> Self {
        Self {
            channels,
            block_frames: (3.0 * f64::from(sample_rate)).floor().max(1.0) as usize,
            block_fill: 0,
            block_squares: vec![0.0; channels],
            block_peaks: vec![0.0; channels],
            rms_squares: vec![Vec::new(); channels],
            peaks_per_block: vec![Vec::new(); channels],
            sums: vec![0.0; channels],
            squares: vec![0.0; channels],
            cross_lr: 0.0,
            frames: 0,
        }
    }

    /**
     * Update DC, RMS, DR block, and stereo correlation stats for one frame.
     * @param frame - Sanitized channel values for one sample frame.
     */
    fn push_frame(&mut self, frame: &[f64]) {
        for (channel, &value) in frame.iter().enumerate() {
            let sq = value * value;
            self.sums[channel] += value;
            self.squares[channel] += sq;
            self.block_squares[channel] += sq;
            self.block_peaks[channel] = self.block_peaks[channel].max(value.abs());
        }
        if self.channels >= 2 {
            self.cross_lr += frame[0] * frame[1];
        }
        self.frames += 1;
        self.block_fill += 1;
        if self.block_fill == self.block_frames {
            self.close_block();
        }
    }

    /** Close a completed 3-second DR block with +3 dB sine calibration. */
    fn close_block(&mut self) {
        let scale = 2.0 / self.block_fill as f64;
        for channel in 0..self.channels {
            self.rms_squares[channel].push(self.block_squares[channel] * scale);
            self.peaks_per_block[channel].push(self.block_peaks[channel]);
            self.block_squares[channel] = 0.0;
            self.block_peaks[channel] = 0.0;
        }
        self.block_fill = 0;
    }

    /**
     * Compute the standard DR value from the loudest 20% RMS blocks and second-highest peak.
     * @returns Average channel DR in dB, or None when silent.
     */
    fn dynamic_range(&self) -> Option<f64> {
        let partial = self.block_fill;
        let partial_usable =
            partial > 0 && (self.rms_squares[0].is_empty() || partial >= self.block_frames / 3);
        let mut per_channel = Vec::with_capacity(self.channels);
        for channel in 0..self.channels {
            let mut rms = self.rms_squares[channel].clone();
            let mut peaks = self.peaks_per_block[channel].clone();
            if partial_usable {
                rms.push(2.0 * self.block_squares[channel] / partial as f64);
                peaks.push(self.block_peaks[channel]);
            }
            if rms.is_empty() {
                continue;
            }
            rms.sort_by(|a, b| b.partial_cmp(a).unwrap_or(Ordering::Equal));
            peaks.sort_by(|a, b| b.partial_cmp(a).unwrap_or(Ordering::Equal));
            let take = ((rms.len() as f64 * 0.2).ceil() as usize).max(1);
            let top = rms[..take].iter().sum::<f64>();
            let rms20 = (top / take as f64).sqrt();
            let second_peak = if peaks.len() >= 2 {
                peaks[1]
            } else {
                peaks[0]
            };
            if rms20 <= 1e-9 || second_peak <= 1e-9 {
                continue;
            }
            per_channel.push(20.0 * (second_peak / rms20).log10());
        }
        if per_channel.is_empty() {
            None
        } else {
            Some(per_channel.iter().sum::<f64>() / per_channel.len() as f64)
        }
    }

    /**
     * Compute mean sample value per channel as a fraction of full scale.
     * @returns DC offsets indexed by channel.
     */
    fn dc_offsets(&self) -> Vec<f64> {
        if self.frames == 0 {
            vec![0.0; self.channels]
        } else {
            self.sums
                .iter()
                .map(|sum| sum / self.frames as f64)
                .collect()
        }
    }

    /**
     * Compute Pearson correlation between the first two channels.
     * @returns Correlation in [-1, 1], or None for mono or silent audio.
     */
    fn correlation(&self) -> Option<f64> {
        if self.channels < 2 || self.squares[0] <= 0.0 || self.squares[1] <= 0.0 {
            return None;
        }
        Some((self.cross_lr / (self.squares[0] * self.squares[1]).sqrt()).clamp(-1.0, 1.0))
    }

    /**
     * Compute left minus right RMS balance in dB.
     * @returns Balance in dB (positive means left is louder), or None for mono or silent audio.
     */
    fn balance_db(&self) -> Option<f64> {
        if self.channels < 2
            || self.frames == 0
            || self.squares[0] <= 0.0
            || self.squares[1] <= 0.0
        {
            return None;
        }
        Some(10.0 * (self.squares[0] / self.squares[1]).log10())
    }
}

pub(crate) struct LevelTracker {
    sample_rate: u32,
    channels: usize,
    expected_frames: Option<u64>,
    peaks: Vec<f64>,
    runs: Vec<usize>,
    clipped: u64,
    slice_peaks: Vec<f64>,
    slice_clips: Vec<u32>,
    true_peaks: Vec<TruePeakChannel>,
    loudness: LoudnessMeter,
    dynamics: DynamicsMeter,
    frame_buf: Vec<f64>,
    frames: u64,
}

impl LevelTracker {
    /**
     * Create a single-pass accumulator for Specty's levels, channels, and timeline stats.
     * @param sample_rate - Decoded sample rate in hertz.
     * @param channels - Interleaved channel count.
     * @param expected_frames - Expected frame count when duration is known, for timeline bucketing.
     * @returns Empty level tracker.
     */
    pub(crate) fn new(sample_rate: u32, channels: usize, expected_frames: Option<u64>) -> Self {
        Self {
            sample_rate,
            channels,
            expected_frames: expected_frames.filter(|&frames| frames > 0),
            peaks: vec![0.0; channels],
            runs: vec![0; channels],
            clipped: 0,
            slice_peaks: if expected_frames.is_some_and(|frames| frames > 0) {
                vec![0.0; TIMELINE_POINTS]
            } else {
                Vec::new()
            },
            slice_clips: if expected_frames.is_some_and(|frames| frames > 0) {
                vec![0; TIMELINE_POINTS]
            } else {
                Vec::new()
            },
            true_peaks: (0..channels)
                .map(|_| TruePeakChannel::new(sample_rate))
                .collect(),
            loudness: LoudnessMeter::new(sample_rate, channels),
            dynamics: DynamicsMeter::new(channels, sample_rate),
            frame_buf: vec![0.0; channels],
            frames: 0,
        }
    }

    /**
     * Update all level, loudness, true peak, clipping, and channel meters for a chunk.
     * @param samples - Interleaved PCM chunk containing at least `frames * channels` samples.
     * @param frames - Number of valid frames in `samples`.
     */
    pub(crate) fn process(&mut self, samples: &[f32], frames: usize) {
        if frames == 0 {
            return;
        }
        for (channel, meter) in self.true_peaks.iter_mut().enumerate() {
            meter.process(samples, frames, self.channels, channel);
        }
        for frame_index in 0..frames {
            let base = frame_index * self.channels;
            let slice = self.expected_frames.map(|total| {
                ((self.frames * TIMELINE_POINTS as u64) / total).min((TIMELINE_POINTS - 1) as u64)
                    as usize
            });
            for channel in 0..self.channels {
                let raw = f64::from(samples[base + channel]);
                let value = if raw.is_finite() { raw } else { 0.0 };
                let abs_val = value.abs();
                self.frame_buf[channel] = value;
                if let Some(index) = slice {
                    self.slice_peaks[index] = self.slice_peaks[index].max(abs_val);
                }
                self.peaks[channel] = self.peaks[channel].max(abs_val);
                if abs_val >= CLIP_LEVEL {
                    self.runs[channel] += 1;
                    let added = if self.runs[channel] == MIN_CLIP_RUN {
                        MIN_CLIP_RUN as u64
                    } else if self.runs[channel] > MIN_CLIP_RUN {
                        1
                    } else {
                        0
                    };
                    if added > 0 {
                        self.clipped += added;
                        if let Some(index) = slice {
                            self.slice_clips[index] =
                                self.slice_clips[index].saturating_add(added as u32);
                        }
                    }
                } else {
                    self.runs[channel] = 0;
                }
            }
            self.loudness.push_frame(&self.frame_buf);
            self.dynamics.push_frame(&self.frame_buf);
            self.frames += 1;
        }
    }

    /**
     * Finalize all accumulated metrics after decoding finishes.
     * @returns Completed level, channel, stereo, and optional timeline measurements.
     */
    pub(crate) fn finish(self) -> LevelSummary {
        let mut overall_peak = 0.0_f64;
        let mut overall_squares = 0.0_f64;
        let mut channel_stats = Vec::with_capacity(self.channels);
        for channel in 0..self.channels {
            overall_peak = overall_peak.max(self.peaks[channel]);
            overall_squares += self.dynamics.squares[channel];
            let rms = if self.frames > 0 {
                (self.dynamics.squares[channel] / self.frames as f64).sqrt()
            } else {
                0.0
            };
            channel_stats.push(ChannelLevel {
                peak_db: level_db(self.peaks[channel]),
                rms_db: level_db(rms),
            });
        }
        let overall_rms = if self.frames > 0 {
            (overall_squares / (self.frames as f64 * self.channels as f64)).sqrt()
        } else {
            0.0
        };
        let true_peak = self
            .true_peaks
            .iter()
            .fold(0.0_f64, |max_peak, meter| max_peak.max(meter.peak));
        let duration_sec = self.frames as f64 / f64::from(self.sample_rate);
        let timeline = (!self.slice_peaks.is_empty()).then(|| AnalysisTimeline {
            loudness: self.loudness.series(TIMELINE_POINTS, duration_sec),
            peak_db: self
                .slice_peaks
                .iter()
                .map(|&peak| level_db(peak).max(-120.0))
                .collect(),
            clips: self.slice_clips,
        });
        LevelSummary {
            peak_db: level_db(overall_peak),
            rms_db: level_db(overall_rms),
            crest_db: if overall_rms > 0.0 {
                level_db(overall_peak / overall_rms)
            } else {
                0.0
            },
            clipped_samples: self.clipped,
            lufs: self.loudness.integrated_lufs(),
            true_peak_dbtp: level_db(true_peak),
            dr_tt: self.dynamics.dynamic_range(),
            channel_stats,
            dc_offsets: self.dynamics.dc_offsets(),
            correlation: self.dynamics.correlation(),
            balance_db: self.dynamics.balance_db(),
            timeline,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A clipped run requires at least three consecutive full-scale samples.
    #[test]
    fn clipping_ignores_short_spikes_and_counts_runs() {
        let mut tracker = LevelTracker::new(48_000, 1, Some(10));
        let samples = [0.5_f32, 1.0, 1.0, 0.2, 1.0, 1.0, 1.0, 1.0, 0.1, 0.0];
        tracker.process(&samples, samples.len());
        let summary = tracker.finish();
        assert_eq!(summary.clipped_samples, 4);
        assert_eq!(summary.timeline.unwrap().clips.iter().sum::<u32>(), 4);
    }

    /// True peak exceeds sample peak for a 45-degree shifted quarter-rate tone.
    #[test]
    fn true_peak_detects_inter_sample_overs() {
        let mut tracker = LevelTracker::new(44_100, 1, Some(256));
        let samples: Vec<f32> = (0..256)
            .map(|n| (std::f64::consts::FRAC_PI_2 * n as f64 + std::f64::consts::FRAC_PI_4).cos() as f32)
            .collect();
        tracker.process(&samples, samples.len());
        let summary = tracker.finish();
        assert!((summary.peak_db - level_db(std::f64::consts::FRAC_1_SQRT_2)).abs() < 0.05);
        assert!(summary.true_peak_dbtp > summary.peak_db + 2.0);
    }

    /// Stereo correlation, balance, DC offset, and sine DR match Specty definitions.
    #[test]
    fn dynamics_and_stereo_metrics_match_known_signals() {
        let rate = 48_000_u32;
        let frames = rate as usize * 4;
        let mut samples = Vec::with_capacity(frames * 2);
        for n in 0..frames {
            let sine = (2.0 * PI * 1000.0 * n as f64 / f64::from(rate)).sin();
            samples.push((0.5 * sine) as f32);
            samples.push((0.25 * sine) as f32);
        }
        let mut tracker = LevelTracker::new(rate, 2, Some(frames as u64));
        tracker.process(&samples, frames);
        let summary = tracker.finish();
        assert!((summary.correlation.unwrap() - 1.0).abs() < 1e-4);
        assert!((summary.balance_db.unwrap() - 6.0206).abs() < 0.05);
        assert!(summary.dc_offsets.iter().all(|offset| offset.abs() < 1e-3));
        assert!(summary.dr_tt.unwrap().abs() < 0.1);
        assert!(summary.lufs.is_some());
        assert_eq!(summary.channel_stats.len(), 2);
        assert_eq!(summary.timeline.as_ref().unwrap().loudness.len(), TIMELINE_POINTS);
    }

    /// Digital silence reports -200 dB and omits undefined loudness, DR, and stereo ratios.
    #[test]
    fn silence_returns_finite_floor_and_none_ratios() {
        let mut tracker = LevelTracker::new(48_000, 2, Some(4800));
        let samples = vec![0.0_f32; 9600];
        tracker.process(&samples, 4800);
        let summary = tracker.finish();
        assert_eq!(summary.peak_db, -200.0);
        assert_eq!(summary.rms_db, -200.0);
        assert_eq!(summary.true_peak_dbtp, -200.0);
        assert!(summary.lufs.is_none());
        assert!(summary.dr_tt.is_none());
        assert!(summary.correlation.is_none());
        assert!(summary.balance_db.is_none());
    }
}
