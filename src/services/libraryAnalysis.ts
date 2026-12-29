import type { Track } from "@shared/types/player";
import {
  ANALYSIS_WORKERS,
  analysisKey,
  type AnalysisMetrics,
  type AnalysisSummary,
  type AudioAnalysis,
} from "@shared/types/analysis";
import { analysisMetrics } from "@shared/utils/analysis";
import { analysisTrack, selectedVerdicts } from "./analysisSelection";

export const analysisSummaries = shallowReactive(new Map<string, AnalysisSummary>());
export let analysisRevision = 0;
export const analysisProgress = ref<{
  completed: number;
  total: number;
  state: "running" | "pausing" | "paused";
} | null>(null);
let remainingTracks: Track[] = [];
const pendingRequests = new Map<string, symbol>();

/**
 * Stop dispatching work and forget displayed results once Settings clears the cache.
 * @param clear - Confirmed operation that deletes the reports and saved verdicts.
 */
export async function clearAnalysisCache(clear: () => Promise<void>): Promise<void> {
  analysisProgress.value = null;
  remainingTracks = [];
  await clear();
  analysisRevision++;
  pendingRequests.clear();
  analysisSummaries.clear();
  selectedVerdicts.clear();
  analysisTrack.value = null;
}

/**
 * Map the retired Hi-Res verdict in cached reports to the current lossless category.
 * @param verdict - Native verdict from a fresh or saved analysis.
 * @returns Category used by the library and report.
 */
export function verdictCategory(verdict: string): string {
  return verdict === "hiRes" ? "genuine" : verdict;
}

/**
 * Read the list measurements for the current revision of a track.
 * @param track - Library entry or CUE range.
 * @returns The saved summary when analysis has completed.
 */
export function getAnalysisSummary(track: Track): AnalysisSummary | undefined {
  return analysisSummaries.get(analysisKey(track));
}

/**
 * Discard results and queued work for removed or replaced library entries.
 * @param tracks - Current local library snapshot.
 */
export function syncAnalysisLibrary(tracks: Track[]): void {
  if (!analysisSummaries.size && !pendingRequests.size && !remainingTracks.length) return;
  const current = new Set(tracks.map((track) => analysisKey(track)));
  for (const key of analysisSummaries.keys()) {
    if (!current.has(key)) analysisSummaries.delete(key);
  }
  for (const key of pendingRequests.keys()) {
    if (!current.has(key)) pendingRequests.delete(key);
  }
  const progress = analysisProgress.value;
  if (progress && remainingTracks.length) {
    const previous = remainingTracks.length;
    remainingTracks = remainingTracks.filter((track) => current.has(analysisKey(track)));
    progress.total -= previous - remainingTracks.length;
    if (progress.state === "paused" && !remainingTracks.length) analysisProgress.value = null;
  }
}

/**
 * Record only the latest request for a track when bulk and detail analysis overlap.
 * @param track - Library entry being checked.
 * @param request - IPC method for a full report or a compact summary.
 * @returns The requested analysis result.
 */
export async function requestAnalysis<T extends AnalysisSummary | AudioAnalysis>(
  track: Track,
  request: (track: Track) => Promise<T>,
): Promise<T> {
  const key = analysisKey(track);
  const token = Symbol();
  pendingRequests.set(key, token);
  try {
    const result = await request(toRaw(track));
    if (pendingRequests.get(key) === token) {
      const metrics: AnalysisMetrics = "spectrogram" in result ? analysisMetrics(result) : result;
      const verdict = verdictCategory(result.verdict);
      const previous = analysisSummaries.get(key);
      // Rechecking unchanged files should not trigger a full library sort for each result.
      if (
        previous?.verdict !== verdict ||
        previous.masteringScore !== metrics.masteringScore ||
        previous.drMeter !== metrics.drMeter ||
        previous.codec !== metrics.codec ||
        previous.bitDepth !== metrics.bitDepth ||
        previous.sampleRate !== metrics.sampleRate
      ) {
        analysisSummaries.set(key, { ...metrics, verdict });
      }
    }
    return result;
  } catch (error) {
    if (pendingRequests.get(key) === token) analysisSummaries.set(key, { verdict: "failed" });
    throw error;
  } finally {
    if (pendingRequests.get(key) === token) pendingRequests.delete(key);
  }
}

/**
 * Start, pause, or resume bulk analysis. A pause lets dispatched requests finish.
 * @param tracks - Current library tracks to snapshot when starting a new run.
 */
export async function toggleLibraryAnalysis(tracks: Track[]) {
  if (analysisProgress.value?.state === "running") {
    analysisProgress.value.state = "pausing";
    return;
  }
  if (analysisProgress.value?.state === "pausing") return;
  if (!analysisProgress.value && !tracks.length) return;

  if (!analysisProgress.value) remainingTracks = [...tracks].reverse();
  analysisProgress.value ??= { completed: 0, total: tracks.length, state: "running" };
  const progress = analysisProgress.value;
  progress.state = "running";

  /** Take unclaimed tracks until the scan pauses or the snapshot is exhausted. */
  const processTracks = async () => {
    while (analysisProgress.value === progress && progress.state === "running") {
      const track = remainingTracks.pop();
      if (!track) return;
      // Let the main process revalidate cached files even before the next library scan.
      await requestAnalysis(track, window.api.analysis.verdict).catch(() => {});
      progress.completed++;
    }
  };

  await Promise.all(Array.from({ length: ANALYSIS_WORKERS }, processTracks));
  if (analysisProgress.value !== progress) return;
  if (progress.completed === progress.total) {
    analysisProgress.value = null;
  } else {
    progress.state = "paused";
  }
}
