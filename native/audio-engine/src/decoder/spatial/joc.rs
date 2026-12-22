//! Specty's dec3 JOC check, restricted to the selected MP4 audio track.
use std::ops::Range;

/// Check for the type A extension without loading the movie header or audio payload.
/// @param length - Size of the input in bytes.
/// @param track_id - MP4 track selected by FFmpeg.
/// @param read - Read an exact slice at an absolute file offset.
/// @returns Whether the selected E-AC-3 sample description signals JOC.
pub(super) fn has_joc(
    length: u64,
    track_id: u32,
    read: impl FnMut(u64, &mut [u8]) -> bool,
) -> bool {
    let mut boxes = Boxes {
        read,
        remaining: 4096,
    };
    let Some(mut movie) = boxes.find(&mut (0..length), b"moov") else {
        return false;
    };
    while let Some(mut track) = boxes.find(&mut movie, b"trak") {
        let Some(header) = boxes.find(&mut track.clone(), b"tkhd") else {
            continue;
        };
        let mut version = [0];
        if !boxes.field(&header, 0, &mut version) {
            continue;
        }
        let offset = match version[0] {
            0 => 12,
            1 => 20,
            _ => continue,
        };
        let mut id = [0; 4];
        if !boxes.field(&header, offset, &mut id) || u32::from_be_bytes(id) != track_id {
            continue;
        }
        for kind in [b"mdia", b"minf", b"stbl", b"stsd"] {
            let Some(child) = boxes.find(&mut track, kind) else {
                return false;
            };
            track = child;
        }
        track.start += 8; // FullBox flags and sample description count.
        while let Some(mut entry) = boxes.find(&mut track, b"ec-3") {
            let mut version = [0; 2];
            if !boxes.field(&entry, 8, &mut version) {
                continue;
            }
            entry.start += match u16::from_be_bytes(version) {
                0 => 28,
                1 => 44,
                2 => 64,
                _ => continue,
            };
            if let Some(config) = boxes.find(&mut entry, b"dec3") {
                // Two header bytes, up to eight four-byte substreams, and the JOC extension.
                let mut data = [0; 36];
                let size = (config.end - config.start).min(data.len() as u64) as usize;
                if size < 7 || !boxes.field(&config, 0, &mut data[..size]) {
                    continue;
                }
                let mut pos = 2;
                for _ in 0..=(data[1] & 7) {
                    let dependent = (data[pos + 2] >> 1) & 15;
                    pos += if dependent == 0 { 3 } else { 4 };
                }
                if pos + 2 <= size && data[pos] & 1 != 0 {
                    return true;
                }
            }
        }
        break;
    }
    false
}

struct Boxes<R> {
    read: R,
    remaining: usize,
}

impl<R: FnMut(u64, &mut [u8]) -> bool> Boxes<R> {
    /// Read a field only when it fits entirely inside its parent.
    /// @param parent - Payload boundaries in the file.
    /// @param offset - Field position relative to the payload.
    /// @param bytes - Destination for the complete field.
    /// @returns Whether all requested bytes were read.
    fn field(&mut self, parent: &Range<u64>, offset: u64, bytes: &mut [u8]) -> bool {
        parent.end.saturating_sub(parent.start) >= offset + bytes.len() as u64
            && (self.read)(parent.start + offset, bytes)
    }

    /// Skip sibling boxes by size, bounding reads even for files with many tiny boxes.
    /// @param parent - Remaining bytes of the enclosing container, advanced past each box.
    /// @param kind - Four-byte box type to find.
    /// @returns The matching payload range when the box is complete.
    fn find(&mut self, parent: &mut Range<u64>, kind: &[u8; 4]) -> Option<Range<u64>> {
        let mut header = [0; 8];
        while self.remaining > 0 && self.field(parent, 0, &mut header) {
            self.remaining -= 1;
            let (size, prefix) = match u32::from_be_bytes(header[..4].try_into().unwrap()) {
                0 => (parent.end - parent.start, 8),
                1 => {
                    let mut large = [0; 8];
                    if !self.field(parent, 8, &mut large) {
                        return None;
                    }
                    (u64::from_be_bytes(large), 16)
                }
                size => (u64::from(size), 8),
            };
            if size < prefix || size > parent.end - parent.start {
                return None;
            }
            let start = parent.start + prefix;
            parent.start += size;
            if &header[4..] == kind {
                return Some(start..parent.start);
            }
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Build one bounded ISO media box for a synthetic movie.
    /// @param kind - Four-character box type.
    /// @param payload - Bytes after the box header.
    /// @returns A complete box with a big-endian length.
    fn atom(kind: &[u8; 4], payload: &[u8]) -> Vec<u8> {
        let size = (payload.len() as u32 + 8).to_be_bytes();
        [size.as_slice(), kind, payload].concat()
    }

    /// Build a track with a single Dolby Digital Plus sample description.
    /// @param id - Track identifier in the movie header.
    /// @param config - Dolby decoder configuration.
    /// @returns A track with the supplied dec3 payload.
    fn track(id: u32, config: &[u8]) -> Vec<u8> {
        let header = atom(b"tkhd", &[&[0; 12][..], &id.to_be_bytes()].concat());
        let entry = atom(b"ec-3", &[&[0; 28][..], &atom(b"dec3", config)].concat());
        let mut table = atom(b"stsd", &[&[0, 0, 0, 0, 0, 0, 0, 1][..], &entry].concat());
        for kind in [b"stbl", b"minf", b"mdia"] {
            table = atom(kind, &table);
        }
        atom(b"trak", &[header, table].concat())
    }

    /// Run the probe on a memory-backed file.
    /// @param file - MP4 bytes.
    /// @param id - Selected audio track.
    /// @returns Whether the selected track signals JOC.
    fn probe(file: &[u8], id: u32) -> bool {
        has_joc(file.len() as u64, id, |offset, bytes| {
            let start = offset as usize;
            bytes.copy_from_slice(&file[start..start + bytes.len()]);
            true
        })
    }

    #[test]
    fn only_the_selected_stream_can_signal_joc() {
        let ordinary = track(1, &[0x18, 0, 0x20, 0x0f, 0, 0, 16]);
        let joc = track(2, &[0x18, 0, 0x20, 0x0f, 0, 1, 16]);
        let file = atom(b"moov", &[ordinary, joc].concat());
        assert!(!probe(&file, 1));
        assert!(probe(&file, 2));
        assert!(!probe(&file, 3));
        for length in 0..file.len() {
            assert!(!probe(&file[..length], 2));
        }
    }

    #[test]
    fn accounts_for_dependent_substreams_and_rejects_incomplete_extensions() {
        let config = [0, 1, 0, 0, 2, 0, 0, 0, 0, 1, 16];
        for length in 0..=config.len() {
            let file = atom(b"moov", &track(1, &config[..length]));
            assert_eq!(probe(&file, 1), length == config.len());
        }
        assert!(!probe(&atom(b"moov", &track(1, &[0xff; 8])), 1));
        assert!(!probe(&atom(b"free", &track(1, &config)), 1));
    }
}
