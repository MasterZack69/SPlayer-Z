import { flushPromises } from "@vue/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { JsScanEvent } from "@splayer/audio-engine";

const mocks = vi.hoisted(() => ({
  scanCallback: null as ((event: JsScanEvent) => void) | null,
  upsertTracks: vi.fn(),
  deleteTracksByPaths: vi.fn(),
  getAllTracks: vi.fn(() => []),
  getPendingMetadataPaths: vi.fn(() => new Set<string>()),
  getCueTrackPathsByDirs: vi.fn(() => [] as string[]),
  getFileRecords: vi.fn(() => []),
  hasTracksMissingGenres: vi.fn(() => false),
  broadcast: vi.fn(),
}));

vi.mock("./engine", () => ({
  getEngine: () => ({
    scanDirs: vi.fn((_dirs, callback: (event: JsScanEvent) => void) => {
      mocks.scanCallback = callback;
    }),
    cancelScan: vi.fn(),
  }),
}));

vi.mock("@main/database", () => ({
  getAllTracks: mocks.getAllTracks,
  upsertTracks: mocks.upsertTracks,
  deleteTracksByPaths: mocks.deleteTracksByPaths,
  getFileRecords: mocks.getFileRecords,
  getPendingMetadataPaths: mocks.getPendingMetadataPaths,
  getCueTrackPathsByDirs: mocks.getCueTrackPathsByDirs,
  hasTracksMissingGenres: mocks.hasTracksMissingGenres,
}));

vi.mock("@main/utils/broadcast", () => ({ broadcast: mocks.broadcast }));
vi.mock("@main/utils/protocol", () => ({ toCacheUrl: (value?: string) => value }));
vi.mock("@main/utils/time", () => ({ toMs: (value: number) => value * 1000 }));
vi.mock("@main/utils/metadata", () => ({
  parseArtists: (name: string) => (name ? [{ name }] : []),
  parseAlbum: (name: string) => ({ name }),
  parseGenres: () => [],
}));
vi.mock("@main/utils/config", () => ({ getCoverCacheDir: () => "/tmp/covers" }));
vi.mock("@main/utils/logger", () => ({
  libraryLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));
vi.mock("./cue", () => ({
  getCueAudioPath: vi.fn(() => null),
  parseCueSheet: vi.fn(() => []),
  extractCuePath: vi.fn(() => null),
}));
vi.mock("@main/utils/encoding", () => ({ readFileAutoEncoding: vi.fn(async () => "") }));
vi.mock("@main/store", () => ({ store: { get: () => undefined } }));

import { startScan } from "./scanner";

describe("scanner change reporting", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.scanCallback = null;
  });

  it("skips full-library DB reads without cue sheets and reports hasChanges=false when nothing changed", async () => {
    startScan(["/music"], true);
    mocks.scanCallback!({ eventType: "done", total: 10, scanned: 10, cueFiles: [] });
    await flushPromises();

    expect(mocks.getAllTracks).not.toHaveBeenCalled();
    expect(mocks.getPendingMetadataPaths).not.toHaveBeenCalled();
    expect(mocks.broadcast).toHaveBeenCalledWith("library:scanProgress", {
      phase: "done",
      total: 10,
      scanned: 10,
      hasChanges: false,
    });
  });

  it("reports hasChanges=true when audio tracks or removed paths are processed", async () => {
    startScan(["/music"], true);
    mocks.scanCallback!({
      eventType: "progress",
      total: 2,
      scanned: 1,
      tracks: [
        {
          path: "/music/song.flac",
          title: "Song",
          artist: "Artist",
          album: "Album",
          explicit: true,
          duration: 120,
          codec: "flac",
          sampleRate: 44100,
          bitRate: 900000,
          channels: 2,
          bitsPerSample: 16,
          fileSize: 13500000,
          mtime: 100,
          ctime: 100,
        },
      ],
    });
    mocks.scanCallback!({ eventType: "done", total: 2, scanned: 2, cueFiles: [] });
    await flushPromises();

    expect(mocks.upsertTracks).toHaveBeenCalledOnce();
    expect(mocks.upsertTracks).toHaveBeenCalledWith([
      expect.objectContaining({ path: "/music/song.flac", explicit: true }),
    ]);
    expect(mocks.broadcast).toHaveBeenLastCalledWith("library:scanProgress", {
      phase: "done",
      total: 2,
      scanned: 2,
      hasChanges: true,
    });
  });
});
