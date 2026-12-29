import type { AnalysisMetrics, AudioAnalysis } from "../types/analysis";

/** Computed mastering score breakdown out of 100. */
export interface MasteringScore {
  score: number;
  dynamics: number;
  headroom: number;
  clipping: number;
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
 * Keep only the measured fields displayed in the Analysis song list.
 * @param report - Detailed result for a single track.
 * @returns Compact measurements without spectral or channel data.
 */
export function analysisMetrics(report: AudioAnalysis): AnalysisMetrics {
  return {
    codec: report.codec,
    bitDepth: report.bitDepth,
    sampleRate: report.sampleRate,
    masteringScore: computeMasteringScore(report)?.score,
    drMeter: report.drTt,
  };
}
