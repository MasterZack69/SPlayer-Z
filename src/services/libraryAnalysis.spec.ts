import { expect, it, vi } from "vitest";
import {
  ANALYSIS_WORKERS,
  analysisKey,
  type AnalysisSummary,
  type AudioAnalysis,
} from "@shared/types/analysis";
import type { Track } from "@shared/types/player";
import {
  analysisProgress,
  clearAnalysisCache,
  requestAnalysis,
  syncAnalysisLibrary,
  toggleLibraryAnalysis,
  analysisSummaries,
} from "./libraryAnalysis";

it("retains only compact list data after a full report and drops it on failure", async () => {
  const track = { source: "local", path: "measured.flac" } as Track;
  const report = {
    verdict: "hiRes",
    codec: "flac",
    bitDepth: 24,
    sampleRate: 96000,
    durationMs: 60000,
    drTt: 12,
    truePeakDbtp: -1,
    channelStats: [{ clippedRuns: 1 }],
    spectrogram: new Uint8Array(100),
  } as AudioAnalysis;
  expect(await requestAnalysis(track, async () => report)).toBe(report);
  expect(analysisSummaries.get(analysisKey(track))).toEqual({
    verdict: "genuine",
    codec: "flac",
    bitDepth: 24,
    sampleRate: 96000,
    masteringScore: 85,
    drMeter: 12,
  });
  const previous = analysisSummaries.get(analysisKey(track))!;
  await requestAnalysis(track, async () => ({ ...previous, verdict: "hiRes" }));
  expect(analysisSummaries.get(analysisKey(track))).toBe(previous);
  await requestAnalysis(track, async () => ({ ...previous, drMeter: 13 }));
  expect(analysisSummaries.get(analysisKey(track))?.drMeter).toBe(13);
  await expect(
    requestAnalysis(track, async () => {
      throw new Error("Failed");
    }),
  ).rejects.toThrow("Failed");
  expect(analysisSummaries.get(analysisKey(track))).toEqual({ verdict: "failed" });
  analysisSummaries.clear();
});

it("stops a cleared scan and isolates the next run from old workers", async () => {
  const tracks = Array.from(
    { length: ANALYSIS_WORKERS + 1 },
    (_, index) => ({ source: "local", path: `${index}.flac` }) as Track,
  );
  const old = Promise.withResolvers<AnalysisSummary>();
  const fresh = Promise.withResolvers<AnalysisSummary>();
  const verdict = vi.fn(() => old.promise);
  vi.stubGlobal("api", { analysis: { verdict } });
  try {
    const scan = toggleLibraryAnalysis(tracks);
    await clearAnalysisCache(async () => {});
    expect(analysisProgress.value).toBeNull();
    verdict.mockReturnValue(fresh.promise);
    const next = toggleLibraryAnalysis(tracks);
    old.resolve({ verdict: "damaged" });
    await scan;
    expect(verdict).toHaveBeenCalledTimes(2 * ANALYSIS_WORKERS);
    expect(analysisSummaries.size).toBe(0);
    expect(analysisProgress.value?.completed).toBe(0);
    fresh.resolve({ verdict: "genuine" });
    await next;
    expect(analysisSummaries.size).toBe(tracks.length);
    expect(analysisProgress.value).toBeNull();
  } finally {
    analysisSummaries.clear();
    vi.unstubAllGlobals();
  }
});

it("isolates changed files and ignores a late failure from an older request", async () => {
  const track = { source: "local", path: "album.flac", mtime: 1, fileSize: 100 } as Track;
  const pending = Promise.withResolvers<AnalysisSummary>();
  const first = requestAnalysis(track, () => pending.promise);
  await requestAnalysis(track, async () => ({ verdict: "genuine" }));
  pending.reject(new Error("File changed"));
  await expect(first).rejects.toThrow("File changed");
  expect(analysisSummaries.get(analysisKey(track))).toEqual({ verdict: "genuine" });
  expect(analysisSummaries.has(analysisKey({ ...track, mtime: 2 }))).toBe(false);
  expect(analysisSummaries.has(analysisKey({ ...track, fileSize: 200 }))).toBe(false);
});

it("drops obsolete results and ignores completions for removed files", async () => {
  const tracks = ["kept", "removed", "replaced", "pending"].map(
    (path) => ({ source: "local", path, mtime: 1 }) as Track,
  );
  await requestAnalysis(tracks[0], async () => ({ verdict: "genuine" }));
  await requestAnalysis(tracks[1], async () => ({ verdict: "failed" }));
  await requestAnalysis(tracks[2], async () => ({ verdict: "lossySource" }));
  const pending = Promise.withResolvers<AnalysisSummary>();
  const late = requestAnalysis(tracks[3], () => pending.promise);
  syncAnalysisLibrary([{ ...tracks[0] }, { ...tracks[2], mtime: 2 }]);
  pending.resolve({ verdict: "genuine" });
  await late;
  expect([...analysisSummaries]).toEqual([[analysisKey(tracks[0]), { verdict: "genuine" }]]);
});

it("lets active tracks finish before pausing and resumes the original snapshot", async () => {
  const tracks = Array.from(
    { length: ANALYSIS_WORKERS + 1 },
    (_, index) => ({ source: "local", path: `${index}.flac` }) as Track,
  );
  const pending = Promise.withResolvers<AnalysisSummary>();
  const verdict = vi.fn(() => pending.promise);
  vi.stubGlobal("api", { analysis: { verdict } });
  try {
    const scan = toggleLibraryAnalysis(tracks);
    expect(verdict).toHaveBeenCalledTimes(ANALYSIS_WORKERS);
    await toggleLibraryAnalysis(tracks);
    expect(analysisProgress.value?.state).toBe("pausing");

    pending.resolve({ verdict: "genuine" });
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
