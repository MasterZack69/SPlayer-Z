import { expect, it, vi } from "vitest";
import { ANALYSIS_WORKERS, analysisKey } from "@shared/types/analysis";
import type { Track } from "@shared/types/player";
import {
  analysisProgress,
  clearAnalysisCache,
  requestAnalysis,
  syncAnalysisLibrary,
  toggleLibraryAnalysis,
  verdicts,
} from "./libraryAnalysis";

it("stops a cleared scan and isolates the next run from old workers", async () => {
  const tracks = Array.from(
    { length: ANALYSIS_WORKERS + 1 },
    (_, index) => ({ source: "local", path: `${index}.flac` }) as Track,
  );
  const old = Promise.withResolvers<string>();
  const fresh = Promise.withResolvers<string>();
  const verdict = vi.fn(() => old.promise);
  vi.stubGlobal("api", { analysis: { verdict } });
  try {
    const scan = toggleLibraryAnalysis(tracks);
    await clearAnalysisCache(async () => {});
    expect(analysisProgress.value).toBeNull();
    verdict.mockReturnValue(fresh.promise);
    const next = toggleLibraryAnalysis(tracks);
    old.resolve("damaged");
    await scan;
    expect(verdict).toHaveBeenCalledTimes(2 * ANALYSIS_WORKERS);
    expect(verdicts.size).toBe(0);
    expect(analysisProgress.value?.completed).toBe(0);
    fresh.resolve("genuine");
    await next;
    expect(verdicts.size).toBe(tracks.length);
    expect(analysisProgress.value).toBeNull();
  } finally {
    verdicts.clear();
    vi.unstubAllGlobals();
  }
});

it("isolates changed files and ignores a late failure from an older request", async () => {
  const track = { source: "local", path: "album.flac", mtime: 1, fileSize: 100 } as Track;
  const pending = Promise.withResolvers<string>();
  const first = requestAnalysis(track, () => pending.promise);
  await requestAnalysis(track, async () => "genuine");
  pending.reject(new Error("File changed"));
  await expect(first).rejects.toThrow("File changed");
  expect(verdicts.get(analysisKey(track))).toBe("genuine");
  expect(verdicts.has(analysisKey({ ...track, mtime: 2 }))).toBe(false);
  expect(verdicts.has(analysisKey({ ...track, fileSize: 200 }))).toBe(false);
});

it("drops obsolete results and ignores completions for removed files", async () => {
  const tracks = ["kept", "removed", "replaced", "pending"].map(
    (path) => ({ source: "local", path, mtime: 1 }) as Track,
  );
  await requestAnalysis(tracks[0], async () => "genuine");
  await requestAnalysis(tracks[1], async () => "failed");
  await requestAnalysis(tracks[2], async () => "lossySource");
  const pending = Promise.withResolvers<string>();
  const late = requestAnalysis(tracks[3], () => pending.promise);
  syncAnalysisLibrary([{ ...tracks[0] }, { ...tracks[2], mtime: 2 }]);
  pending.resolve("genuine");
  await late;
  expect([...verdicts]).toEqual([[analysisKey(tracks[0]), "genuine"]]);
});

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
