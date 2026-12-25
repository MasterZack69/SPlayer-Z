use std::collections::HashMap;

use ffmpeg_audio::SourceAudioInfo;

mod cover;
mod editor;
mod folder_cover;
mod lyrics;
mod tag_fields;
mod year;
pub use year::parse_year;

pub use cover::{
    cover_thumb_path, extract_cover_thumbnail, make_thumbnail_jpeg, read_attached_pic,
};
pub use editor::{read_tags, write_tags, TagWriteRequest};
pub use lyrics::{extract_embedded_lyric, find_all_external_lyrics, ExternalLyric};

/// 音频元数据（包含封面路径和歌词）
#[derive(Clone, Default)]
pub struct AudioMetadata {
    pub title: Option<String>,
    pub explicit: bool,
    pub artist: Option<String>,
    pub album: Option<String>,
    /// 注释/副标题
    pub comment: Option<String>,
    /// 流派原始标签文本（可能包含多个流派，交由 JS 侧解析）
    pub genre: Option<String>,
    pub duration_secs: f64,
    /// 播放采样率（重采样后，用于音频输出）
    pub sample_rate: u32,
    /// 音源原始声道数
    pub channels: u16,
    /// 原始采样率（解码前，用于前端显示）
    pub original_sample_rate: u32,
    /// 位深（bits per sample）
    pub bits_per_sample: u32,
    /// 比特率（bps）
    pub bit_rate: i64,
    /// 编码格式名称（如 "flac", "mp3", "aac"）
    pub codec: String,
    /// 内嵌歌词
    pub embedded_lyric: Option<String>,
    /// 同目录所有歌词文件
    pub external_lyrics: Vec<ExternalLyric>,
    /// 封面缩略图缓存路径（用于前端日常显示）
    pub cover: Option<String>,
    /// 原始封面数据（load 时一次性提取，供 SMTC 等使用，避免重复打开文件）
    pub cover_raw: Option<Vec<u8>>,
}

/// 音频流基本参数（scanner 和 decoder 共用）
pub struct StreamInfo {
    pub bit_rate: i64,
    pub sample_rate: u32,
    pub bits_per_sample: u32,
    pub channels: u32,
}

/// 容器级别的 tag 信息
pub struct Tags {
    pub year: Option<u32>,
    pub explicit: bool,
    pub title: Option<String>,
    pub artist: Option<String>,
    pub album: Option<String>,
    pub track: Option<u16>,
    /// One-based disc number and optional disc subtitle.
    pub disc: Option<u16>,
    pub disc_title: Option<String>,
    pub comment: Option<String>,
    /// 流派原始标签文本
    pub genre: Option<String>,
}

/// 把 ffmpeg_audio 的 SourceAudioInfo 转成内部 StreamInfo
pub fn extract_stream_info(info: &SourceAudioInfo) -> StreamInfo {
    StreamInfo {
        bit_rate: info.bit_rate,
        sample_rate: info.sample_rate.max(0) as u32,
        bits_per_sample: info.bits_per_sample.max(0) as u32,
        channels: info.channels.max(0) as u32,
    }
}

/// Extract common tags and calendar years from FFmpeg-normalized container metadata.
/// @param dict - Combined container and audio stream metadata.
/// @returns Tags shared by library indexing and playback.
pub fn extract_tags(dict: &HashMap<String, String>) -> Tags {
    let explicit = dict.iter().any(|(key, value)| {
        let value = value.trim();
        match tag_fields::normalize_tag_key(key).as_str() {
            "itunesadvisory" | "txxxitunesadvisory" | "comappleitunesitunesadvisory" | "rtng" => {
                matches!(value, "1" | "4")
            }
            // FFmpeg exposes the Apple rtng atom as rating. Other formats use it for stars.
            "rating" => matches!(value, "1" | "4") && dict.contains_key("major_brand"),
            "contentrating" | "txxxcontentrating" => value.eq_ignore_ascii_case("explicit"),
            "explicit" => {
                value == "1"
                    || value.eq_ignore_ascii_case("yes")
                    || value.eq_ignore_ascii_case("true")
            }
            _ => false,
        }
    });
    let title = dict_get(dict, "title").map(ToString::to_string);
    let artist = dict_get(dict, "artist")
        .or_else(|| dict_get(dict, "album_artist"))
        .map(ToString::to_string);
    let album = dict_get(dict, "album").map(ToString::to_string);
    let track = dict_get(dict, "track").and_then(parse_number);
    let disc = ["disc", "discnumber", "disk", "TPOS", "WM/PartOfSet"]
        .iter()
        .find_map(|key| dict_get(dict, key).and_then(parse_number));
    let disc_title = ["discsubtitle", "disc_subtitle", "TSST"]
        .iter()
        .find_map(|key| {
            dict_get(dict, key)
                .map(str::trim)
                .filter(|value| !value.is_empty())
        })
        .map(ToString::to_string);
    let comment = dict_get(dict, "comment").map(ToString::to_string);
    // 不同容器的流派键名不一致：ID3 为 genre/TCON，Vorbis 为 GENRE，部分工具写 style
    let genre = dict_get(dict, "genre")
        .or_else(|| dict_get(dict, "TCON"))
        .or_else(|| dict_get(dict, "style"))
        .map(ToString::to_string);
    let year = [
        "date",
        "year",
        "TDRL",
        "TDRC",
        "TYER",
        "WM/Year",
        "ICRD",
        "©day",
        "release_date",
        "recording_date",
    ]
    .iter()
    .find_map(|key| dict_get(dict, key).and_then(parse_year));
    Tags {
        year,
        explicit,
        title,
        artist,
        album,
        track,
        disc,
        disc_title,
        comment,
        genre,
    }
}

/// Parse a positive track/disc number, optionally followed by a total.
/// @param value - Container metadata such as `2/3`.
fn parse_number(value: &str) -> Option<u16> {
    value
        .split('/')
        .next()?
        .trim()
        .parse::<u16>()
        .ok()
        .filter(|number| *number > 0)
}

/// 大小写不敏感查找：原 ffmpeg-next 的 Dictionary::get 默认 case-insensitive，
/// 而 ffmpeg_audio 把 dict 转成普通 HashMap 后丢了这个语义，这里补回来
fn dict_get<'a>(dict: &'a HashMap<String, String>, key: &str) -> Option<&'a str> {
    let target = tag_fields::normalize_tag_key(key);
    dict.iter()
        .find(|(k, _)| tag_fields::normalize_tag_key(k) == target)
        .map(|(_, v)| v.as_str())
}

/// 从容器 metadata 提取 ReplayGain / R128 增益值（dB）
///
/// 按优先级尝试：R128_TRACK_GAIN → replaygain_track_gain → album 版本
pub fn extract_replay_gain(dict: &HashMap<String, String>) -> Option<f32> {
    // EBU R128：值为 1/256 dB 单位的整数
    if let Some(val) =
        dict_get(dict, "R128_TRACK_GAIN").or_else(|| dict_get(dict, "R128_ALBUM_GAIN"))
    {
        if let Ok(raw) = val.trim().parse::<f32>() {
            return Some(raw / 256.0);
        }
    }

    // ReplayGain：格式如 "-6.50 dB"
    if let Some(val) =
        dict_get(dict, "replaygain_track_gain").or_else(|| dict_get(dict, "replaygain_album_gain"))
    {
        let cleaned = val.trim().trim_end_matches(" dB").trim_end_matches("dB");
        if let Ok(db) = cleaned.parse::<f32>() {
            return Some(db);
        }
    }

    None
}

/// 将 dB 增益转换为线性增益因子
pub fn db_to_linear(db: f32) -> f32 {
    10.0_f32.powf(db / 20.0)
}

#[cfg(test)]
#[path = "tests/mod.rs"]
mod tests;
