use super::*;
use cpal::{SupportedBufferSize, SupportedStreamConfigRange};

/// Describe one playback format without accessing audio hardware.
/// @param channels - Number of interleaved channels.
/// @param format - PCM sample representation.
/// @param rate - Only supported sample rate.
/// @returns A single-rate CPAL capability range.
fn range(channels: u16, format: SampleFormat, rate: u32) -> SupportedStreamConfigRange {
    SupportedStreamConfigRange::new(channels, rate, rate, SupportedBufferSize::Unknown, format)
}

#[test]
fn alsa_uses_the_source_rate_or_the_same_default_as_cpal() {
    let cd = range(2, SampleFormat::I32, 44_100);
    let default = range(2, SampleFormat::I32, 48_000);
    let ranges = [default, range(1, SampleFormat::F32, 96_000), cd];
    assert_eq!(
        select_config(&ranges, None, Some(44_100)),
        Some(cd.with_max_sample_rate())
    );
    for rate in [None, Some(48_000), Some(192_000)] {
        assert_eq!(
            select_config(&ranges, None, rate),
            Some(default.with_max_sample_rate())
        );
    }
    assert_eq!(select_config(&[], None, Some(44_100)), None);
}

#[test]
fn requested_rate_prefers_default_format_then_channel_count_in_device_order() {
    let default = range(2, SampleFormat::F32, 48_000).with_max_sample_rate();
    let ranges = [
        range(1, SampleFormat::I8, 44_100),
        range(2, SampleFormat::I32, 44_100),
        range(2, SampleFormat::I16, 44_100),
        range(1, SampleFormat::F32, 44_100),
        range(2, SampleFormat::F32, 44_100),
    ];
    for (count, expected) in [(1, 0), (3, 1), (4, 3), (5, 4)] {
        assert_eq!(
            select_config(&ranges[..count], Some(default), Some(44_100)),
            Some(ranges[expected].with_max_sample_rate())
        );
    }
    assert_eq!(
        select_config(&[], Some(default), Some(96_000)),
        Some(default)
    );
}

#[test]
fn hides_synthetic_default_devices_from_the_selectable_list() {
    assert_eq!(is_synthetic_default_device("default_output"), true);
    assert_eq!(is_synthetic_default_device("default_sink"), true);
}

#[test]
fn keeps_real_devices_in_the_selectable_list() {
    assert!(!is_synthetic_default_device("Built-in Audio Analog Stereo"));
    assert!(!is_synthetic_default_device("扬声器 (Realtek(R) Audio)"));
}

/// `find_device` 先按 `DeviceId` 解析、失败才回退显示名，旧配置存的显示名必须落到回退分支
#[test]
fn legacy_display_names_do_not_parse_as_device_ids() {
    assert!("扬声器 (Realtek(R) Audio)"
        .parse::<cpal::DeviceId>()
        .is_err());
    assert!("Built-in Audio Analog Stereo"
        .parse::<cpal::DeviceId>()
        .is_err());
    assert!("AppleHDAEngineOutput:1B,0,1,0:0"
        .parse::<cpal::DeviceId>()
        .is_err());
}
