import { defaultSystemConfig } from "../../../shared/defaults/settings";
import type { Artist, Album } from "@shared/types/player";

/** Names whose internal separators belong to one artist, not a collaboration. */
const ARTIST_NAME_EXCEPTIONS = [/Royal\s*&\s*the\s+Serpent/];

// Config saves replace the array reference, so caching only the latest rules is bounded.
let cachedArtistRules:
  { values: string[]; separator: RegExp | null; exceptionPattern: RegExp | null } | undefined;

/**
 * Compile and cache artist separator and exception regular expressions for a separator list.
 * @param separators - Configured separators, falling back to defaults when omitted.
 * @returns Compiled separator and exception matchers, or nulls when splitting is disabled.
 */
const getArtistRules = (
  separators?: string[],
): { separator: RegExp | null; exceptionPattern: RegExp | null } => {
  const values = Array.isArray(separators)
    ? separators
    : defaultSystemConfig.library.artistSeparators;
  if (cachedArtistRules?.values !== values) {
    const patterns = values
      .filter((value) => typeof value === "string" && value.trim())
      .sort((a, b) => b.length - a.length)
      .map((value) => {
        // Keep word-boundary, optional dot, and trailing-space rules for collaboration credits.
        if (/^(feat|ft)\.$/i.test(value)) return `\\s*\\b${value.slice(0, -1)}\\.?\\s+`;
        return `\\s*${value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*`;
      });
    if (!patterns.length) {
      cachedArtistRules = { values, separator: null, exceptionPattern: null };
    } else {
      const separatorSource = patterns.join("|");
      cachedArtistRules = {
        values,
        separator: new RegExp(separatorSource, "i"),
        exceptionPattern: new RegExp(
          `(^|${separatorSource})\\s*(${ARTIST_NAME_EXCEPTIONS.map((pattern) => pattern.source).join("|")})\\s*(?=$|${separatorSource})`,
          "gi",
        ),
      };
    }
  }
  return cachedArtistRules;
};

/**
 * Split artist credits using configured separators while preserving known exception names.
 * @param raw - Original artist tag, possibly containing multiple credited artists.
 * @param separators - Optional list of separators; an empty array disables splitting.
 * @returns Artist records retaining the tag's spelling and order.
 */
export const parseArtists = (raw: string, separators?: string[]): Artist[] => {
  if (!raw) return [];
  const { separator, exceptionPattern } = getArtistRules(separators);
  if (!separator || !exceptionPattern) {
    const trimmed = raw.trim();
    return trimmed ? [{ name: trimmed }] : [];
  }
  const names: string[] = [];
  let position = 0;
  for (const match of raw.matchAll(exceptionPattern)) {
    names.push(...raw.slice(position, match.index).split(separator), match[2]);
    position = match.index + match[0].length;
  }
  names.push(...raw.slice(position).split(separator));
  return names
    .map((name) => name.trim())
    .filter(Boolean)
    .map((name) => ({ name }));
};

/**
 * 将 Artist 数组格式化为字符串
 * @param artists - Artist 数组
 * @param separator - 分隔符，默认 " / "
 * @returns 拼接后的字符串，空数组返回空字符串
 */
export const formatArtists = (artists: Artist[], separator = " / "): string => {
  return artists.map((artist) => artist.name).join(separator);
};

/**
 * 提取歌手名称数组
 * @param artists - Artist 数组
 * @returns 名称数组，已去除空白与空项
 */
export const artistNames = (artists: Artist[]): string[] => {
  // Older library entries can contain unnamed artists.
  return artists.map((artist) => artist.name?.trim()).filter((name): name is string => !!name);
};

/**
 * 将专辑字符串转为 Album 对象
 * @param raw - 原始专辑名
 * @returns Album 对象，空字符串返回 undefined
 */
export const parseAlbum = (raw: string): Album | undefined => {
  const name = raw.trim();
  return name ? { name } : undefined;
};

/**
 * 已知包含分隔符字符的复合流派，拆分前先整体保护
 * 例如 R&B、Rock & Roll 中的 & 属于流派名称本身，不能当作分隔符
 */
const COMPOUND_GENRES = [
  "r&b",
  "r&b/soul",
  "rock & roll",
  "rock'n'roll",
  "rock n roll",
  "rhythm & blues",
  "drum & bass",
  "drum'n'bass",
  "singer/songwriter",
  "hip hop/rap",
  "hip-hop/rap",
  "stage & screen",
  "brass & military",
  "country & western",
  "funk / soul",
  "sound & effects",
];

/**
 * 复合流派匹配规则：分隔符两侧的空白可有可无
 * "R & B" 与 "R&B"、"Singer / Songwriter" 与 "Singer/Songwriter" 视为同一个流派
 */
const COMPOUND_PATTERNS = COMPOUND_GENRES.map((genre) => ({
  canonical: genre,
  pattern: new RegExp(
    genre
      .split(/\s*([&/'])\s*/)
      .map((part) =>
        /^[&/']$/.test(part) ? `\\s*\\${part}\\s*` : part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
      )
      .join(""),
    "gi",
  ),
}));

/**
 * 流派分隔符：
 * - 逗号、分号、中文顿号/逗号、竖线：始终视为分隔符
 * - 双斜杠 `//`：始终视为分隔符
 * - 单斜杠：仅在两侧有空白时才是分隔符（`Singer/Songwriter`、`R&B/Soul` 是同一个流派）
 * - `&`：仅在两侧有空白时才是分隔符（`R&B` 是同一个流派）
 */
const GENRE_SEPARATOR = /\s*[,;、，|]\s*|\s*\/{2,}\s*|\s+\/\s+|\s+&\s+|\0/;

/** 复合流派占位符使用私有区字符，避免与真实标签内容冲突 */
const PLACEHOLDER_MARK = "\uE000";

/** 占位符匹配规则 */
const PLACEHOLDER_PATTERN = new RegExp(`${PLACEHOLDER_MARK}(\\d+)${PLACEHOLDER_MARK}`, "g");

/** 去掉两端的引号、括号等包裹字符与多余空白 */
const cleanGenre = (value: string): string =>
  value
    .replace(/\s+/g, " ")
    .trim()
    // ID3v1 数字流派前缀，如 "(17)Rock"
    .replace(/^\((\d+)\)\s*/, "")
    .replace(/^["'“”「『([]+|["'“”」』)\]]+$/g, "")
    .trim();

/**
 * 解析流派标签字符串
 *
 * 流派标签写法混乱，这里遵循以下约定：
 * 1. `Singer/Songwriter`、`R&B/Soul`：无空格的斜杠属于名称本身，识别为单个流派
 * 2. `Pop Rock`：空格不是分隔符，识别为单个流派
 * 3. `R&B`：无空格的 `&` 属于名称本身，识别为单个流派
 * 4. `Pop, Rock`、`Pop; Rock`、`Pop // Rock`、`Pop & Rock`、`Pop / Rock`：识别为两个流派
 * 5. 已知复合流派（如 `Rock & Roll`）整体保护，不会被拆开
 *
 * @param raw - 原始流派标签文本
 * @returns 流派名称数组，已去重（忽略大小写）并保留首次出现的写法
 */
export const parseGenres = (raw?: string | null): string[] => {
  if (!raw) return [];
  // 复合流派先替换为占位符，避免被分隔符规则拆开
  const placeholders: string[] = [];
  let text = raw;
  for (const { pattern } of COMPOUND_PATTERNS) {
    text = text.replace(pattern, (matched) => {
      placeholders.push(matched);
      return `${PLACEHOLDER_MARK}${placeholders.length - 1}${PLACEHOLDER_MARK}`;
    });
  }

  const result: string[] = [];
  const seen = new Set<string>();
  for (const part of text.split(GENRE_SEPARATOR)) {
    // 还原占位符
    const restored = part.replace(PLACEHOLDER_PATTERN, (_match, index: string) =>
      cleanGenre(placeholders[Number(index)] ?? ""),
    );
    const name = cleanGenre(restored);
    // 过滤空值与 ID3v1 未知流派
    if (!name || /^\(?\d+\)?$/.test(name)) continue;
    if (/^(unknown|other|未知|其他)$/i.test(name)) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(name);
  }
  return result;
};

/**
 * 将流派数组格式化为展示字符串
 * @param genres - 流派数组
 * @param separator - 分隔符，默认 " / "
 * @returns 拼接后的字符串，空数组返回空字符串
 */
export const formatGenres = (genres?: string[], separator = " / "): string =>
  (genres ?? []).filter(Boolean).join(separator);
