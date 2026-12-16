import type { Track } from "@shared/types/player";
import { analysisKey } from "@shared/types/analysis";

export const verdicts = shallowReactive(new Map<string, string>());
export const analysisFailures = shallowReactive(new Set<string>());
export const analysisProgress = ref<{ completed: number; total: number } | null>(null);

export function rememberVerdict(track: Track, verdict: string) {
  const key = analysisKey(track);
  analysisFailures.delete(key);
  verdicts.set(key, verdict);
}

/**
 * Analyze tracks without a verdict and report progress across the library snapshot.
 * @param tracks - Library tracks to process in this run.
 */
export async function analyzeLibrary(tracks: Track[]) {
  if (analysisProgress.value || !tracks.length) return;
  const snapshot = [...tracks];
  analysisProgress.value = { completed: 0, total: snapshot.length };
  try {
    for (const track of snapshot) {
      const key = analysisKey(track);
      try {
        if (!verdicts.has(key)) {
          rememberVerdict(track, await window.api.analysis.verdict(toRaw(track)));
        }
      } catch {
        analysisFailures.add(key);
      }
      analysisProgress.value.completed += 1;
    }
  } finally {
    analysisProgress.value = null;
  }
}
