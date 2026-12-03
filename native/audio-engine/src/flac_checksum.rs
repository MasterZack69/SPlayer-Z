use ffmpeg_audio::decode::io::ReadSeek;

/// Streaming verification of FLAC's interleaved little-endian PCM digest.
pub(crate) struct FlacChecksum {
    channels: usize,
    width: usize,
    expected: [u8; 16],
    digest: md5::Context,
    bytes: Vec<u8>,
}

impl FlacChecksum {
    /// Read STREAMINFO after any leading ID3v2 tags. The caller rewinds before decoding.
    /// @param input - Seekable source at its beginning.
    /// @returns A verifier only for stored digests reproducible from float PCM.
    pub(crate) fn read(input: &mut dyn ReadSeek) -> Option<Self> {
        let mut header = [0; 10];
        loop {
            input.read_exact(&mut header).ok()?;
            if &header[..3] != b"ID3" {
                break;
            }
            if !(2..=4).contains(&header[3]) || header[6..].iter().any(|b| b & 0x80 != 0) {
                return None;
            }
            let length = header[6..]
                .iter()
                .fold(0_i64, |n, b| (n << 7) | i64::from(*b));
            let footer = if header[3] == 4 && header[5] & 0x10 != 0 {
                10
            } else {
                0
            };
            input.seek_relative(length + footer).ok()?;
        }
        if &header[..4] != b"fLaC" || header[4] & 0x7f != 0 || header[5..8] != [0, 0, 34] {
            return None;
        }
        let mut info = [0; 34];
        info[..2].copy_from_slice(&header[8..]);
        input.read_exact(&mut info[2..]).ok()?;
        let channels = usize::from(((info[12] >> 1) & 7) + 1);
        let bits = (((info[12] & 1) << 4) | (info[13] >> 4)) + 1;
        let expected: [u8; 16] = info[18..].try_into().ok()?;
        if channels > 2 || !matches!(bits, 16 | 24) || expected == [0; 16] {
            return None;
        }
        Some(Self {
            channels,
            width: usize::from(bits / 8),
            expected,
            digest: md5::Context::new(),
            bytes: Vec::new(),
        })
    }

    /// @returns The channel count encoded in STREAMINFO.
    pub(crate) fn channels(&self) -> usize {
        self.channels
    }

    /// Hash one decoder frame in the sample representation used by FLAC.
    /// @param samples - Interleaved samples at the original rate and channel count.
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

    /// @returns Whether the entire decoded stream matches the stored digest.
    pub(crate) fn matches(self) -> bool {
        self.digest.finalize().0 == self.expected
    }
}
