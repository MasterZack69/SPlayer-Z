use super::*;
use crate::decoder::buffer::PopResult;

#[test]
fn panic_marks_decode_failed_and_finishes_source() {
    let shared = Shared::new(48_000, DEFAULT_OUTPUT_CHANNELS);

    run_decode_safely(&shared, || panic!("模拟解码 panic"));

    assert!(shared.is_decode_failed());
    assert!(shared.pop_decoded().is_none());
    shared.mark_output_eof();
    assert!(matches!(shared.try_pop(), PopResult::Finished));
}

#[test]
fn normal_completion_does_not_mark_decode_failed() {
    let shared = Shared::new(48_000, DEFAULT_OUTPUT_CHANNELS);

    run_decode_safely(&shared, || {});

    assert!(!shared.is_decode_failed());
    assert!(shared.pop_decoded().is_none());
    shared.mark_output_eof();
    assert!(matches!(shared.try_pop(), PopResult::Finished));
}

/// Verify metadata detection, the retained first packet, seek preroll and EOF against Harletty's JOC fixture.
#[test]
#[ignore = "Set SPLAYER_JOC_FIXTURE to Harletty v0.10.0 harletty/tests/fixtures/joc_atmos_1s.eac3"]
fn spatial_joc_preserves_objects_and_seek_position() {
    let source = std::env::var("SPLAYER_JOC_FIXTURE").unwrap();
    let mut prepared = prepare_decode(&source, None, HttpCancelHandle::new()).unwrap();
    let shared = Shared::new(44_100, 2);
    let config = spatial::SpatialAudioSettings {
        enabled: true,
        ..Default::default()
    };
    let mut decoder = spatial::SpatialDecoder::open(
        &source,
        &prepared.reader,
        &prepared.metadata,
        config,
        &shared,
        0.0,
    )
    .unwrap()
    .expect("Atmos must render with channel virtualization disabled");
    assert_eq!(decoder.mode, "atmos");
    for (start, frames) in [(0.0, 72_192), (0.5, 48_192)] {
        if start > 0.0 {
            decoder.seek(start).unwrap();
        }
        let mut all = Vec::new();
        let mut fft_count = 0;
        let mut player = Vec::new();
        let mut fft = Vec::new();
        for _ in 0..128 {
            player.clear();
            fft.clear();
            let eof = decoder
                .read(&mut prepared.reader, &mut player, &mut fft)
                .unwrap();
            all.extend_from_slice(&player);
            fft_count += fft.len();
            if eof {
                break;
            }
        }
        assert_eq!(fft_count, frames * 2);
        assert_eq!(all.len(), (frames * 44_100usize).div_ceil(48_000) * 2);
        assert!(all.iter().all(|v| v.is_finite()));
        assert!(all
            .as_chunks::<2>()
            .0
            .iter()
            .any(|s| (s[0] - s[1]).abs() > 0.001));
    }
}
