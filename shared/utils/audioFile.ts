/**
 * Distinguish filesystem paths from URL sources before native decoding.
 * @param source - Local path or source supplied by the renderer.
 * @returns Whether this is a nonempty path without a URL scheme.
 */
export const isLocalAudioPath = (source: string): boolean =>
  typeof source === "string" && source.trim().length > 0 && !/^\s*[a-z][a-z\d+.-]*:/i.test(source);

/** 本地播放支持的音频文件后缀（含点，小写） */
export const SUPPORTED_AUDIO_EXTENSIONS = new Set([
  ".mp3",
  ".flac",
  ".wav",
  ".ogg",
  ".oga",
  ".m4a",
  ".mka",
  ".eac3",
  ".ec3",
  ".truehd",
  ".thd",
  ".aac",
  ".opus",
  ".wma",
  ".ape",
  ".alac",
  ".dsf",
  ".dff",
  ".m4b",
]);

/**
 * 判断文件路径是否为支持的音频格式
 * @param filePath - 文件路径
 */
export const isAudioFile = (filePath: string): boolean => {
  const dotIndex = filePath.lastIndexOf(".");
  if (dotIndex === -1) return false;
  return SUPPORTED_AUDIO_EXTENSIONS.has(filePath.slice(dotIndex).toLowerCase());
};
