import type { AudioQuality } from "@shared/types/player";

/** 音质等级 */
export type QualityLevel = "hi-res" | "lossless" | "hq" | "sq" | "lq";

/** Codec names from FFmpeg and media-server metadata. */
const DOLBY_FORMATS = new Map([
  ["ac3", "quality.dolbyDigital"],
  ["ac-3", "quality.dolbyDigital"],
  ["eac3", "quality.dolbyDigitalPlus"],
  ["e-ac3", "quality.dolbyDigitalPlus"],
  ["e-ac-3", "quality.dolbyDigitalPlus"],
  ["ec3", "quality.dolbyDigitalPlus"],
  ["ec-3", "quality.dolbyDigitalPlus"],
  ["truehd", "quality.dolbyTrueHd"],
  ["thd", "quality.dolbyTrueHd"],
  ["ac4", "quality.dolbyAc4"],
  ["ac-4", "quality.dolbyAc4"],
]);

/**
 * Identify the Dolby format independently of the stream's Atmos profile.
 * @param codec - Reported audio codec or server format identifier.
 * @returns The localized name's key for a recognized Dolby format.
 */
export const getDolbyFormatKey = (codec: string | undefined): string | undefined =>
  codec ? DOLBY_FORMATS.get(codec.toLowerCase()) : undefined;

/** 无损编解码器 */
const LOSSLESS_CODECS = new Set([
  "flac",
  "alac",
  "ape",
  "wav",
  "aiff",
  "wavpack",
  "tta",
  "truehd",
  "thd",
]);

/**
 * 判断编解码器是否为无损格式
 * @param codec - 编解码器名称
 * @returns 是否为无损格式
 */
export const isLosslessCodec = (codec: string): boolean => LOSSLESS_CODECS.has(codec.toLowerCase());

/** 等级短码文案 */
export const QUALITY_LABELS: Record<QualityLevel, string> = {
  "hi-res": "Hi-Res",
  lossless: "Lossless",
  hq: "HQ",
  sq: "SQ",
  lq: "LQ",
};

/** 等级完整文案 */
const QUALITY_FULL_LABELS: Record<QualityLevel, string> = {
  "hi-res": "Hi-Res",
  lossless: "Lossless",
  hq: "High Quality",
  sq: "Standard Quality",
  lq: "Low Quality",
};

/**
 * 判断音质等级；信息不全时回落到 LQ
 * @param quality - AudioQuality；undefined / 无 codec 时按最低档处理
 * @returns 音质等级
 */
export const getQualityLevel = (quality: AudioQuality | undefined): QualityLevel => {
  if (!quality || !quality.codec || quality.codec === "unknown") return "lq";
  const isLossless = isLosslessCodec(quality.codec);
  if (isLossless) {
    if (quality.sampleRate >= 96000 && quality.bitsPerSample >= 24) return "hi-res";
    return "lossless";
  }
  const kbps = quality.bitRate / 1000;
  if (kbps >= 320) return "hq";
  if (kbps >= 192) return "sq";
  return "lq";
};

/**
 * Use the Dolby badge in place of a bitrate grade while retaining lossless labels.
 * @param quality - Audio metadata for the displayed track.
 * @returns The short label, or an empty string when the Dolby mark stands alone.
 */
export const getQualityLabel = (quality: AudioQuality | undefined): string => {
  if (quality && getDolbyFormatKey(quality.codec) && !isLosslessCodec(quality.codec)) return "";
  return QUALITY_LABELS[getQualityLevel(quality)];
};

/**
 * 取音质等级完整文案
 * @param quality - 音质信息；缺少信息时使用默认 Low Quality
 * @returns 完整文案（Low Quality / Standard Quality / High Quality / Lossless / Hi-Res）
 */
export const getQualityFullLabel = (quality: AudioQuality | undefined): string =>
  QUALITY_FULL_LABELS[getQualityLevel(quality)];

/** 是否为无损级别（hi-res 或 lossless） */
export const isLosslessQuality = (quality: AudioQuality | undefined): boolean => {
  const level = getQualityLevel(quality);
  return level === "hi-res" || level === "lossless";
};
