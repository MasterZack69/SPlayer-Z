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

export function analysisKey(track: Track): string {
  return JSON.stringify([
    track.source,
    track.serverId,
    track.serverRevision,
    track.cueAudioPath ?? track.path ?? track.originalId ?? track.id,
    track.cueStartMs,
    track.cueEndMs,
  ]);
}

/** Renderer access to independent track analysis. */
export interface AnalysisApi {
  analyze: (track: Track) => Promise<AudioAnalysis>;
  verdict: (track: Track) => Promise<string>;
}
