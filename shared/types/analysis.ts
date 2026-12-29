import type { Track } from "./player";

export const ANALYSIS_WORKERS = 3;

/** How the decoder established effective bit depth from floating-point PCM samples. */
export type BitDepthBasis = "unknown" | "allBits" | "zeroPadded" | "levelGrid";

/** Level, peak timing, clipping, and dynamic-range measurements for one channel. */
export interface ChannelLevel {
  peakDb: number;
  rmsDb: number;
  peakAtSec: number;
  truePeakDbtp: number;
  truePeakAtSec: number;
  overs: number;
  clippedRuns: number;
  dr?: number;
}

/** EBU loudness range and peak momentary/short-term moments. */
export interface LoudnessDetails {
  range?: number;
  maxMomentary: number;
  maxMomentaryAtSec: number;
  maxShortTerm?: number;
  maxShortTermAtSec: number;
}

/** Mid/side energy balance and phase-cancellation duration across L and R. */
export interface StereoDetail {
  sideToMidDb: number;
  outOfPhaseSeconds: number;
  highSideToMidDb?: number;
}

/** Leading, trailing, and interior silence gaps below -60 dBFS. */
export interface SilenceDetail {
  leadingSec: number;
  trailingSec: number;
  gaps: number;
  gapsSec: number;
}

/** Estimated tempo and musical key heard from the first ten minutes of audio. */
export interface MusicStats {
  bpm?: number;
  pitchClass?: number;
  minor: boolean;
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
  framesPerChannel: number;
  encoder?: string;
  peakDb: number;
  rmsDb: number;
  crestDb: number;
  clippedSamples: number;
  lufs?: number;
  loudnessDetails?: LoudnessDetails;
  truePeakDbtp: number;
  drTt?: number;
  effectiveBitDepth?: number;
  bitDepthBasis: BitDepthBasis;
  channelStats: ChannelLevel[];
  dcOffsets: number[];
  correlation?: number;
  balanceDb?: number;
  stereo?: StereoDetail;
  silence: SilenceDetail;
  music?: MusicStats;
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
  spectrumAvg: Float32Array;
  spectrumPeak: Float32Array;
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

/** Compact report fields available for analyzed tracks. */
export interface AnalysisMetrics {
  codec?: string;
  bitDepth?: number;
  sampleRate?: number;
  masteringScore?: number;
  drMeter?: number;
}

/** Saved verdicts can predate the availability of detailed measurements. */
export interface AnalysisSummary extends AnalysisMetrics {
  verdict: string;
}

/** Renderer access to independent track analysis. */
export interface AnalysisApi {
  restore: (trackIds: string[]) => Promise<[string, AnalysisSummary][]>;
  analyze: (track: Track) => Promise<AudioAnalysis>;
  verdict: (track: Track) => Promise<AnalysisSummary>;
}
