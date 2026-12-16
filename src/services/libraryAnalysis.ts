import type { Track } from "@shared/types/player";
import { ANALYSIS_WORKERS, analysisKey } from "@shared/types/analysis";

export const verdicts = shallowReactive(new Map<string, string>());
export const analysisFailures = shallowReactive(new Set<string>());
export const analysisProgress = ref<{
  completed: number;
  total: number;
  state: "running" | "pausing" | "paused";
} | null>(null);
let remainingTracks: Iterator<Track> | undefined;

export function rememberVerdict(track: Track, verdict: string) {
  const key = analysisKey(track);
  analysisFailures.delete(key);
  verdicts.set(key, verdict);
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

  const pending = (remainingTracks ??= [...tracks].values());
  analysisProgress.value ??= { completed: 0, total: tracks.length, state: "running" };
  const progress = analysisProgress.value;
  progress.state = "running";

  /** Take unclaimed tracks until the scan pauses or the snapshot is exhausted. */
  const processTracks = async () => {
    while (progress.state === "running") {
      const next = pending.next();
      if (next.done) return;
      const track = next.value;
      const key = analysisKey(track);
      try {
        if (!verdicts.has(key)) {
          rememberVerdict(track, await window.api.analysis.verdict(toRaw(track)));
        }
      } catch {
        analysisFailures.add(key);
      }
      progress.completed++;
    }
  };

  await Promise.all(Array.from({ length: ANALYSIS_WORKERS }, processTracks));
  if (progress.completed === progress.total) {
    remainingTracks = undefined;
    analysisProgress.value = null;
  } else {
    progress.state = "paused";
  }
}
