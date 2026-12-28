// Ported from Mochy Music (https://github.com/realidkroo/Mochy-Music), GPL-3.0, via Specty.
use std::f64::consts::PI;
use std::sync::{Arc, OnceLock};

use rustfft::{num_complex::Complex, Fft, FftPlanner};

const MODEL_BYTES: &[u8] = include_bytes!("beats.weights");
const TARGET_SAMPLE_RATE: u32 = 22_050;
const BEAT_FRAME_SIZE: usize = 1_024;
const BEAT_HOP: usize = 256;
const LISTEN_EVERY: usize = 2;
const KEY_FRAME_SIZE: usize = 8_192;
const KEY_STEPS_PER_NOTE: usize = 10;
const KEY_STEPS: usize = 12 * KEY_STEPS_PER_NOTE;
const MIN_SECONDS: u64 = 8;
const MAX_SECONDS: u64 = 600;
const MIN_BEATS: usize = 16;
const MIN_BEAT_CONFIDENCE: f32 = 0.5;
const MIN_KEY_CONFIDENCE: f32 = 0.3;
const BANDS: usize = 48;
const BEAT_NET_MAGIC: u32 = 0x4D42_4E31;
const BEAT_NET_STRETCH: usize = 1_024;
const FINE: usize = 2;
const MIN_BPM: f32 = 55.0;
const MAX_BPM: f32 = 215.0;
const BEAT_FLOOR: f32 = 0.002;
const EVERYDAY_BPM: f32 = 110.0;
const TEMPO_LEAN: f32 = 0.2;
const MAX_DRIFT: f32 = 0.08;
const DRIFT_COST: f32 = 60.0;
const SETTLE_FLOOR: f32 = 0.05;
const MAJOR_SHAPE: [f64; 12] = [
    1.987, -1.139, 0.392, -1.063, 1.028, -0.203, -0.924, 1.709, -1.011, 0.153, -1.162, 0.208,
];
const MINOR_SHAPE: [f64; 12] = [
    2.101, -0.737, -0.055, 0.133, -0.399, -0.357, -0.572, 1.664, -0.565, -0.989, 0.149, -0.348,
];
const MINOR_LEAN: f64 = 0.558;

pub(crate) struct MusicStats {
    pub bpm: Option<f64>,
    pub pitch_class: Option<u32>,
    pub minor: bool,
}

struct SpectrumReader {
    size: usize,
    fft: Arc<dyn Fft<f32>>,
    scratch: Vec<Complex<f32>>,
    window: Vec<f32>,
    buffer: Vec<Complex<f32>>,
}

impl SpectrumReader {
    /**
     * Prepare a reusable Hann-windowed FFT reader for ring-buffered audio frames.
     * @param size - Power-of-two FFT frame size.
     * @returns Initialized spectrum reader.
     */
    fn new(size: usize) -> Self {
        let fft = FftPlanner::<f32>::new().plan_fft_forward(size);
        let scratch = vec![Complex::new(0.0, 0.0); fft.get_inplace_scratch_len()];
        let window = (0..size)
            .map(|i| (0.5 - 0.5 * (2.0 * PI * i as f64 / (size - 1) as f64).cos()) as f32)
            .collect();
        Self {
            size,
            fft,
            scratch,
            window,
            buffer: vec![Complex::new(0.0, 0.0); size],
        }
    }

    /**
     * Compute bin magnitudes from a ring buffer starting at the oldest sample.
     * @param ring - Circular time-domain buffer of length `self.size`.
     * @param start - Index of the oldest sample in `ring`.
     * @param magnitudes - Destination slice of length `self.size / 2 + 1`.
     */
    fn read(&mut self, ring: &[f32], start: usize, magnitudes: &mut [f32]) {
        let mask = self.size - 1;
        for (i, slot) in self.buffer.iter_mut().enumerate() {
            *slot = Complex::new(ring[(start + i) & mask] * self.window[i], 0.0);
        }
        self.fft.process_with_scratch(&mut self.buffer, &mut self.scratch);
        for (out, bin) in magnitudes.iter_mut().zip(self.buffer.iter()) {
            *out = bin.norm();
        }
    }
}

struct MonoResampler {
    step: f64,
    half: usize,
    taps: usize,
    kernels: Vec<Vec<f32>>,
    recent: Vec<f32>,
    write_index: usize,
    received: u64,
    next: f64,
    out: Vec<f32>,
}

impl MonoResampler {
    const PHASES: usize = 64;

    /**
     * Build a windowed-sinc anti-aliased resampler targeting the listener rate.
     * @param input_rate - Source stream sample rate in hertz.
     * @param output_rate - Target analysis sample rate in hertz.
     * @returns Initialized resampler.
     */
    fn new(input_rate: u32, output_rate: u32) -> Self {
        let step = f64::from(input_rate) / f64::from(output_rate);
        let half = (8.0 * step.max(1.0)).ceil() as usize;
        let taps = half * 2;
        let cut = (1.0 / step).min(1.0) * 0.95;
        let kernels = (0..=Self::PHASES)
            .map(|phase| {
                let fraction = phase as f64 / Self::PHASES as f64;
                let mut shape = vec![0.0_f64; taps];
                let mut total = 0.0_f64;
                for (i, slot) in shape.iter_mut().enumerate() {
                    let x = i as f64 - (half - 1) as f64 - fraction;
                    let sinc = if x.abs() < 1e-9 {
                        cut
                    } else {
                        (PI * cut * x).sin() / (PI * x)
                    };
                    let window = 0.5 + 0.5 * (PI * (x / half as f64).clamp(-1.0, 1.0)).cos();
                    *slot = sinc * window;
                    total += *slot;
                }
                shape.into_iter().map(|v| (v / total) as f32).collect()
            })
            .collect();
        Self {
            step,
            half,
            taps,
            kernels,
            recent: vec![0.0; taps * 2],
            write_index: 0,
            received: 0,
            next: 0.0,
            out: Vec::with_capacity(4_096),
        }
    }

    /**
     * Push one mono sample at the source rate and emit buffered output chunks.
     * @param sample - Mono-mixed sample.
     * @param sink - Callback receiving resampled output frames.
     */
    fn push(&mut self, sample: f32, mut sink: impl FnMut(&[f32])) {
        self.recent[self.write_index] = sample;
        self.recent[self.write_index + self.taps] = sample;
        self.write_index += 1;
        if self.write_index == self.taps {
            self.write_index = 0;
        }
        self.received += 1;
        while self.received > self.next as u64 + self.half as u64 {
            let frac = self.next - self.next.floor();
            let kernel = &self.kernels[(frac * Self::PHASES as f64 + 0.5) as usize];
            let slice = &self.recent[self.write_index..self.write_index + self.taps];
            let sum = kernel
                .iter()
                .zip(slice.iter())
                .fold(0.0_f32, |acc, (&k, &s)| acc + k * s);
            self.out.push(sum);
            if self.out.len() == 4_096 {
                sink(&self.out);
                self.out.clear();
            }
            self.next += self.step;
        }
    }

    /**
     * Flush remaining resampled samples into the sink.
     * @param sink - Callback receiving trailing output frames.
     */
    fn finish(&mut self, mut sink: impl FnMut(&[f32])) {
        if !self.out.is_empty() {
            sink(&self.out);
            self.out.clear();
        }
    }
}

struct KeyFinder {
    sample_rate: f64,
    ring: Vec<f32>,
    write_index: usize,
    until_frame: usize,
    magnitude: Vec<f32>,
    spectrum: SpectrumReader,
    low_bin: usize,
    high_bin: usize,
    pitches: [f64; KEY_STEPS],
    frame: [f32; KEY_STEPS],
}

impl KeyFinder {
    /**
     * Initialize the harmonic pitch-class histogram accumulator.
     * @param sample_rate - Resampled analysis rate in hertz.
     * @returns Initialized key finder.
     */
    fn new(sample_rate: u32) -> Self {
        let rate = f64::from(sample_rate);
        Self {
            sample_rate: rate,
            ring: vec![0.0; KEY_FRAME_SIZE],
            write_index: 0,
            until_frame: KEY_FRAME_SIZE,
            magnitude: vec![0.0; KEY_FRAME_SIZE / 2 + 1],
            spectrum: SpectrumReader::new(KEY_FRAME_SIZE),
            low_bin: ((65.0 / rate) * KEY_FRAME_SIZE as f64) as usize,
            high_bin: ((2_000.0 / rate) * KEY_FRAME_SIZE as f64) as usize,
            pitches: [0.0; KEY_STEPS],
            frame: [0.0; KEY_STEPS],
        }
    }

    /**
     * Feed one resampled mono sample and analyze every half-frame overlap.
     * @param sample - Mono sample at `TARGET_SAMPLE_RATE`.
     */
    fn feed(&mut self, sample: f32) {
        self.ring[self.write_index] = sample;
        self.write_index = (self.write_index + 1) & (KEY_FRAME_SIZE - 1);
        self.until_frame -= 1;
        if self.until_frame == 0 {
            self.until_frame = KEY_FRAME_SIZE / 2;
            self.read_frame();
        }
    }

    /** Accumulate tuning-preserving spectral peaks into the pitch histogram. */
    fn read_frame(&mut self) {
        self.spectrum.read(&self.ring, self.write_index, &mut self.magnitude);
        self.frame.fill(0.0);
        let mut total = 0.0_f32;
        for bin in self.low_bin..=self.high_bin {
            let here = self.magnitude[bin];
            if here <= self.magnitude[bin - 1] || here < self.magnitude[bin + 1] || here < 1e-3 {
                continue;
            }
            let a = (self.magnitude[bin - 1] + 1e-9).ln();
            let b = (here + 1e-9).ln();
            let c = (self.magnitude[bin + 1] + 1e-9).ln();
            let shift = (0.5 * (a - c) / (a - 2.0 * b + c - 1e-12)).clamp(-0.5, 0.5);
            let hz = (bin as f64 + f64::from(shift)) * self.sample_rate / KEY_FRAME_SIZE as f64;
            let note = 12.0 * (hz / 440.0).ln() / 2.0_f64.ln() + 69.0;
            let weight = here.sqrt();
            let slot = (note * KEY_STEPS_PER_NOTE as f64 + 0.5).floor() as i32;
            self.frame[slot.rem_euclid(KEY_STEPS as i32) as usize] += weight;
            total += weight;
        }
        if total > 0.0 {
            for (dst, &val) in self.pitches.iter_mut().zip(self.frame.iter()) {
                *dst += f64::from(val / total);
            }
        }
    }

    /**
     * Estimate the dominant musical key after removing global tuning offset.
     * @returns Pitch class (0 = C), minor flag, and confidence in [0, 1], if audible.
     */
    fn find(&self) -> Option<(u32, bool, f32)> {
        if self.pitches.iter().sum::<f64>() <= 0.0 {
            return None;
        }
        let mut x = 0.0;
        let mut y = 0.0;
        for (i, &level) in self.pitches.iter().enumerate() {
            let angle = 2.0 * PI * i as f64 / KEY_STEPS_PER_NOTE as f64;
            x += level * angle.cos();
            y += level * angle.sin();
        }
        let tuning = y.atan2(x) / (2.0 * PI);
        let mut notes = [0.0_f64; 12];
        for (i, &level) in self.pitches.iter().enumerate() {
            let at = i as f64 / KEY_STEPS_PER_NOTE as f64 - tuning;
            let nearest = at.round();
            let distance = (at - nearest) / 0.18;
            notes[(nearest as i32).rem_euclid(12) as usize] += level * (-0.5 * distance * distance).exp();
        }
        let scale = 12.0 / notes.iter().sum::<f64>().max(1e-9);
        for note in &mut notes {
            *note *= scale;
        }
        let mut scores = [0.0_f64; 24];
        for root in 0..12 {
            for i in 0..12 {
                let level = notes[(i + root) % 12];
                scores[root] += level * MAJOR_SHAPE[i];
                scores[root + 12] += level * MINOR_SHAPE[i];
            }
            scores[root + 12] += MINOR_LEAN;
        }
        let (best, &best_score) = scores
            .iter()
            .enumerate()
            .max_by(|a, b| a.1.total_cmp(b.1))?;
        let sum_exp: f64 = scores.iter().map(|score| (score - best_score).exp()).sum();
        let confidence = ((1.0 / sum_exp) * 2.5).clamp(0.0, 1.0) as f32;
        Some(((best % 12) as u32, best >= 12, confidence))
    }
}

struct BeatBands {
    from: Vec<usize>,
    weights: Vec<Vec<f32>>,
    level: f32,
}

impl BeatBands {
    /**
     * Build the 48 mel-spaced triangular filter banks from 30 Hz to 10.5 kHz.
     * @param frame_size - STFT frame size.
     * @param sample_rate - Resampled rate in hertz.
     * @returns Initialized filter bank.
     */
    fn new(frame_size: usize, sample_rate: u32) -> Self {
        let mel = |hz: f64| {
            if hz >= 1_000.0 {
                15.0 + (hz / 1_000.0).ln() / (6.4_f64.ln() / 27.0)
            } else {
                hz * 3.0 / 200.0
            }
        };
        let hz_of = |m: f64| {
            if m >= 15.0 {
                1_000.0 * (6.4_f64.ln() / 27.0 * (m - 15.0)).exp()
            } else {
                m * 200.0 / 3.0
            }
        };
        let edges: Vec<f64> = (0..BANDS + 2)
            .map(|i| hz_of(mel(30.0) + (mel(10_500.0) - mel(30.0)) * i as f64 / (BANDS + 1) as f64))
            .collect();
        let bins = frame_size / 2 + 1;
        let mut from = Vec::with_capacity(BANDS);
        let mut weights = Vec::with_capacity(BANDS);
        for band in 0..BANDS {
            let mut shape = Vec::with_capacity(bins);
            for bin in 0..bins {
                let f = bin as f64 * f64::from(sample_rate) / frame_size as f64;
                let left = (f - edges[band]) / (edges[band + 1] - edges[band]);
                let right = (edges[band + 2] - f) / (edges[band + 2] - edges[band + 1]);
                shape.push(left.min(right).max(0.0));
            }
            let first = shape.iter().position(|&v| v > 0.0).unwrap_or(0);
            let last = shape.iter().rposition(|&v| v > 0.0).unwrap_or(first);
            from.push(first);
            weights.push(shape[first..=last].iter().map(|&v| v as f32).collect());
        }
        Self {
            from,
            weights,
            level: 1.0 / (frame_size as f32).sqrt(),
        }
    }

    /**
     * Project one magnitude spectrum frame into 48 log-compressed mel bands.
     * @param magnitudes - STFT bin magnitudes.
     * @param out - Destination buffer appended with `BANDS` values.
     */
    fn write(&self, magnitudes: &[f32], out: &mut Vec<f32>) {
        for (band, shape) in self.weights.iter().enumerate() {
            let start = self.from[band];
            let sum = shape
                .iter()
                .enumerate()
                .fold(0.0_f32, |acc, (k, &w)| acc + w * magnitudes[start + k]);
            out.push((1.0 + 1_000.0 * self.level * sum).ln());
        }
    }
}

struct Conv1 {
    inputs: usize,
    outputs: usize,
    taps: usize,
    weights: Vec<f32>,
    bias: Vec<f32>,
}

struct Conv2 {
    inputs: usize,
    outputs: usize,
    band_taps: usize,
    weights: Vec<f32>,
    bias: Vec<f32>,
}

struct Layer {
    dilation: usize,
    listen: Conv1,
    back: Conv1,
}

struct BeatNet {
    front_one: Conv2,
    front_two: Conv2,
    mix: Conv1,
    layers: Vec<Layer>,
    head: Conv1,
    band_scale: Vec<f32>,
    band_shift: Vec<f32>,
}

struct ByteReader<'a> {
    data: &'a [u8],
    pos: usize,
}

impl<'a> ByteReader<'a> {
    /**
     * Create a big-endian reader over embedded weight bytes.
     * @param data - Raw model bytes.
     * @returns Reader positioned at byte zero.
     */
    fn new(data: &'a [u8]) -> Self {
        Self { data, pos: 0 }
    }

    fn read_u8(&mut self) -> Option<u8> {
        let byte = *self.data.get(self.pos)?;
        self.pos += 1;
        Some(byte)
    }

    fn read_i8(&mut self) -> Option<i8> {
        self.read_u8().map(|byte| byte as i8)
    }

    fn read_u16(&mut self) -> Option<u16> {
        let slice = self.data.get(self.pos..self.pos + 2)?;
        self.pos += 2;
        Some(u16::from_be_bytes([slice[0], slice[1]]))
    }

    fn read_u32(&mut self) -> Option<u32> {
        let slice = self.data.get(self.pos..self.pos + 4)?;
        self.pos += 4;
        Some(u32::from_be_bytes([slice[0], slice[1], slice[2], slice[3]]))
    }

    fn read_f32(&mut self) -> Option<f32> {
        self.read_u32().map(f32::from_bits)
    }

    fn read_weights(&mut self, outputs: usize, each: usize) -> Option<Vec<f32>> {
        let mut all = vec![0.0_f32; outputs * each];
        for output in 0..outputs {
            let scale = self.read_f32()?;
            for k in 0..each {
                all[output * each + k] = f32::from(self.read_i8()?) * scale;
            }
        }
        Some(all)
    }

    fn read_conv1(&mut self) -> Option<Conv1> {
        let inputs = usize::from(self.read_u16()?);
        let outputs = usize::from(self.read_u16()?);
        let taps = usize::from(self.read_u8()?);
        let weights = self.read_weights(outputs, inputs * taps)?;
        let mut bias = Vec::with_capacity(outputs);
        for _ in 0..outputs {
            bias.push(self.read_f32()?);
        }
        Some(Conv1 {
            inputs,
            outputs,
            taps,
            weights,
            bias,
        })
    }

    fn read_conv2(&mut self) -> Option<Conv2> {
        let inputs = usize::from(self.read_u16()?);
        let outputs = usize::from(self.read_u16()?);
        let band_taps = usize::from(self.read_u8()?);
        let weights = self.read_weights(outputs, inputs * 3 * band_taps)?;
        let mut bias = Vec::with_capacity(outputs);
        for _ in 0..outputs {
            bias.push(self.read_f32()?);
        }
        Some(Conv2 {
            inputs,
            outputs,
            band_taps,
            weights,
            bias,
        })
    }
}

impl BeatNet {
    /**
     * Load the embedded quantized beat detection network once per process.
     * @returns Parsed beat network if the embedded payload matches expectations.
     */
    fn shared() -> Option<&'static Self> {
        static MODEL: OnceLock<Option<BeatNet>> = OnceLock::new();
        MODEL.get_or_init(|| Self::read(MODEL_BYTES)).as_ref()
    }

    /**
     * Deserialize the big-endian quantized model format.
     * @param bytes - Model file contents.
     * @returns Parsed network, or None if truncated or invalid.
     */
    fn read(bytes: &[u8]) -> Option<Self> {
        let mut reader = ByteReader::new(bytes);
        if reader.read_u32()? != BEAT_NET_MAGIC {
            return None;
        }
        let mut band_scale = Vec::with_capacity(BANDS);
        for _ in 0..BANDS {
            band_scale.push(reader.read_f32()?);
        }
        let mut band_shift = Vec::with_capacity(BANDS);
        for _ in 0..BANDS {
            band_shift.push(reader.read_f32()?);
        }
        let front_one = reader.read_conv2()?;
        let front_two = reader.read_conv2()?;
        let mix = reader.read_conv1()?;
        let layer_count = usize::from(reader.read_u8()?);
        let mut layers = Vec::with_capacity(layer_count);
        for _ in 0..layer_count {
            let dilation = usize::from(reader.read_u16()?);
            let listen = reader.read_conv1()?;
            let back = reader.read_conv1()?;
            layers.push(Layer {
                dilation,
                listen,
                back,
            });
        }
        let head = reader.read_conv1()?;
        Some(Self {
            front_one,
            front_two,
            mix,
            layers,
            head,
            band_scale,
            band_shift,
        })
    }

    /**
     * Run the beat probability network across mel-band frames.
     * @param bands - Flattened `[frames][BANDS]` input array.
     * @param frames - Number of STFT frames in `bands`.
     * @returns Per-frame beat probabilities in [0, 1].
     */
    fn listen(&self, bands: &[f32], frames: usize) -> Vec<f32> {
        if frames == 0 {
            return Vec::new();
        }
        let mut state = self.front(bands, frames);
        let mut heard = vec![vec![0.0_f32; frames]; state.len()];
        let mut back = vec![vec![0.0_f32; frames]; state.len()];
        for layer in &self.layers {
            convolve(&layer.listen, &state, &mut heard, layer.dilation, frames);
            rectify(&mut heard);
            convolve(&layer.back, &heard, &mut back, 1, frames);
            for (dst, add) in state.iter_mut().zip(back.iter()) {
                for (value, &delta) in dst.iter_mut().zip(add.iter()) {
                    *value += delta;
                }
            }
        }
        rectify(&mut state);
        let mut out = vec![vec![0.0_f32; frames]; 2];
        convolve(&self.head, &state, &mut out, 1, frames);
        let mut beats = out.into_iter().next().unwrap_or_default();
        for value in &mut beats {
            *value = 1.0 / (1.0 + (-*value).exp());
        }
        beats
    }

    fn front(&self, bands: &[f32], frames: usize) -> Vec<Vec<f32>> {
        let mut out = vec![vec![0.0_f32; frames]; self.mix.outputs];
        let mut from = 0;
        while from < frames {
            let until = (from + BEAT_NET_STRETCH).min(frames);
            let first = from.saturating_sub(2);
            let span = (until + 2).min(frames) - first;
            let part = self.front_part(bands, first, span);
            let offset = from - first;
            let count = until - from;
            for (dst, src) in out.iter_mut().zip(part.iter()) {
                dst[from..until].copy_from_slice(&src[offset..offset + count]);
            }
            from += BEAT_NET_STRETCH;
        }
        out
    }

    fn front_part(&self, bands: &[f32], first: usize, frames: usize) -> Vec<Vec<f32>> {
        let planes: Vec<Vec<f32>> = (0..BANDS)
            .map(|b| {
                (0..frames)
                    .map(|t| bands[(first + t) * BANDS + b] * self.band_scale[b] + self.band_shift[b])
                    .collect()
            })
            .collect();
        let after_one = patch(&self.front_one, &[planes], frames);
        let after_two = patch(&self.front_two, &after_one, frames);
        let mut flat = Vec::with_capacity(after_two.len() * after_two[0].len());
        for group in after_two {
            flat.extend(group);
        }
        let mut out = vec![vec![0.0_f32; frames]; self.mix.outputs];
        convolve(&self.mix, &flat, &mut out, 1, frames);
        rectify(&mut out);
        out
    }
}

fn patch(conv: &Conv2, input: &[Vec<Vec<f32>>], frames: usize) -> Vec<Vec<Vec<f32>>> {
    let bands_in = input[0].len();
    let half = (conv.band_taps / 2) as isize;
    (0..conv.outputs)
        .map(|o| {
            (0..bands_in / 2)
                .map(|band| {
                    let mut row = vec![conv.bias[o]; frames];
                    for i in 0..conv.inputs {
                        for tap in 0..conv.band_taps {
                            let from = (band * 2) as isize + tap as isize - half;
                            if from < 0 || from >= bands_in as isize {
                                continue;
                            }
                            let source = &input[i][from as usize];
                            let at = ((o * conv.inputs + i) * 3) * conv.band_taps + tap;
                            let a = conv.weights[at];
                            let b = conv.weights[at + conv.band_taps];
                            let c = conv.weights[at + 2 * conv.band_taps];
                            for t in 1..frames.saturating_sub(1) {
                                row[t] += a * source[t - 1] + b * source[t] + c * source[t + 1];
                            }
                            row[0] += b * source[0] + if frames > 1 { c * source[1] } else { 0.0 };
                            if frames > 1 {
                                row[frames - 1] += a * source[frames - 2] + b * source[frames - 1];
                            }
                        }
                    }
                    for value in &mut row {
                        if *value < 0.0 {
                            *value = 0.0;
                        }
                    }
                    row
                })
                .collect()
        })
        .collect()
}

fn convolve(conv: &Conv1, input: &[Vec<f32>], output: &mut [Vec<f32>], dilation: usize, frames: usize) {
    for (o, row) in output.iter_mut().enumerate().take(conv.outputs) {
        row.fill(conv.bias[o]);
        for (i, source) in input.iter().enumerate().take(conv.inputs) {
            let at = (o * conv.inputs + i) * conv.taps;
            if conv.taps == 1 {
                let w = conv.weights[at];
                for (dst, &src) in row.iter_mut().zip(source.iter()) {
                    *dst += w * src;
                }
            } else {
                add_five(row, source, &conv.weights[at..at + 5], dilation, frames);
            }
        }
    }
}

fn add_five(row: &mut [f32], source: &[f32], weights: &[f32], step: usize, frames: usize) {
    let [a, b, c, d, e] = [weights[0], weights[1], weights[2], weights[3], weights[4]];
    let far = step * 2;
    let from = far.min(frames);
    let until = frames.saturating_sub(far).max(from);
    for t in from..until {
        row[t] += a * source[t - far]
            + b * source[t - step]
            + c * source[t]
            + d * source[t + step]
            + e * source[t + far];
    }
    for t in (0..from).chain(until..frames) {
        let mut sum = 0.0_f32;
        for (tap, &w) in weights.iter().enumerate() {
            let pos = t as isize + (tap as isize - 2) * step as isize;
            if pos >= 0 && pos < frames as isize {
                sum += w * source[pos as usize];
            }
        }
        row[t] += sum;
    }
}

fn rectify(rows: &mut [Vec<f32>]) {
    for row in rows {
        for value in row {
            if *value < 0.0 {
                *value = 0.0;
            }
        }
    }
}

/**
 * Estimate BPM from beat probability activations via dynamic programming.
 * @param heard - Per-frame beat probabilities from `BeatNet`.
 * @param frames_per_second - Activation frame rate.
 * @returns Estimated BPM when enough strong beats were tracked.
 */
fn track_bpm(heard: &[f32], frames_per_second: f32) -> Option<f64> {
    if heard.is_empty() {
        return None;
    }
    let fine_len = heard.len() * FINE;
    let fine: Vec<f32> = (0..fine_len)
        .map(|i| {
            let at = i / FINE;
            let part = (i % FINE) as f32 / FINE as f32;
            let next = (at + 1).min(heard.len() - 1);
            heard[at] * (1.0 - part) + heard[next] * part
        })
        .collect();
    let rate = frames_per_second * FINE as f32;
    let shortest = (60.0 / MAX_BPM * rate).round() as usize;
    let longest = (60.0 / MIN_BPM * rate).round() as usize;
    let gaps = longest - shortest + 1;
    if fine_len < longest * 4 {
        return None;
    }
    let on: Vec<f32> = fine
        .iter()
        .map(|&v| v.clamp(BEAT_FLOOR, 1.0 - BEAT_FLOOR).ln())
        .collect();
    let mut off = vec![0.0_f64; fine_len + 1];
    for t in 0..fine_len {
        off[t + 1] = off[t] + f64::from((1.0 - fine[t]).max(BEAT_FLOOR).ln());
    }
    let drift: Vec<Vec<f32>> = (0..gaps)
        .map(|to| {
            let target = (shortest + to) as f32;
            let reach = (target * MAX_DRIFT).round().max(1.0) as isize;
            (-reach..=reach)
                .map(|delta| {
                    let from = target + delta as f32;
                    -DRIFT_COST * (target / from - 1.0).abs()
                })
                .collect()
        })
        .collect();
    let lean: Vec<f32> = (0..gaps)
        .map(|g| {
            let octaves = (60.0 * rate / (shortest + g) as f32 / EVERYDAY_BPM).ln() / 2.0_f32.ln();
            TEMPO_LEAN * octaves * octaves
        })
        .collect();
    let ring_size = longest + 1;
    let mut score = vec![vec![0.0_f32; gaps]; ring_size];
    let mut came_from = vec![0_i8; fine_len * gaps];
    let mut current = vec![0.0_f32; gaps];
    for t in 0..fine_len {
        for g in 0..gaps {
            let gap = shortest + g;
            if t < gap {
                current[g] = off[t] as f32 + on[t];
                came_from[t * gaps + g] = -1;
                continue;
            }
            let prev = &score[(t - gap) % ring_size];
            let costs = &drift[g];
            let reach = costs.len() / 2;
            let low = g.saturating_sub(reach);
            let high = (g + reach).min(gaps - 1);
            let mut best = f32::NEG_INFINITY;
            let mut from = g;
            for k in low..=high {
                let value = prev[k] + costs[k + reach - g];
                if value > best {
                    best = value;
                    from = k;
                }
            }
            current[g] = best + (off[t] - off[t - gap + 1]) as f32 + on[t] - lean[g];
            came_from[t * gaps + g] = from as i8;
        }
        score[t % ring_size].copy_from_slice(&current);
    }
    let mut end = fine_len - 1;
    let mut gap = 0;
    let mut best = f32::NEG_INFINITY;
    for t in (fine_len - longest)..fine_len {
        let tail = (off[fine_len] - off[t + 1]) as f32;
        let row = &score[t % ring_size];
        for (g, &value) in row.iter().enumerate() {
            if value + tail > best {
                best = value + tail;
                end = t;
                gap = g;
            }
        }
    }
    let mut beats = Vec::new();
    let mut at = end as isize;
    while at >= 0 {
        beats.push(at as usize);
        let from = came_from[at as usize * gaps + gap];
        if from < 0 {
            break;
        }
        at -= (shortest + gap) as isize;
        gap = from as usize;
    }
    beats.reverse();
    if beats.len() < MIN_BEATS {
        return None;
    }
    let mut strength_sum = 0.0_f32;
    let mut placed = Vec::with_capacity(beats.len());
    for &beat in &beats {
        let near = (beat as f32 / FINE as f32).round() as usize;
        let start = near.saturating_sub(2);
        let stop = (near + 2).min(heard.len() - 1);
        strength_sum += heard[start..=stop]
            .iter()
            .copied()
            .fold(0.0_f32, f32::max);
        let settle_start = near.saturating_sub(1);
        let settle_stop = (near + 1).min(heard.len() - 1);
        let mut top = near.min(heard.len() - 1);
        for f in settle_start..=settle_stop {
            if heard[f] > heard[top] {
                top = f;
            }
        }
        if heard[top] < SETTLE_FLOOR || top == 0 || top == heard.len() - 1 {
            placed.push(beat as f32 / FINE as f32);
        } else {
            let before = (heard[top - 1] + 1e-4).ln();
            let peak = (heard[top] + 1e-4).ln();
            let after = (heard[top + 1] + 1e-4).ln();
            let bend = before - 2.0 * peak + after;
            let shift = if bend < 0.0 {
                (0.5 * (before - after) / bend).clamp(-0.5, 0.5)
            } else {
                0.0
            };
            placed.push(top as f32 + shift);
        }
    }
    if strength_sum / (beats.len() as f32) < MIN_BEAT_CONFIDENCE {
        return None;
    }
    let mut gaps_list: Vec<f32> = placed.windows(2).map(|pair| pair[1] - pair[0]).collect();
    gaps_list.sort_by(f32::total_cmp);
    let quarter = gaps_list.len() / 4;
    let middle = &gaps_list[quarter..gaps_list.len() - quarter];
    let mean = middle.iter().map(|&v| f64::from(v)).sum::<f64>() / middle.len() as f64;
    if mean <= 0.0 {
        None
    } else {
        Some(60.0 * f64::from(frames_per_second) / mean)
    }
}

pub(crate) struct MusicMeter {
    channels: usize,
    resampler: MonoResampler,
    frames_left: u64,
    ring: Vec<f32>,
    write_index: usize,
    heard: u64,
    since_hop: usize,
    frame_count: usize,
    spectrum: SpectrumReader,
    magnitudes: Vec<f32>,
    beat_bands: BeatBands,
    bands: Vec<f32>,
    key_finder: KeyFinder,
}

impl MusicMeter {
    /**
     * Create a streaming BPM and musical key listener over the first ten minutes of audio.
     * @param channels - Interleaved channel count.
     * @param sample_rate - Source stream sample rate in hertz.
     * @returns Initialized music meter.
     */
    pub(crate) fn new(channels: usize, sample_rate: u32) -> Self {
        Self {
            channels,
            resampler: MonoResampler::new(sample_rate, TARGET_SAMPLE_RATE),
            frames_left: u64::from(sample_rate) * MAX_SECONDS,
            ring: vec![0.0; BEAT_FRAME_SIZE],
            write_index: 0,
            heard: 0,
            since_hop: 0,
            frame_count: 0,
            spectrum: SpectrumReader::new(BEAT_FRAME_SIZE),
            magnitudes: vec![0.0; BEAT_FRAME_SIZE / 2 + 1],
            beat_bands: BeatBands::new(BEAT_FRAME_SIZE, TARGET_SAMPLE_RATE),
            bands: Vec::with_capacity(BANDS * 1_024),
            key_finder: KeyFinder::new(TARGET_SAMPLE_RATE),
        }
    }

    /**
     * Mix one sanitized frame to mono and push it into the resampler.
     * @param frame - Sanitized channel samples for one audio frame.
     */
    pub(crate) fn push_frame(&mut self, frame: &[f64]) {
        if self.frames_left == 0 {
            return;
        }
        self.frames_left -= 1;
        let mono = (frame.iter().sum::<f64>() / self.channels as f64) as f32;
        let Self {
            ring,
            write_index,
            heard,
            since_hop,
            frame_count,
            spectrum,
            magnitudes,
            beat_bands,
            bands,
            key_finder,
            ..
        } = self;
        self.resampler.push(mono, |chunk| {
            feed_resampled(
                chunk,
                ring,
                write_index,
                heard,
                since_hop,
                frame_count,
                spectrum,
                magnitudes,
                beat_bands,
                bands,
                key_finder,
            );
        });
    }

    /**
     * Flush pending samples and compute BPM and key when confident.
     * @returns Estimated tempo and key, or None for short or ambiguous audio.
     */
    pub(crate) fn finish(mut self) -> Option<MusicStats> {
        let Self {
            resampler,
            ring,
            write_index,
            heard,
            since_hop,
            frame_count,
            spectrum,
            magnitudes,
            beat_bands,
            bands,
            key_finder,
            ..
        } = &mut self;
        resampler.finish(|chunk| {
            feed_resampled(
                chunk,
                ring,
                write_index,
                heard,
                since_hop,
                frame_count,
                spectrum,
                magnitudes,
                beat_bands,
                bands,
                key_finder,
            );
        });
        if self.heard < u64::from(TARGET_SAMPLE_RATE) * MIN_SECONDS {
            return None;
        }
        let bpm = BeatNet::shared().and_then(|network| {
            let frames = self.bands.len() / BANDS;
            let activations = network.listen(&self.bands, frames);
            let per_second = TARGET_SAMPLE_RATE as f32 / BEAT_HOP as f32 / LISTEN_EVERY as f32;
            track_bpm(&activations, per_second)
        });
        let key = self
            .key_finder
            .find()
            .filter(|&(_, _, confidence)| confidence >= MIN_KEY_CONFIDENCE);
        if bpm.is_none() && key.is_none() {
            return None;
        }
        Some(MusicStats {
            bpm,
            pitch_class: key.map(|(pc, _, _)| pc),
            minor: key.is_some_and(|(_, minor, _)| minor),
        })
    }
}

#[allow(clippy::too_many_arguments)]
fn feed_resampled(
    chunk: &[f32],
    ring: &mut [f32],
    write_index: &mut usize,
    heard: &mut u64,
    since_hop: &mut usize,
    frame_count: &mut usize,
    spectrum: &mut SpectrumReader,
    magnitudes: &mut [f32],
    beat_bands: &BeatBands,
    bands: &mut Vec<f32>,
    key_finder: &mut KeyFinder,
) {
    for &sample in chunk {
        ring[*write_index] = sample;
        key_finder.feed(sample);
        *write_index = (*write_index + 1) & (BEAT_FRAME_SIZE - 1);
        *heard += 1;
        if *heard >= BEAT_FRAME_SIZE as u64 {
            *since_hop += 1;
            if *since_hop >= BEAT_HOP {
                *since_hop = 0;
                if *frame_count % LISTEN_EVERY == 0 {
                    spectrum.read(ring, *write_index, magnitudes);
                    beat_bands.write(magnitudes, bands);
                }
                *frame_count += 1;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The embedded weights parse cleanly and produce sane tempo and key on a steady click track.
    #[test]
    fn embedded_model_loads_and_detects_steady_click_and_chord() {
        assert!(BeatNet::shared().is_some());
        let rate = 44_100_u32;
        let frames = rate as usize * 30;
        let beat = rate as usize / 2;
        let mut meter = MusicMeter::new(1, rate);
        for i in 0..frames {
            let t = i as f64 / f64::from(rate);
            let chord = 0.1
                * ((2.0 * PI * 220.0 * t).sin()
                    + (2.0 * PI * 261.63 * t).sin()
                    + (2.0 * PI * 329.63 * t).sin());
            let at = i % beat;
            let click = if at < 2_000 {
                0.5 * (1.0 - at as f64 / 2_000.0)
                    * ((2.0 * PI * 90.0 * t).sin() + 0.5 * (2.0 * PI * 3_100.0 * t).sin())
            } else {
                0.0
            };
            meter.push_frame(&[chord + click]);
        }
        let music = meter.finish().expect("expected tempo or key");
        assert!(music.bpm.is_some() || music.pitch_class.is_some());
        if let Some(bpm) = music.bpm {
            assert!((110.0..=130.0).contains(&bpm), "unexpected bpm: {bpm}");
        }
    }
}
