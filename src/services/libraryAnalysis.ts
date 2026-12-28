import type { Track } from "@shared/types/player";
import { ANALYSIS_WORKERS, analysisKey, type AudioAnalysis } from "@shared/types/analysis";
import { analysisTrack, selectedVerdicts } from "./analysisSelection";

export const verdicts = shallowReactive(new Map<string, string>());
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
  verdicts.clear();
  selectedVerdicts.clear();
  analysisTrack.value = null;
}

/**
 * Group verified high-resolution audio with other lossless results.
 * @param verdict - Native verdict from a fresh or saved analysis.
 * @returns Category used by the library and report heading.
 */
export function verdictCategory(verdict: string): string {
  return verdict === "hiRes" ? "genuine" : verdict;
}

/**
 * Discard results and queued work for removed or replaced library entries.
 * @param tracks - Current local library snapshot.
 */
export function syncAnalysisLibrary(tracks: Track[]): void {
  if (!verdicts.size && !pendingRequests.size && !remainingTracks.length) return;
  const current = new Set(tracks.map((track) => analysisKey(track)));
  for (const key of verdicts.keys()) {
    if (!current.has(key)) verdicts.delete(key);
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
 * @param request - IPC method for a full report or a verdict.
 * @returns The requested analysis result.
 */
export async function requestAnalysis<T extends string | AudioAnalysis>(
  track: Track,
  request: (track: Track) => Promise<T>,
): Promise<T> {
  const key = analysisKey(track);
  const token = Symbol();
  pendingRequests.set(key, token);
  try {
    const result = await request(toRaw(track));
    if (pendingRequests.get(key) === token) {
      verdicts.set(key, verdictCategory(typeof result === "string" ? result : result.verdict));
    }
    return result;
  } catch (error) {
    if (pendingRequests.get(key) === token) verdicts.set(key, "failed");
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
