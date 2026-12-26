import type { Track } from "./player";

export const ANALYSIS_WORKERS = 3;

/** How the decoder established effective bit depth from floating-point PCM samples. */
export type BitDepthBasis = "unknown" | "allBits" | "zeroPadded" | "levelGrid";

/** Peak and RMS measurements for one decoded audio channel. */
export interface ChannelLevel {
  peakDb: number;
  rmsDb: number;
}

/** Coarse equal-slice time series for the loudness-over-time graph. */
export interface AnalysisTimeline {
  loudness: number[];
  peakDb: number[];
  clips: number[];
}

/** Bounded, measured audio data returned from the native analyzer. */
export interface AudioAnalysis {
  sampleRate: number;
  channels: number;
  bitDepth: number;
  bitRate: number;
  codec: string;
  durationMs: number;
  peakDb: number;
  rmsDb: number;
  crestDb: number;
  clippedSamples: number;
  lufs?: number;
  truePeakDbtp: number;
  drTt?: number;
  effectiveBitDepth?: number;
  bitDepthBasis: BitDepthBasis;
  channelStats: ChannelLevel[];
  dcOffsets: number[];
  correlation?: number;
  balanceDb?: number;
  timeline?: AnalysisTimeline;
  upperBandHz?: number;
  verdict: string;
  checksumVerified?: boolean;
  wrongExtension?: string;
  cutoffHz?: number;
  verdictConfidence: number;
  sectionsJudged: number;
  sectionsAgreeing: number;
  columns: number;
  bins: number;
  spectrogram: Uint8Array;
}

export type AnalysisSource = Pick<
  Track,
  | "source"
  | "id"
  | "path"
  | "cueAudioPath"
  | "cueStartMs"
  | "cueEndMs"
  | "mtime"
  | "fileSize"
  | "serverId"
  | "serverRevision"
  | "originalId"
>;

/**
 * Identify a track range and its file version across library refreshes.
 * @param track - Local file, CUE range, or server track being analyzed.
 * @param fileVersion - Live filesystem identity when available in the main process.
 * @returns Key for results associated with this library entry.
 */
export function analysisKey(track: AnalysisSource, fileVersion?: string): string {
  return JSON.stringify([
    track.source,
    track.serverId,
    track.serverRevision,
    track.cueAudioPath ?? track.path ?? track.originalId ?? track.id,
    track.cueStartMs,
    track.cueEndMs,
    track.source === "local" ? (fileVersion ?? [track.mtime, track.fileSize]) : undefined,
  ]);
}

/** Renderer access to independent track analysis. */
export interface AnalysisApi {
  restore: (trackIds: string[]) => Promise<[string, string][]>;
  analyze: (track: Track) => Promise<AudioAnalysis>;
  verdict: (track: Track) => Promise<string>;
}
