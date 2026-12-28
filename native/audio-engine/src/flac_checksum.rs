use ffmpeg_audio::decode::io::ReadSeek;

const VORBIS_COMMENT: u8 = 4;
const MAX_BLOCKS: usize = 64;
const MAX_ENCODER_BYTES: usize = 120;

/// Metadata extracted from a FLAC file's header blocks before decoding.
pub(crate) struct FlacHeader {
    pub checksum: Option<FlacChecksum>,
    pub encoder: Option<String>,
}

/// Streaming verification of FLAC's interleaved little-endian PCM digest.
pub(crate) struct FlacChecksum {
    channels: usize,
    width: usize,
    expected: [u8; 16],
    digest: md5::Context,
    bytes: Vec<u8>,
}

impl FlacChecksum {
    /**
     * Read STREAMINFO and the VORBIS_COMMENT encoder string after any leading ID3v2 tags.
     * The caller rewinds before decoding.
     * @param input - Seekable source positioned at its beginning.
     * @returns Optional checksum verifier and optional FLAC vendor encoder name.
     */
    pub(crate) fn read(input: &mut dyn ReadSeek) -> FlacHeader {
        let mut header = [0; 10];
        loop {
            if input.read_exact(&mut header).is_err() {
                return FlacHeader {
                    checksum: None,
                    encoder: None,
                };
            }
            if &header[..3] != b"ID3" {
                break;
            }
            if !(2..=4).contains(&header[3]) || header[6..].iter().any(|b| b & 0x80 != 0) {
                return FlacHeader {
                    checksum: None,
                    encoder: None,
                };
            }
            let length = header[6..]
                .iter()
                .fold(0_i64, |n, b| (n << 7) | i64::from(*b));
            let footer = if header[3] == 4 && header[5] & 0x10 != 0 {
                10
            } else {
                0
            };
            if input.seek_relative(length + footer).is_err() {
                return FlacHeader {
                    checksum: None,
                    encoder: None,
                };
            }
        }
        if &header[..4] != b"fLaC" || header[4] & 0x7f != 0 || header[5..8] != [0, 0, 34] {
            return FlacHeader {
                checksum: None,
                encoder: None,
            };
        }
        let is_last = header[4] & 0x80 != 0;
        let mut info = [0; 34];
        info[..2].copy_from_slice(&header[8..]);
        if input.read_exact(&mut info[2..]).is_err() {
            return FlacHeader {
                checksum: None,
                encoder: None,
            };
        }
        let channels = usize::from(((info[12] >> 1) & 7) + 1);
        let bits = (((info[12] & 1) << 4) | (info[13] >> 4)) + 1;
        let checksum = info[18..].try_into().ok().and_then(|expected: [u8; 16]| {
            if channels > 2 || !matches!(bits, 16 | 24) || expected == [0; 16] {
                None
            } else {
                Some(Self {
                    channels,
                    width: usize::from(bits / 8),
                    expected,
                    digest: md5::Context::new(),
                    bytes: Vec::new(),
                })
            }
        });
        let encoder = if is_last {
            None
        } else {
            read_encoder(input)
        };
        FlacHeader { checksum, encoder }
    }

    /** @returns The channel count encoded in STREAMINFO. */
    pub(crate) fn channels(&self) -> usize {
        self.channels
    }

    /**
     * Hash one decoder frame in the sample representation used by FLAC.
     * @param samples - Interleaved samples at the original rate and channel count.
     */
    pub(crate) fn update(&mut self, samples: &[f32]) {
        let scale = (1 << (self.width * 8 - 1)) as f32;
        self.bytes.clear();
        for sample in samples {
            let pcm = (sample * scale).round() as i32;
            self.bytes
                .extend_from_slice(&pcm.to_le_bytes()[..self.width]);
        }
        self.digest.consume(&self.bytes);
    }

    /** @returns Whether the entire decoded stream matches the stored digest. */
    pub(crate) fn matches(self) -> bool {
        self.digest.finalize().0 == self.expected
    }
}

/**
 * Walk metadata blocks following STREAMINFO to read the VORBIS_COMMENT vendor string.
 * @param input - Seekable source positioned right after STREAMINFO.
 * @returns Trimmed encoder string when present and non-empty.
 */
fn read_encoder(input: &mut dyn ReadSeek) -> Option<String> {
    let mut head = [0_u8; 4];
    for _ in 0..MAX_BLOCKS {
        input.read_exact(&mut head).ok()?;
        let length = ((u32::from(head[1]) << 16) | (u32::from(head[2]) << 8) | u32::from(head[3]))
            as usize;
        if head[0] & 0x7f == VORBIS_COMMENT {
            if length < 4 {
                return None;
            }
            let mut size = [0_u8; 4];
            input.read_exact(&mut size).ok()?;
            let count = u32::from_le_bytes(size) as usize;
            if count == 0 || count > length - 4 {
                return None;
            }
            let mut vendor = vec![0_u8; count.min(MAX_ENCODER_BYTES)];
            input.read_exact(&mut vendor).ok()?;
            let text = String::from_utf8(vendor).ok()?;
            let trimmed = text.trim();
            return (!trimmed.is_empty()).then(|| trimmed.to_string());
        }
        if head[0] & 0x80 != 0 {
            return None;
        }
        input.seek_relative(length as i64).ok()?;
    }
    None
}
