//! Treble compensation for the measured KEMAR Atmos render.
use std::f64::consts::TAU;

pub(super) struct KemarShelf {
    b: [f64; 3],
    a: [f64; 2],
    history: [[f64; 2]; 2],
}

impl KemarShelf {
    /// Design an RBJ high shelf at the renderer's rate, before device resampling.
    /// @param rate - Source sample rate in Hz.
    /// @returns A stereo filter with independent, initially silent channels.
    pub(super) fn new(rate: u32) -> Self {
        const GAIN_DB: f64 = -8.5;
        const MIDPOINT_HZ: f64 = 2_100.0;
        #[expect(
            clippy::approx_constant,
            reason = "Match the exact Q of the FFmpeg reference"
        )]
        const Q: f64 = 0.7071;
        let gain = 10.0_f64.powf(GAIN_DB / 40.0);
        let (sin, cos) = (TAU * MIDPOINT_HZ / f64::from(rate)).sin_cos();
        // FFmpeg's treble filter uses an effective shelf Q of sqrt(2) times its width.
        let beta = (gain / 2.0).sqrt() * sin / Q;
        let sum = gain + 1.0;
        let diff = gain - 1.0;
        let a0 = sum - diff * cos + beta;
        Self {
            b: [
                gain * (sum + diff * cos + beta) / a0,
                -2.0 * gain * (diff + sum * cos) / a0,
                gain * (sum + diff * cos - beta) / a0,
            ],
            a: [
                2.0 * (diff - sum * cos) / a0,
                (sum - diff * cos - beta) / a0,
            ],
            history: [[0.0; 2]; 2],
        }
    }

    /// Filter one rendered block, preserving the phase relationship between ears.
    /// @param samples - Interleaved left and right samples, including any seek preroll.
    pub(super) fn process(&mut self, samples: &mut [f32]) {
        let [b0, b1, b2] = self.b;
        let [a1, a2] = self.a;
        for frame in samples.as_chunks_mut::<2>().0 {
            for (sample, [z1, z2]) in frame.iter_mut().zip(&mut self.history) {
                let x = f64::from(*sample);
                let y = b0 * x + *z1;
                *z1 = b1 * x - a1 * y + *z2;
                *z2 = b2 * x - a2 * y;
                *sample = y as f32;
            }
        }
    }

    /// Discard the old playback position's filter history before preroll.
    pub(super) fn reset(&mut self) {
        self.history = [[0.0; 2]; 2];
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Match the FFmpeg treble filter's 48 kHz impulse across block boundaries and seeks.
    #[test]
    fn matches_reference_and_keeps_ears_independent() {
        let reference = [0.4053111, 0.06508515, 0.07468203, 0.07929477, 0.07969403];
        let mut filter = KemarShelf::new(48_000);
        for ear in 0..2 {
            let mut samples = [0.0; 10];
            samples[ear] = 1.0;
            filter.process(&mut samples[..4]);
            filter.process(&mut samples[4..]);
            for (frame, expected) in samples.as_chunks::<2>().0.iter().zip(reference) {
                assert!((frame[ear] - expected).abs() < 1e-7);
                assert_eq!(frame[1 - ear], 0.0);
            }
            filter.reset();
        }
    }

    /// Check the shelf endpoints and midpoint across Dolby source rates.
    #[test]
    fn response_tracks_source_rate() {
        for rate in [44_100, 48_000, 96_000, 192_000] {
            let mut impulse = [0.0; 2048];
            impulse[0] = 1.0;
            KemarShelf::new(rate).process(&mut impulse);
            for (hz, expected_db) in [(0.0, 0.0), (2_100.0, -4.25), (f64::from(rate) / 2.0, -8.5)] {
                let (mut re, mut im) = (0.0, 0.0);
                for (i, frame) in impulse.as_chunks::<2>().0.iter().enumerate() {
                    let (sin, cos) = (TAU * hz * i as f64 / f64::from(rate)).sin_cos();
                    re += f64::from(frame[0]) * cos;
                    im += f64::from(frame[0]) * sin;
                }
                let db = 20.0 * re.hypot(im).log10();
                assert!(
                    (db - expected_db).abs() < 0.001,
                    "{rate} Hz, {hz} Hz tone: {db} dB"
                );
            }
        }
    }
}
