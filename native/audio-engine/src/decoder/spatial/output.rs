use anyhow::{ensure, Result};
use ffmpeg_audio::{sys, FfErrorExt};
use std::ptr;

/// Converts interleaved headphone samples to either the device or FFT format.
pub(super) struct Output {
    context: *mut sys::SwrContext,
    channels: usize,
}

// SAFETY: Only the decoder worker can access this context, including after a seek.
unsafe impl Send for Output {}

impl Output {
    /// Create a converter for a fixed stereo input and negotiated destination.
    /// @param rate - Renderer sample rate.
    /// @param target - Output sample rate.
    /// @param channels - Destination channel count.
    /// @returns An initialized converter.
    pub fn new(rate: u32, target: u32, channels: u16) -> Result<Self> {
        let mut output = Self {
            context: ptr::null_mut(),
            channels: channels.into(),
        };
        // SAFETY: FFmpeg initializes both default layouts and copies them into the owned converter.
        unsafe {
            let mut src = std::mem::zeroed();
            let mut dst = std::mem::zeroed();
            sys::av_channel_layout_default(&mut src, 2);
            sys::av_channel_layout_default(&mut dst, i32::from(channels));
            let format = sys::AVSampleFormat_AV_SAMPLE_FMT_FLT;
            let result = sys::swr_alloc_set_opts2(
                &mut output.context,
                &dst,
                format,
                target as i32,
                &src,
                format,
                rate as i32,
                0,
                ptr::null_mut(),
            );
            sys::av_channel_layout_uninit(&mut src);
            sys::av_channel_layout_uninit(&mut dst);
            result.into_ff_result()?;
            sys::swr_init(output.context).into_ff_result()?;
        }
        Ok(output)
    }

    /// Discard any delayed samples following a seek.
    pub fn reset(&mut self) -> Result<()> {
        // SAFETY: Reinitializing this owned converter resets its internal delay line.
        unsafe {
            sys::swr_init(self.context).into_ff_result()?;
        }
        Ok(())
    }

    /// Convert one rendered block or drain delayed samples at EOF.
    /// @param input - Interleaved stereo, empty only at EOF.
    /// @param output - Reusable destination from the shared buffer pool.
    pub fn convert(&mut self, input: &[f32], output: &mut Vec<f32>) -> Result<()> {
        ensure!(input.len().is_multiple_of(2), "Incomplete headphone frame");
        let frames = i32::try_from(input.len() / 2)?;
        // SAFETY: The layouts are packed f32 and the destination holds the upper bound in frames.
        unsafe {
            let capacity = sys::swr_get_out_samples(self.context, frames).into_ff_result()?;
            output.resize(capacity as usize * self.channels, 0.0);
            let src = input.as_ptr().cast::<u8>();
            let dst = output.as_mut_ptr().cast::<u8>();
            let count = sys::swr_convert(
                self.context,
                &dst,
                capacity,
                if frames == 0 { ptr::null() } else { &src },
                frames,
            )
            .into_ff_result()?;
            output.truncate(count as usize * self.channels);
        }
        Ok(())
    }
}

impl Drop for Output {
    /// Release the owned resampling context.
    fn drop(&mut self) {
        // SAFETY: The converter has one owner, including on partial initialization.
        unsafe { sys::swr_free(&mut self.context) }
    }
}
