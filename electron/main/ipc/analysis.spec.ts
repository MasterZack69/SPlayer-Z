// @vitest-environment node
import { tmpdir } from "node:os";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ANALYSIS_WORKERS } from "@shared/types/analysis";
import type { Track } from "@shared/types/player";
const mocks = vi.hoisted(() => ({ handle: vi.fn(), once: vi.fn(), measure: vi.fn() }));
vi.mock("electron", () => ({
  ipcMain: { handle: mocks.handle },
  app: { getPath: () => directory, once: mocks.once },
}));
vi.mock("@main/services/engine", () => ({ getEngine: () => ({ analyzeAudio: mocks.measure }) }));
vi.mock("@main/services/streaming/mediaSource", () => ({ resolveStreamingMediaSource: vi.fn() }));
vi.mock("@main/utils/logger", () => ({ streamingLog: { warn: vi.fn() } }));
import { registerAnalysisIpc } from "./analysis";

let directory: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "analysis-test-"));
  registerAnalysisIpc();
});
afterEach(() => {
  mocks.once.mock.calls[0][1]();
  rmSync(directory, { recursive: true, force: true });
});

it("shares one native measurement between bulk processing and concurrent or subsequent detail views", async () => {
  const handlers = new Map(mocks.handle.mock.calls.map(([key, fn]) => [key, fn]));
  const path = join(directory, "song.flac");
  writeFileSync(path, "original");
  const track = { source: "local", path } as Track;
  mocks.measure.mockResolvedValue({
    codec: "flac",
    verdict: "genuine",
    spectrogram: new Uint8Array([12, 34]),
  });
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
});

it("refreshes cached reports when the backing audio changes before a rescan", async () => {
  const handlers = new Map(mocks.handle.mock.calls.map(([key, fn]) => [key, fn]));
  const path = join(directory, "album.flac");
  const track = { source: "local", cueAudioPath: path, cueStartMs: 1000, cueEndMs: 2000 };
  const report = { codec: "flac", verdict: "genuine", spectrogram: new Uint8Array() };
  mocks.measure
    .mockResolvedValueOnce(report)
    .mockResolvedValueOnce({ ...report, verdict: "damaged" });
  writeFileSync(path, "original");
  expect(await handlers.get("analysis:verdict")(null, track)).toBe("genuine");
  writeFileSync(path, "replacement");
  expect(await handlers.get("analysis:analyze")(null, track)).toMatchObject({ verdict: "damaged" });
  expect(await handlers.get("analysis:verdict")(null, track)).toBe("damaged");
  expect(mocks.measure).toHaveBeenCalledTimes(2);
});

it("limits native analysis concurrency and releases a worker after failure", async () => {
  const verdict = new Map(mocks.handle.mock.calls.map(([key, fn]) => [key, fn])).get(
    "analysis:verdict",
  );
  const result = { codec: "flac", verdict: "genuine", spectrogram: new Uint8Array() };
  const measurements = Array.from({ length: ANALYSIS_WORKERS + 1 }, () =>
    Promise.withResolvers<typeof result>(),
  );
  let started = 0;
  mocks.measure.mockImplementation(() => measurements[started++].promise);
  const outcomes = Promise.allSettled(
    measurements.map((_, index) => {
      const path = join(directory, String(index));
      writeFileSync(path, "audio");
      return verdict(null, { source: "local", path });
    }),
  );
  try {
    await vi.waitFor(() => expect(mocks.measure).toHaveBeenCalledTimes(ANALYSIS_WORKERS));
    measurements[0].reject(new Error("Decode failed"));
    await vi.waitFor(() => expect(mocks.measure).toHaveBeenCalledTimes(measurements.length));
  } finally {
    for (const measurement of measurements) measurement.resolve(result);
    await outcomes;
  }
  expect((await outcomes).map(({ status }) => status).sort()).toEqual([
    ...Array<string>(ANALYSIS_WORKERS).fill("fulfilled"),
    "rejected",
  ]);
});

it("evicts old reports while retaining recent details and lightweight verdicts", async () => {
  const handlers = new Map(mocks.handle.mock.calls.map(([key, fn]) => [key, fn]));
  const path = join(directory, "album.flac");
  writeFileSync(path, "audio");
  const tracks = Array.from({ length: 257 }, (_, index) => ({
    source: "local",
    cueAudioPath: path,
    cueStartMs: index * 1000,
    cueEndMs: (index + 1) * 1000,
  }));
  mocks.measure.mockResolvedValue({
    codec: "flac",
    verdict: "genuine",
    spectrogram: new Uint8Array([12]),
  });
  const analyze = handlers.get("analysis:analyze");
  const verdict = handlers.get("analysis:verdict");
  for (const track of tracks.slice(0, 256)) await verdict(null, track);
  await analyze(null, tracks[0]);
  await verdict(null, tracks[256]);
  const cache = readdirSync(directory).find((name) => name.startsWith("splayer-analysis-"))!;
  expect(readdirSync(join(directory, cache))).toHaveLength(256);
  expect(await verdict(null, tracks[1])).toBe("genuine");
  await analyze(null, tracks[0]);
  expect(mocks.measure).toHaveBeenCalledTimes(257);
  expect(await analyze(null, tracks[1])).toMatchObject({ verdict: "genuine" });
  expect(mocks.measure).toHaveBeenCalledTimes(258);
  expect(readdirSync(join(directory, cache))).toHaveLength(256);
});
