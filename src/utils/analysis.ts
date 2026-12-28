import type { AudioAnalysis } from "@shared/types/analysis";
import { isLosslessCodec } from "@/utils/quality";

const MINUS = "\u2212";
const SPECTROGRAM_FLOOR_DB = -110;
const SPECTROGRAM_SCALE = -SPECTROGRAM_FLOOR_DB / 255;
const EXTRA_LOSSLESS_CODECS = new Set(["mlp", "shorten", "wmalossless"]);
const CODEC_DISPLAY_NAMES: Record<string, string> = {
  alac: "ALAC",
  ac3: "Dolby Digital",
  eac3: "Dolby Digital Plus",
  ac4: "Dolby AC-4",
  truehd: "Dolby TrueHD",
  flac: "FLAC",
  mp3: "MP3",
  aac: "AAC",
  opus: "Opus",
  vorbis: "Vorbis",
};
const SPEAKER_CODES: Record<number, string[]> = {
  2: ["L", "R"],
  3: ["L", "R", "C"],
  4: ["FL", "FR", "BL", "BR"],
  5: ["L", "R", "C", "Ls", "Rs"],
  6: ["L", "R", "C", "LFE", "Ls", "Rs"],
  8: ["L", "R", "C", "LFE", "Lb", "Rb", "Ls", "Rs"],
};
const SPEAKER_NAME_KEYS: Record<string, string> = {
  L: "analysis.speakers.left",
  R: "analysis.speakers.right",
  FL: "analysis.speakers.frontLeft",
  FR: "analysis.speakers.frontRight",
  C: "analysis.speakers.center",
  LFE: "analysis.speakers.subwoofer",
  Ls: "analysis.speakers.surroundLeft",
  Rs: "analysis.speakers.surroundRight",
  BL: "analysis.speakers.rearLeft",
  BR: "analysis.speakers.rearRight",
  Lb: "analysis.speakers.rearLeft",
  Rb: "analysis.speakers.rearRight",
};

/** Computed mastering score breakdown out of 100. */
export interface MasteringScore {
  score: number;
  dynamics: number;
  headroom: number;
  clipping: number;
}

/** Average and peak spectra derived from the quantized mix spectrogram. */
export interface DerivedSpectrum {
  average: Float32Array;
  peak: Float32Array;
}

/** Energy share of each tonal band relative to total audible power, in dB. */
export interface TonalBalance {
  subDb: number;
  bassDb: number;
  midDb: number;
  trebleDb: number;
  airDb: number;
}

/**
 * Format a decibel reading with a typographic minus sign and silence indicator.
 * @param db - Level in decibels.
 * @param decimals - Decimal places to display.
 * @returns Formatted decibel text, or minus infinity below -150 dB.
 */
export function formatLevel(db: number, decimals = 1): string {
  if (db <= -150) return `${MINUS}\u221E`;
  return db.toFixed(decimals).replace("-", MINUS);
}

/**
 * Format a signed number using a typographic minus sign for negative values.
 * @param value - Value to format.
 * @param decimals - Decimal places to display.
 * @returns Signed formatted number.
 */
export function formatSigned(value: number, decimals: number): string {
  const fixed = Math.abs(value).toFixed(decimals);
  return value < 0 ? `${MINUS}${fixed}` : `+${fixed}`;
}

/**
 * Format a decibel offset with a leading plus only above 0.05 dB, matching Specty.
 * @param value - Value in decibels.
 * @returns Formatted signed decibel text.
 */
export function formatGainDb(value: number): string {
  return `${value > 0.05 ? "+" : ""}${formatLevel(value, 1)}`;
}

/**
 * Format a frequency for axis ticks, badges, and hover readouts.
 * @param hz - Frequency in hertz.
 * @returns Compact frequency string in Hz or kHz.
 */
export function formatFrequency(hz: number): string {
  return hz >= 1000 ? `${(hz / 1000).toFixed(hz >= 10000 ? 0 : 1)} kHz` : `${Math.round(hz)} Hz`;
}

/**
 * Format a duration in milliseconds as a clock string.
 * @param milliseconds - Elapsed or total duration in milliseconds.
 * @returns Clock label as `m:ss` or `h:mm:ss`.
 */
export function formatClock(milliseconds: number): string {
  const totalSeconds = Math.max(0, Math.floor(milliseconds / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}:${String(minutes).padStart(2, "0")}:${String(seconds).padStart(2, "0")}`;
  }
  return `${minutes}:${String(seconds).padStart(2, "0")}`;
}

/**
 * Format a large sample count compactly matching Specty's File card.
 * @param count - Sample count per channel.
 * @returns Compact count such as `5.9M`, `42.3K`, or exact integer below 1,000.
 */
export function formatSampleCount(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}K`;
  return Math.round(count).toString();
}

/**
 * Map a raw FFmpeg codec name to a readable display label.
 * @param codec - Codec name reported by the analyzer.
 * @returns Human-readable codec label.
 */
export function formatCodecName(codec: string): string {
  const normalized = codec.toLowerCase();
  if (normalized in CODEC_DISPLAY_NAMES) return CODEC_DISPLAY_NAMES[normalized];
  if (normalized.startsWith("pcm_")) return "PCM";
  return codec ? codec.toUpperCase() : "—";
}

/**
 * Determine whether an analyzed codec stores lossless PCM samples.
 * @param codec - Codec name reported by the analyzer.
 * @returns True for lossless codecs including raw PCM variants.
 */
export function isAnalysisLossless(codec: string): boolean {
  const normalized = codec.toLowerCase();
  return (
    isLosslessCodec(normalized) ||
    normalized.startsWith("pcm_") ||
    EXTRA_LOSSLESS_CODECS.has(normalized)
  );
}

/**
 * Format an audio bit rate in kb/s or Mbps.
 * @param bps - Bit rate in bits per second.
 * @returns Readable bit rate, or an em dash when unavailable.
 */
export function formatBitRate(bps: number): string {
  if (!bps || bps <= 0) return "—";
  if (bps >= 1_000_000) return `${(bps / 1_000_000).toFixed(2)} Mbps`;
  return `${Math.round(bps / 1000)} kb/s`;
}

/**
 * Return the short speaker label matching Specty's channel layouts.
 * @param channels - Total decoded channel count.
 * @param index - Zero-based channel index.
 * @returns Speaker abbreviation, or a 1-based channel number for uncommon layouts.
 */
export function channelSpeakerCode(channels: number, index: number): string {
  return SPEAKER_CODES[channels]?.[index] ?? String(index + 1);
}

/**
 * Return the localization key describing a channel's speaker position.
 * @param channels - Total decoded channel count.
 * @param index - Zero-based channel index.
 * @returns Translation key when a standard speaker name exists.
 */
export function channelSpeakerNameKey(channels: number, index: number): string | undefined {
  const code = SPEAKER_CODES[channels]?.[index];
  return code ? SPEAKER_NAME_KEYS[code] : undefined;
}

/**
 * Score mastering quality out of 100 from DR, true peak headroom, and clipping stretches.
 * @param analysis - Completed track analysis payload.
 * @returns Score breakdown, or null when DR is unavailable (for example, silence).
 */
export function computeMasteringScore(analysis: AudioAnalysis): MasteringScore | null {
  if (analysis.drTt === undefined) return null;
  const dynamics = Math.round(Math.max(0, Math.min(1, (Math.round(analysis.drTt) - 4) / 10)) * 50);
  const headroom = Math.round(Math.max(0, Math.min(1, (1.5 - analysis.truePeakDbtp) / 2.5)) * 25);
  const runs = analysis.channelStats.reduce((sum, channel) => sum + channel.clippedRuns, 0);
  const minutes = Math.max(analysis.durationMs / 60_000, 0.5);
  const clipping = Math.round(Math.max(0, Math.min(25, 25 - (runs / minutes) * 5)));
  return {
    score: dynamics + headroom + clipping,
    dynamics,
    headroom,
    clipping,
  };
}

/**
 * Derive average (audible columns only) and peak per-bin spectra from the quantized spectrogram.
 * @param analysis - Analysis payload holding the column-major spectrogram bytes.
 * @returns Average and peak curves in dB from -110 to 0.
 */
export function deriveSpectra(analysis: AudioAnalysis): DerivedSpectrum {
  const { columns, bins, spectrogram } = analysis;
  const average = new Float32Array(bins);
  const peak = new Float32Array(bins);
  if (columns <= 0 || bins <= 0 || spectrogram.length < columns * bins) {
    average.fill(SPECTROGRAM_FLOOR_DB);
    peak.fill(SPECTROGRAM_FLOOR_DB);
    return { average, peak };
  }
  const sum = new Float64Array(bins);
  let audibleColumns = 0;
  for (let col = 0; col < columns; col++) {
    const base = col * bins;
    let loud = false;
    for (let bin = 0; bin < bins; bin++) {
      const byte = spectrogram[base + bin];
      const db = SPECTROGRAM_FLOOR_DB + byte * SPECTROGRAM_SCALE;
      if (col === 0 || db > peak[bin]) peak[bin] = db;
      if (db > -60) loud = true;
    }
    if (!loud) continue;
    audibleColumns++;
    for (let bin = 0; bin < bins; bin++) {
      sum[bin] += SPECTROGRAM_FLOOR_DB + spectrogram[base + bin] * SPECTROGRAM_SCALE;
    }
  }
  if (audibleColumns === 0) {
    average.fill(SPECTROGRAM_FLOOR_DB);
  } else {
    for (let bin = 0; bin < bins; bin++) {
      average[bin] = sum[bin] / audibleColumns;
    }
  }
  return { average, peak };
}

/**
 * Sum per-bin spectral power into five tonal balance bands relative to total energy.
 * @param spectrumDb - Per-bin average spectrum in dB.
 * @param sampleRate - Audio sample rate in hertz.
 * @returns Band shares in dB below total power.
 */
export function computeTonalBalance(spectrumDb: Float32Array, sampleRate: number): TonalBalance {
  const binHz = sampleRate / 2 / Math.max(1, spectrumDb.length - 1);
  const bands = [0, 0, 0, 0, 0];
  // Bin 0 is DC offset rather than audible energy.
  for (let bin = 1; bin < spectrumDb.length; bin++) {
    const hz = bin * binHz;
    const index = hz < 20 ? 0 : hz < 250 ? 1 : hz < 4_000 ? 2 : hz < 12_000 ? 3 : 4;
    bands[index] += 10 ** (spectrumDb[bin] / 10);
  }
  const total = bands.reduce((acc, value) => acc + value, 0);
  const share = (index: number): number =>
    bands[index] <= 0 || total <= 0
      ? SPECTROGRAM_FLOOR_DB
      : Math.max(SPECTROGRAM_FLOOR_DB, 10 * Math.log10(bands[index] / total));
  return {
    subDb: share(0),
    bassDb: share(1),
    midDb: share(2),
    trebleDb: share(3),
    airDb: share(4),
  };
}
