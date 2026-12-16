// @vitest-environment node
import { tmpdir } from "node:os";
import { expect, it, vi } from "vitest";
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
