import { expect, it, vi } from "vitest";
import { ANALYSIS_WORKERS } from "@shared/types/analysis";
import type { Track } from "@shared/types/player";
import { analysisProgress, toggleLibraryAnalysis } from "./libraryAnalysis";

it("lets active tracks finish before pausing and resumes the original snapshot", async () => {
  const tracks = Array.from(
    { length: ANALYSIS_WORKERS + 1 },
    (_, index) => ({ source: "local", path: `${index}.flac` }) as Track,
  );
  const pending = Promise.withResolvers<string>();
  const verdict = vi.fn(() => pending.promise);
  vi.stubGlobal("api", { analysis: { verdict } });
  try {
    const scan = toggleLibraryAnalysis(tracks);
    expect(verdict).toHaveBeenCalledTimes(ANALYSIS_WORKERS);
    await toggleLibraryAnalysis(tracks);
    expect(analysisProgress.value?.state).toBe("pausing");

    pending.resolve("genuine");
    await scan;
    expect(verdict).toHaveBeenCalledTimes(ANALYSIS_WORKERS);
    expect(analysisProgress.value).toEqual({
      state: "paused",
      completed: ANALYSIS_WORKERS,
      total: tracks.length,
    });

    await toggleLibraryAnalysis([]);
    expect(verdict).toHaveBeenCalledTimes(tracks.length);
    expect(verdict).toHaveBeenLastCalledWith(tracks.at(-1));
    expect(analysisProgress.value).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});
