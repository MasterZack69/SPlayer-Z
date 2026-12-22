use super::super::input::AudioInput;
use anyhow::{ensure, Result};
use ffmpeg_audio::{decode::io::IoContext, sys, FfErrorExt, HttpAudioSource, HttpCancelHandle};
use std::{fs::File, ptr, slice};

/// Read the selected Dolby stream's profile without starting a spatial renderer.
/// @param source - Local path or authorized media URL.
/// @param codec - Codec selected by the PCM reader.
/// @param remote - Cancellation handle for a network source only.
/// @returns A confirmed profile result or None for other codecs.
pub(crate) fn probe_atmos(
    source: &str,
    codec: &str,
    remote: Option<&HttpCancelHandle>,
) -> Result<Option<bool>> {
    if !matches!(codec, "eac3" | "truehd") {
        return Ok(None);
    }
    let packets = if let Some(cancel) = remote {
        let http = HttpAudioSource::new_with_cancel_handle(source, cancel)?;
        Packets::from_io(IoContext::new(AudioInput::new(http)?)?)?
    } else {
        Packets::open(source)?
    };
    if packets.atmos_profile || codec != "eac3" {
        return Ok(Some(packets.atmos_profile));
    }
    // Some MP4 muxers signal JOC only in dec3. This probe owns the demuxer and never decodes from it.
    // SAFETY: The selected stream and custom AVIO context live until packets is dropped.
    unsafe {
        let stream = &**(*packets.context).streams.add(packets.stream as usize);
        if (*stream.codecpar).codec_tag != u32::from_le_bytes(*b"ec-3") {
            return Ok(Some(false));
        }
        let io = packets.io.ctx;
        let length = sys::avio_size(io);
        let joc = length > 0
            && super::joc::has_joc(length as u64, stream.id as u32, |pos, bytes| {
                sys::avio_seek(io, pos as i64, libc::SEEK_SET) == pos as i64
                    && sys::avio_read(io, bytes.as_mut_ptr(), bytes.len() as i32)
                        == bytes.len() as i32
            });
        Ok(Some(joc))
    }
}

/// Owns the demuxer and one reusable packet. FFmpeg's PCM reader discards object metadata.
pub(super) struct Packets {
    pub(super) atmos_profile: bool,
    context: *mut sys::AVFormatContext,
    packet: *mut sys::AVPacket,
    stream: i32,
    time_base: sys::AVRational,
    origin: i64,
    io: IoContext,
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
        Self::from_io(io)
    }

    /// Select the same audio stream as the FFmpeg PCM reader.
    /// @param io - Buffered, seekable input owned by the demuxer.
    /// @returns Demuxer with the selected stream's timing and profile.
    fn from_io(io: IoContext) -> Result<Self> {
        // SAFETY: The owner releases partial initialization on every error. Custom I/O outlives the context.
        unsafe {
            let mut input = Self {
                atmos_profile: false,
                context: sys::avformat_alloc_context(),
                packet: sys::av_packet_alloc(),
                stream: -1,
                time_base: MICROS,
                origin: 0,
                io,
            };
            ensure!(
                !input.context.is_null() && !input.packet.is_null(),
                "Cannot allocate audio demuxer"
            );
            (*input.context).pb = input.io.ctx;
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
            let codec = &*stream.codecpar;
            input.atmos_profile = match codec.codec_id {
                sys::AVCodecID_AV_CODEC_ID_TRUEHD => {
                    codec.profile == sys::AV_PROFILE_TRUEHD_ATMOS as i32
                }
                sys::AVCodecID_AV_CODEC_ID_EAC3 => {
                    codec.profile == sys::AV_PROFILE_EAC3_DDP_ATMOS as i32
                }
                _ => false,
            };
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
