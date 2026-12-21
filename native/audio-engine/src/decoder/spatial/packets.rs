use super::super::input::AudioInput;
use anyhow::{ensure, Result};
use ffmpeg_audio::{decode::io::IoContext, sys, FfErrorExt};
use std::{fs::File, ptr, slice};

/// Owns the local demuxer and one reusable packet. FFmpeg's PCM reader discards object metadata.
pub(super) struct Packets {
    context: *mut sys::AVFormatContext,
    packet: *mut sys::AVPacket,
    stream: i32,
    time_base: sys::AVRational,
    origin: i64,
    _io: IoContext,
}

// SAFETY: A decoder moves between workers only after join. No FFmpeg pointer escapes its owner.
unsafe impl Send for Packets {}

const MICROS: sys::AVRational = sys::AVRational {
    num: 1,
    den: 1_000_000,
};

impl Packets {
    /// Open the same local audio stream as AudioReader, retaining encoded access units.
    /// @param path - Local source path.
    /// @returns Demuxer with custom file I/O and a single selected audio stream.
    pub fn open(path: &str) -> Result<Self> {
        let io = IoContext::new(AudioInput::new(File::open(path)?)?)?;
        // SAFETY: The owner releases partial initialization on every error. Custom I/O outlives the context.
        unsafe {
            let mut input = Self {
                context: sys::avformat_alloc_context(),
                packet: sys::av_packet_alloc(),
                stream: -1,
                time_base: MICROS,
                origin: 0,
                _io: io,
            };
            ensure!(
                !input.context.is_null() && !input.packet.is_null(),
                "Cannot allocate audio demuxer"
            );
            (*input.context).pb = input._io.ctx;
            (*input.context).flags |= sys::AVFMT_FLAG_CUSTOM_IO as i32;
            sys::avformat_open_input(
                &mut input.context,
                ptr::null(),
                ptr::null_mut(),
                ptr::null_mut(),
            )
            .into_ff_result()?;
            sys::avformat_find_stream_info(input.context, ptr::null_mut()).into_ff_result()?;
            input.stream = sys::av_find_best_stream(
                input.context,
                sys::AVMediaType_AVMEDIA_TYPE_AUDIO,
                -1,
                -1,
                ptr::null_mut(),
                0,
            );
            input.stream.into_ff_result()?;
            let stream = &**(*input.context).streams.add(input.stream as usize);
            input.time_base = stream.time_base;
            if stream.start_time != sys::AV_NOPTS_VALUE {
                input.origin = stream.start_time;
            }
            Ok(input)
        }
    }

    /// Seek before the target so the bridge can recover sync and rebuild its object state.
    /// @param micros - Requested media position in microseconds.
    pub fn seek(&mut self, micros: i64) -> Result<()> {
        // SAFETY: The stream index and time base belong to this open context.
        unsafe {
            let pts =
                self.origin + sys::av_rescale_q((micros - 250_000).max(0), MICROS, self.time_base);
            sys::avformat_seek_file(self.context, self.stream, i64::MIN, pts, pts, 0)
                .into_ff_result()?;
        }
        Ok(())
    }

    /// Read one audio packet, borrowing the bytes until the next mutable call.
    /// @returns Optional relative timestamp in microseconds and payload, or None at EOF.
    pub fn next(&mut self) -> Result<Option<(Option<i64>, &[u8])>> {
        loop {
            // SAFETY: av_read_frame owns the payload until unref, which requires exclusive access.
            unsafe {
                sys::av_packet_unref(self.packet);
                let result = sys::av_read_frame(self.context, self.packet);
                if result == sys::AVERROR_EOF {
                    return Ok(None);
                }
                result.into_ff_result()?;
                let packet = &*self.packet;
                if packet.stream_index != self.stream || packet.size <= 0 {
                    continue;
                }
                let pts = (packet.pts != sys::AV_NOPTS_VALUE).then(|| {
                    sys::av_rescale_q(
                        packet.pts.saturating_sub(self.origin),
                        self.time_base,
                        MICROS,
                    )
                });
                return Ok(Some((
                    pts,
                    slice::from_raw_parts(packet.data, packet.size as usize),
                )));
            }
        }
    }
}

impl Drop for Packets {
    /// Release FFmpeg resources before dropping the backing file.
    fn drop(&mut self) {
        // SAFETY: Both pointers are exclusively owned and may be null during initialization.
        unsafe {
            sys::av_packet_free(&mut self.packet);
            sys::avformat_close_input(&mut self.context);
        }
    }
}
