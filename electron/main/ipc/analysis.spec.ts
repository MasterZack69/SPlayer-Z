// @vitest-environment node
import { tmpdir } from "node:os";
import { expect, it, vi } from "vitest";
import { ANALYSIS_WORKERS } from "@shared/types/analysis";
import type { Track } from "@shared/types/player";
const mocks = vi.hoisted(() => ({ handle: vi.fn(), once: vi.fn(), measure: vi.fn() }));
vi.mock("electron", () => ({
  ipcMain: { handle: mocks.handle },
  app: { getPath: () => tmpdir(), once: mocks.once },
}));
vi.mock("@main/services/engine", () => ({ getEngine: () => ({ analyzeAudio: mocks.measure }) }));
vi.mock("@main/services/streaming/mediaSource", () => ({ resolveStreamingMediaSource: vi.fn() }));
vi.mock("@main/utils/logger", () => ({ streamingLog: { warn: vi.fn() } }));
import { registerAnalysisIpc } from "./analysis";
it("shares one native measurement between bulk processing and concurrent or subsequent detail views", async () => {
  registerAnalysisIpc();
  const handlers = new Map(mocks.handle.mock.calls.map(([key, fn]) => [key, fn]));
  const track = { source: "local", path: "song.flac" } as Track;
  mocks.measure.mockResolvedValue({
    codec: "flac",
    verdict: "genuine",
    spectrogram: new Uint8Array([12, 34]),
  });
  try {
    const [verdict, detail] = await Promise.all([
      handlers.get("analysis:verdict")(null, track),
      handlers.get("analysis:analyze")(null, track),
    ]);
    expect(verdict).toBe("genuine");
    expect(detail.spectrogram).toEqual(new Uint8Array([12, 34]));
    await handlers.get("analysis:analyze")(null, track);
    expect(mocks.measure).toHaveBeenCalledTimes(1);
    await handlers.get("analysis:verdict")(null, { ...track, cueStartMs: 1000 });
    expect(mocks.measure).toHaveBeenCalledTimes(2);
  } finally {
    mocks.once.mock.calls[0][1]();
  }
});

it("limits native analysis concurrency and releases a worker after failure", async () => {
  registerAnalysisIpc();
  const verdict = new Map(mocks.handle.mock.calls.map(([key, fn]) => [key, fn])).get(
    "analysis:verdict",
  );
  const result = { codec: "flac", verdict: "genuine", spectrogram: new Uint8Array() };
  const measurements = Array.from({ length: ANALYSIS_WORKERS + 1 }, () =>
    Promise.withResolvers<typeof result>(),
  );
  mocks.measure.mockImplementation((path: string) => measurements[Number(path)].promise);
  const outcomes = Promise.allSettled(
    measurements.map((_, index) => verdict(null, { source: "local", path: String(index) })),
  );
  try {
    expect(mocks.measure).toHaveBeenCalledTimes(ANALYSIS_WORKERS);
    measurements[0].reject(new Error("Decode failed"));
    await vi.waitFor(() => expect(mocks.measure).toHaveBeenCalledTimes(measurements.length));
  } finally {
    for (const measurement of measurements) measurement.resolve(result);
    await outcomes;
    mocks.once.mock.calls[0][1]();
  }
  expect((await outcomes).map(({ status }) => status)).toEqual([
    "rejected",
    ...Array<string>(ANALYSIS_WORKERS).fill("fulfilled"),
  ]);
});
