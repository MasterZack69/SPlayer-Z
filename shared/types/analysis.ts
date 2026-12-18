import type { Track } from "./player";

export const ANALYSIS_WORKERS = 3;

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
