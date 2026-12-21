use super::*;
use crate::dsp::limiter::OutputLimiter;

/// Process one playback block and limit peaks when any processing stage is active.
/// @param chunk - Device and FFT audio.
/// @param equalizer - Equalizer state.
/// @param tempo - Time stretch and pitch state.
/// @param limiter - Output peak limiter.
/// @param tempo_scratch - Reusable time stretch buffer.
/// @param channels - Playback channel count.
/// @param input_processed - Whether spatial rendering or normalization changed the input.
/// @returns Audio ready for the output queue.
fn process_audio_chunk(
    mut chunk: AudioChunk,
    equalizer: &Mutex<Equalizer>,
    tempo: &Mutex<StretchProcessor>,
    limiter: &mut OutputLimiter,
    tempo_scratch: &mut Vec<f32>,
    channels: u16,
    input_processed: bool,
) -> AudioChunk {
    if chunk.player_samples.is_empty() {
        return chunk;
    }

    let eq_enabled = {
        let mut eq = equalizer.lock();
        if eq.enabled() {
            eq.process_interleaved(&mut chunk.player_samples);
            true
        } else {
            false
        }
    };

    if tempo.lock().is_bypass() {
        // Preserve the original samples only when all processing is bypassed.
        if eq_enabled || input_processed {
            limiter.process(&mut chunk.player_samples, channels);
        }
        return chunk;
    }

    tempo_scratch.clear();
    tempo.lock().process(&chunk.player_samples, tempo_scratch);
    limiter.process(tempo_scratch, channels);
    std::mem::swap(&mut chunk.player_samples, tempo_scratch);
    chunk
}

/// Drain decoded blocks until playback completes or stops.
/// @param shared - Decoder and playback buffers.
/// @param equalizer - Active equalizer state.
/// @param tempo - Active time stretch and pitch state.
fn run_dsp_loop(shared: &Shared, equalizer: &Mutex<Equalizer>, tempo: &Mutex<StretchProcessor>) {
    let mut limiter = OutputLimiter::new();
    let mut tempo_scratch = shared.take_player_buffer();
    while let Some(chunk) = shared.pop_decoded() {
        let chunk = process_audio_chunk(
            chunk,
            equalizer,
            tempo,
            &mut limiter,
            &mut tempo_scratch,
            shared.channels(),
            shared.is_normalization_enabled() || shared.spatial_mode.get().is_some(),
        );
        shared.push_output(chunk);
        if shared.is_stopping() {
            break;
        }
    }
    shared.recycle_player_buffer(tempo_scratch);
}

pub(super) fn run_dsp_safely(
    shared: Arc<Shared>,
    equalizer: Arc<Mutex<Equalizer>>,
    tempo: Arc<Mutex<StretchProcessor>>,
) {
    let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        run_dsp_loop(&shared, &equalizer, &tempo);
    }));
    if result.is_err() {
        shared.mark_decode_failed();
    }
    shared.mark_output_eof();
}

#[cfg(test)]
#[path = "tests/processing.rs"]
mod tests;
