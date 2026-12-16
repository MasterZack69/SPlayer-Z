import type { Track } from "@shared/types/player";
import { analysisKey } from "@shared/types/analysis";

export const verdicts = shallowReactive(new Map<string, string>());
export const analysisFailures = shallowReactive(new Set<string>());
export const processing = ref(false);

export function rememberVerdict(track: Track, verdict: string) {
  const key = analysisKey(track);
  analysisFailures.delete(key);
  verdicts.set(key, verdict);
}

export async function analyzeLibrary(tracks: Track[]) {
  if (processing.value) return;
  processing.value = true;
  try {
    for (const track of [...tracks]) {
      const key = analysisKey(track);
      if (verdicts.has(key)) continue;
      try {
        rememberVerdict(track, await window.api.analysis.verdict(toRaw(track)));
      } catch {
        analysisFailures.add(key);
      }
    }
  } finally {
    processing.value = false;
  }
}
