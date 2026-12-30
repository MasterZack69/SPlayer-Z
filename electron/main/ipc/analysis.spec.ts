// @vitest-environment node
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { serialize } from "node:v8";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ANALYSIS_WORKERS, analysisKey } from "@shared/types/analysis";
import type { Track } from "@shared/types/player";
const mocks = vi.hoisted(() => ({
  handle: vi.fn(),
  once: vi.fn(),
  measure: vi.fn(),
  devices: vi.fn(),
}));
vi.mock("node:fs/promises", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:fs/promises")>()),
  readdir: mocks.devices,
}));
vi.mock("electron", () => ({
  ipcMain: { handle: mocks.handle },
  app: { getPath: () => directory, once: mocks.once },
}));
vi.mock("@main/services/engine", () => ({ getEngine: () => ({ analyzeAudio: mocks.measure }) }));
vi.mock("@main/services/streaming/mediaSource", () => ({ resolveStreamingMediaSource: vi.fn() }));
vi.mock("@main/utils/logger", () => ({ streamingLog: { warn: vi.fn() } }));
vi.mock("@main/utils/config", () => ({ getAnalysisCacheDir: () => join(directory, "analysis") }));
vi.mock("@main/database", () => ({ getDb: () => db }));
import { registerAnalysisIpc, type AnalysisCache } from "./analysis";

let directory: string;
let db: DatabaseSync;
let cache: AnalysisCache;

/**
 * Match the app's WAL mode and better-sqlite3's WAL synchronization default on every open.
 * @returns The file-backed test library.
 */
function openLibrary(): DatabaseSync {
  const library = new DatabaseSync(join(directory, "library.db"));
  library.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
  return library;
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "analysis-test-"));
  db = openLibrary();
  db.exec(`CREATE TABLE tracks (id TEXT PRIMARY KEY, path TEXT, codec TEXT, cue_audio_path TEXT,
    cue_start_ms INTEGER, cue_end_ms INTEGER, file_mtime INTEGER, file_size INTEGER);
    CREATE TABLE analysis_verdicts (track_id TEXT PRIMARY KEY, file_key TEXT, source_key TEXT, verdict TEXT, metrics TEXT);
    CREATE INDEX idx_analysis_verdicts_file_key ON analysis_verdicts(file_key);`);
  cache = registerAnalysisIpc();
});
afterEach(() => {
  mocks.once.mock.calls.at(-1)![1]();
  db.close();
  rmSync(directory, { recursive: true, force: true });
});

const baseMetrics = {
  framesPerChannel: 48_000,
  truePeakDbtp: -0.5,
  bitDepthBasis: "allBits",
  channelStats: [
    {
      peakDb: -1,
      rmsDb: -12,
      peakAtSec: 0.5,
      truePeakDbtp: -0.5,
      truePeakAtSec: 0.5,
      overs: 0,
      clippedRuns: 0,
      dr: 11,
    },
  ],
  dcOffsets: [0],
  silence: { leadingSec: 0, trailingSec: 0, gaps: 0, gapsSec: 0 },
  spectrumAvg: new Float32Array([-110, -20]),
  spectrumPeak: new Float32Array([-110, -10]),
};

it("shares one native measurement between bulk processing and concurrent or subsequent detail views", async () => {
  const handlers = new Map(mocks.handle.mock.calls.map(([key, fn]) => [key, fn]));
  const path = join(directory, "song.flac");
  writeFileSync(path, "original");
  const track = { source: "local", path } as Track;
  mocks.measure.mockResolvedValue({
    codec: "flac",
    verdict: "genuine",
    ...baseMetrics,
    spectrogram: new Uint8Array([12, 34]),
  });
  const [verdict, detail] = await Promise.all([
    handlers.get("analysis:verdict")(null, track),
    handlers.get("analysis:analyze")(null, track),
  ]);
  expect(verdict).toEqual({ verdict: "genuine", codec: "flac" });
  expect(detail.spectrogram).toEqual(new Uint8Array([12, 34]));
  await handlers.get("analysis:analyze")(null, track);
  expect(mocks.measure).toHaveBeenCalledTimes(1);
  await handlers.get("analysis:verdict")(null, { ...track, cueStartMs: 1000 });
  expect(mocks.measure).toHaveBeenCalledTimes(2);
});

it("persists compact list measurements and recovers older entries from a verified report once", async () => {
  const path = join(directory, "measured.flac");
  const track = { id: "measured", source: "local", path } as Track;
  writeFileSync(path, "audio");
  db.prepare("INSERT INTO tracks (id, path, codec) VALUES (?, ?, 'flac')").run(track.id, path);
  const report = {
    ...baseMetrics,
    codec: "flac",
    verdict: "hiRes",
    durationMs: 120000,
    sampleRate: 96000,
    bitDepth: 24,
    drTt: 11.7,
    spectrogram: new Uint8Array([1, 2, 3]),
  };
  const summary = {
    codec: "flac",
    verdict: "hiRes",
    bitDepth: 24,
    sampleRate: 96000,
    masteringScore: 85,
    drMeter: 11.7,
  };
  mocks.measure.mockResolvedValue(report);
  const handlers = new Map(mocks.handle.mock.calls.map(([key, fn]) => [key, fn]));
  expect(await handlers.get("analysis:verdict")(null, track)).toEqual(summary);
  const restore = handlers.get("analysis:restore");
  const expected = [[analysisKey(track), summary]];
  expect(await restore(null, [track.id])).toEqual(expected);
  db.exec("UPDATE analysis_verdicts SET metrics = NULL");
  expect(await restore(null, [track.id])).toEqual(expected);
  rmSync(join(directory, "analysis"), { recursive: true });
  registerAnalysisIpc();
  const restarted = new Map(mocks.handle.mock.calls.map(([key, fn]) => [key, fn]));
  expect(await restarted.get("analysis:restore")(null, [track.id])).toEqual(expected);
  expect(await restarted.get("analysis:verdict")(null, track)).toEqual(summary);
  expect(mocks.measure).toHaveBeenCalledTimes(1);
  writeFileSync(path, "new audio");
  expect(await restarted.get("analysis:restore")(null, [track.id])).toEqual([]);
});

it.each(["analysis:restore", "analysis:verdict", "analysis:analyze"])(
  "recovers a legacy report via %s after Linux renumbers a drive",
  async (firstRequest) => {
    const path = join(directory, "song.flac");
    const track = { id: "song", source: "local", path } as Track;
    writeFileSync(path, "original");
    const info = statSync(path, { bigint: true });
    const previousDevice = info.dev === 66304n ? 66305n : 66304n;
    mocks.devices.mockResolvedValue(["259:0", "259:1"]);
    const oldVersion = [previousDevice, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");
    const oldKey = createHash("sha256")
      .update("analysis-v1:")
      .update(analysisKey(track, oldVersion))
      .digest("base64url");
    const report = {
      codec: "flac",
      verdict: "genuine",
      ...baseMetrics,
      spectrogram: new Uint8Array([12, 34]),
    };
    mkdirSync(join(directory, "analysis"));
    writeFileSync(join(directory, "analysis", oldKey + ".bin"), serialize(report));
    db.prepare("INSERT INTO tracks (id, path, codec) VALUES (?, ?, 'flac')").run(track.id, path);
    db.prepare("INSERT INTO analysis_verdicts (track_id, file_key, verdict) VALUES (?, ?, ?)").run(
      track.id,
      oldKey,
      report.verdict,
    );

    const handlers = new Map(mocks.handle.mock.calls.map(([key, fn]) => [key, fn]));
    const expected = [[analysisKey(track), { verdict: report.verdict, codec: "flac" }]];
    if (firstRequest === "analysis:restore") {
      expect(await handlers.get(firstRequest)(null, [track.id])).toEqual(expected);
    } else {
      expect(await handlers.get(firstRequest)(null, track)).toEqual(
        firstRequest === "analysis:analyze" ? report : { verdict: report.verdict, codec: "flac" },
      );
    }
    expect(mocks.devices).toHaveBeenCalledWith("/sys/dev/block");
    const stableVersion = [info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");
    const stableKey = createHash("sha256")
      .update("analysis-v1:")
      .update(analysisKey(track, stableVersion))
      .digest("base64url");
    expect(db.prepare("SELECT file_key, source_key FROM analysis_verdicts").get()).toEqual({
      file_key: oldKey,
      source_key: stableKey,
    });
    mocks.once.mock.calls.at(-1)![1]();
    mocks.devices.mockResolvedValue([]);
    registerAnalysisIpc();
    const restarted = new Map(mocks.handle.mock.calls.map(([key, fn]) => [key, fn]));
    expect(await restarted.get("analysis:restore")(null, [track.id])).toEqual(expected);
    expect(await restarted.get("analysis:analyze")(null, track)).toEqual(report);
    expect(mocks.measure).not.toHaveBeenCalled();
    expect(mocks.devices).toHaveBeenCalledTimes(1);
    expect(readdirSync(join(directory, "analysis"))).toEqual([oldKey + ".bin"]);
    writeFileSync(path, "replacement");
    expect(await restarted.get("analysis:restore")(null, [track.id])).toEqual([]);
  },
);

it.each(["eac3", "truehd"])(
  "retires old %s reports while retaining unrelated results",
  async (codec) => {
    const dolby = { id: "dolby", source: "local", path: join(directory, "mix.mka") } as Track;
    const other = { id: "other", source: "local", path: join(directory, "other.flac") } as Track;
    const first = new Map(mocks.handle.mock.calls.map(([key, fn]) => [key, fn]));
    for (const track of [dolby, other]) {
      writeFileSync(track.path!, "audio");
      db.prepare("INSERT INTO tracks (id, path) VALUES (?, ?)").run(track.id, track.path!);
      mocks.measure.mockResolvedValueOnce({
        codec: track === dolby ? codec : "flac",
        verdict: track === dolby ? "lossyCodec" : "genuine",
        spectrogram: new Uint8Array([1]),
      });
      await first.get("analysis:analyze")(null, track);
    }
    // The legacy namespace predates the codec-specific analysis revision.
    db.prepare("UPDATE tracks SET codec = ? WHERE id = 'dolby'").run(codec);
    db.exec("UPDATE tracks SET codec = 'flac' WHERE id = 'other'");
    mocks.once.mock.calls.at(-1)![1]();
    registerAnalysisIpc();
    const current = new Map(mocks.handle.mock.calls.map(([key, fn]) => [key, fn]));
    const restore = current.get("analysis:restore");
    expect(await restore(null, ["dolby", "other"])).toEqual([
      [analysisKey(other), { verdict: "genuine", codec: "flac" }],
    ]);
    const report = {
      codec,
      verdict: "dolbyAtmos",
      ...baseMetrics,
      spectrogram: new Uint8Array([2]),
    };
    mocks.measure.mockResolvedValueOnce(report);
    expect(await current.get("analysis:verdict")(null, dolby)).toEqual({
      verdict: "dolbyAtmos",
      codec,
    });
    expect(await current.get("analysis:analyze")(null, dolby)).toEqual(report);
    expect(await restore(null, ["dolby"])).toEqual([
      [analysisKey(dolby), { verdict: "dolbyAtmos", codec }],
    ]);
    expect(mocks.measure).toHaveBeenCalledTimes(3);
    expect(readdirSync(join(directory, "analysis"))).toHaveLength(2);
  },
);

it("restores verified CUE results after restart and rejects changed or missing audio", async () => {
  const path = join(directory, "album.flac");
  writeFileSync(path, "original");
  const track = {
    id: "cue",
    source: "local",
    path: "album.cue#1",
    cueAudioPath: path,
    cueStartMs: 1000,
    cueEndMs: 2000,
  } as Track;
  db.prepare(
    "INSERT INTO tracks (id, path, cue_audio_path, cue_start_ms, cue_end_ms) VALUES (?, ?, ?, ?, ?)",
  ).run(track.id, track.path!, path, track.cueStartMs!, track.cueEndMs!);
  const report = {
    codec: "flac",
    verdict: "genuine",
    ...baseMetrics,
    spectrogram: new Uint8Array([1, 2]),
  };
  mocks.measure.mockResolvedValue(report);
  const first = new Map(mocks.handle.mock.calls.map(([key, fn]) => [key, fn]));
  expect(await first.get("analysis:verdict")(null, track)).toEqual({
    verdict: "genuine",
    codec: "flac",
  });
  mocks.once.mock.calls[0][1]();
  db.close();
  db = openLibrary();
  registerAnalysisIpc();
  const restarted = new Map(mocks.handle.mock.calls.map(([key, fn]) => [key, fn]));
  const restore = restarted.get("analysis:restore");
  expect(await restore(null, [track.id])).toEqual([
    [analysisKey(track), { verdict: "genuine", codec: "flac" }],
  ]);
  expect(await restarted.get("analysis:verdict")(null, track)).toEqual({
    verdict: "genuine",
    codec: "flac",
  });
  expect(await restarted.get("analysis:analyze")(null, track)).toEqual(report);
  expect(mocks.measure).toHaveBeenCalledTimes(1);
  db.exec("UPDATE tracks SET cue_end_ms = 3000");
  expect(await restore(null, [track.id])).toEqual([]);
  db.exec("UPDATE tracks SET cue_end_ms = 2000");
  writeFileSync(path, "replaced audio");
  expect(await restore(null, [track.id])).toEqual([]);
  mocks.measure.mockResolvedValue({ ...report, verdict: "damaged" });
  expect(await restarted.get("analysis:verdict")(null, track)).toEqual({
    verdict: "damaged",
    codec: "flac",
  });
  expect(await restore(null, [track.id])).toEqual([
    [analysisKey(track), { verdict: "damaged", codec: "flac" }],
  ]);
  expect(readdirSync(join(directory, "analysis"))).toHaveLength(1);
  rmSync(path);
  expect(await restore(null, [track.id])).toEqual([]);
});

it("keeps local verdicts when only the report directory goes missing", async () => {
  const path = join(directory, "song.flac");
  writeFileSync(path, "audio");
  const track = { id: "song", source: "local", path, mtime: 10, fileSize: 5 } as Track;
  db.prepare("INSERT INTO tracks (id, path, file_mtime, file_size) VALUES (?, ?, ?, ?)").run(
    track.id,
    path,
    10,
    5,
  );
  const report = {
    codec: "flac",
    verdict: "genuine",
    ...baseMetrics,
    spectrogram: new Uint8Array([5]),
  };
  mocks.measure.mockResolvedValue(report);
  const initial = new Map(mocks.handle.mock.calls.map(([key, fn]) => [key, fn]));
  await initial.get("analysis:analyze")(null, track);
  mocks.once.mock.calls[0][1]();
  rmSync(join(directory, "analysis"), { recursive: true });
  const cache = registerAnalysisIpc();
  expect(cache.hasResults()).toBe(true);
  const restarted = new Map(mocks.handle.mock.calls.map(([key, fn]) => [key, fn]));
  expect(await restarted.get("analysis:restore")(null, [track.id])).toEqual([
    [analysisKey(track), { verdict: report.verdict, codec: "flac" }],
  ]);
  expect(await restarted.get("analysis:verdict")(null, track)).toEqual({
    verdict: report.verdict,
    codec: "flac",
  });
  expect(mocks.measure).toHaveBeenCalledTimes(1);
  expect(await restarted.get("analysis:analyze")(null, track)).toEqual(report);
  expect(mocks.measure).toHaveBeenCalledTimes(2);
});

it("clears saved and in-memory verdicts without deleting tracks or restoring them on restart", async () => {
  const path = join(directory, "song.flac");
  writeFileSync(path, "audio");
  const track = { id: "song", source: "local", path } as Track;
  db.prepare("INSERT INTO tracks (id, path) VALUES (?, ?)").run(track.id, path);
  const handlers = new Map(mocks.handle.mock.calls.map(([key, fn]) => [key, fn]));
  const report = {
    ...baseMetrics,
    codec: "flac",
    verdict: "genuine",
    spectrogram: new Uint8Array([5]),
  };
  mocks.measure
    .mockResolvedValueOnce(report)
    .mockResolvedValueOnce({ ...report, verdict: "damaged" });
  expect(await handlers.get("analysis:verdict")(null, track)).toEqual({
    verdict: "genuine",
    codec: "flac",
  });
  expect(cache.hasResults()).toBe(true);
  await cache.clear();
  expect(cache.hasResults()).toBe(false);
  expect(existsSync(join(directory, "analysis"))).toBe(false);
  expect(db.prepare("SELECT id FROM tracks").all()).toEqual([{ id: track.id }]);
  expect(await handlers.get("analysis:restore")(null, [track.id])).toEqual([]);
  expect(await handlers.get("analysis:verdict")(null, track)).toEqual({
    verdict: "damaged",
    codec: "flac",
  });
  expect(mocks.measure).toHaveBeenCalledTimes(2);
  await cache.clear();
  mocks.once.mock.calls.at(-1)![1]();
  registerAnalysisIpc();
  const restarted = new Map(mocks.handle.mock.calls.map(([key, fn]) => [key, fn]));
  expect(await restarted.get("analysis:restore")(null, [track.id])).toEqual([]);
});

it("discards a late measurement without overwriting a fresh analysis of the same file", async () => {
  const path = join(directory, "song.flac");
  writeFileSync(path, "audio");
  const track = { id: "song", source: "local", path } as Track;
  db.prepare("INSERT INTO tracks (id, path) VALUES (?, ?)").run(track.id, path);
  const handlers = new Map(mocks.handle.mock.calls.map(([key, fn]) => [key, fn]));
  const report = {
    ...baseMetrics,
    codec: "flac",
    verdict: "genuine",
    spectrogram: new Uint8Array([5]),
  };
  const pending = Promise.withResolvers<typeof report>();
  mocks.measure.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(report);
  const old = handlers.get("analysis:verdict")(null, track);
  await vi.waitFor(() => expect(mocks.measure).toHaveBeenCalledTimes(1));
  await cache.clear();
  expect(await handlers.get("analysis:verdict")(null, track)).toEqual({
    verdict: "genuine",
    codec: "flac",
  });
  pending.resolve({ ...report, verdict: "damaged" });
  await expect(old).rejects.toThrow("Analysis cache cleared");
  expect(await handlers.get("analysis:restore")(null, [track.id])).toEqual([
    [analysisKey(track), { verdict: "genuine", codec: "flac" }],
  ]);
  expect(await handlers.get("analysis:analyze")(null, track)).toEqual(report);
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
  expect(await handlers.get("analysis:verdict")(null, track)).toEqual({
    verdict: "genuine",
    codec: "flac",
  });
  writeFileSync(path, "replacement");
  expect(await handlers.get("analysis:analyze")(null, track)).toMatchObject({ verdict: "damaged" });
  expect(await handlers.get("analysis:verdict")(null, track)).toEqual({
    verdict: "damaged",
    codec: "flac",
  });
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

it("keeps all indexed reports across restarts when the library exceeds 256 tracks", async () => {
  const path = join(directory, "album.flac");
  writeFileSync(path, "audio");
  const insert = db.prepare(
    "INSERT INTO tracks (id, path, cue_audio_path, cue_start_ms, cue_end_ms) VALUES (?, ?, ?, ?, ?)",
  );
  db.exec("BEGIN");
  const tracks = Array.from({ length: 257 }, (_, index) => {
    const id = String(index);
    const start = index * 1000;
    insert.run(id, "album.cue#" + id, path, start, start + 1000);
    return { id, source: "local", cueAudioPath: path, cueStartMs: start, cueEndMs: start + 1000 };
  });
  db.exec("COMMIT");
  const report = {
    codec: "flac",
    verdict: "genuine",
    ...baseMetrics,
    spectrogram: new Uint8Array([12, 34]),
  };
  mocks.measure.mockResolvedValue(report);
  const first = new Map(mocks.handle.mock.calls.map(([key, fn]) => [key, fn]));
  const verdict = first.get("analysis:verdict");
  for (let offset = 0; offset < tracks.length; offset += ANALYSIS_WORKERS) {
    const batch = tracks.slice(offset, offset + ANALYSIS_WORKERS);
    await Promise.all(batch.map((track) => verdict(null, track)));
  }
  expect(readdirSync(join(directory, "analysis"))).toHaveLength(tracks.length);

  mocks.once.mock.calls.at(-1)![1]();
  db.close();
  const orphan = "a".repeat(43) + ".bin";
  writeFileSync(join(directory, "analysis", orphan), "orphaned report");
  db = openLibrary();
  registerAnalysisIpc();
  const restarted = new Map(mocks.handle.mock.calls.map(([key, fn]) => [key, fn]));
  for (const track of tracks) {
    expect(await restarted.get("analysis:analyze")(null, track)).toEqual(report);
  }
  expect(mocks.measure).toHaveBeenCalledTimes(tracks.length);
  await vi.waitFor(() =>
    expect(readdirSync(join(directory, "analysis"))).toHaveLength(tracks.length),
  );
  expect(existsSync(join(directory, "analysis", orphan))).toBe(false);
});

it("bounds reports outside the library while retaining recent details and lightweight verdicts", async () => {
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
    ...baseMetrics,
    spectrogram: new Uint8Array([12]),
  });
  const analyze = handlers.get("analysis:analyze");
  const verdict = handlers.get("analysis:verdict");
  for (const track of tracks.slice(0, 256)) await verdict(null, track);
  await analyze(null, tracks[0]);
  await verdict(null, tracks[256]);
  const cache = "analysis";
  expect(readdirSync(join(directory, cache))).toHaveLength(256);
  expect(await verdict(null, tracks[1])).toEqual({ verdict: "genuine", codec: "flac" });
  await analyze(null, tracks[0]);
  expect(mocks.measure).toHaveBeenCalledTimes(257);
  expect(await analyze(null, tracks[1])).toMatchObject({ verdict: "genuine" });
  expect(mocks.measure).toHaveBeenCalledTimes(258);
  expect(readdirSync(join(directory, cache))).toHaveLength(256);
});

it("keeps saved verdicts while upgrading cached reports that lack level and channel metrics", async () => {
  const path = join(directory, "legacy.flac");
  const track = { id: "legacy", source: "local", path } as Track;
  writeFileSync(path, "audio");
  const info = statSync(path, { bigint: true });
  const version = [info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");
  const key = createHash("sha256")
    .update("analysis-v1:")
    .update(analysisKey(track, version))
    .digest("base64url");
  mkdirSync(join(directory, "analysis"));
  writeFileSync(
    join(directory, "analysis", key + ".bin"),
    serialize({
      codec: "flac",
      verdict: "genuine",
      truePeakDbtp: -0.5,
      bitDepthBasis: "allBits",
      channelStats: [{ peakDb: -1, rmsDb: -12 }],
      dcOffsets: [0],
      spectrogram: new Uint8Array([7]),
    }),
  );
  db.prepare("INSERT INTO tracks (id, path, codec) VALUES (?, ?, 'flac')").run(track.id, path);
  db.prepare(
    "INSERT INTO analysis_verdicts (track_id, file_key, source_key, verdict) VALUES (?, ?, ?, ?)",
  ).run(track.id, key, key, "genuine");
  const handlers = new Map(mocks.handle.mock.calls.map(([name, fn]) => [name, fn]));
  expect(await handlers.get("analysis:restore")(null, [track.id])).toEqual([
    [analysisKey(track), { verdict: "genuine" }],
  ]);
  expect(await handlers.get("analysis:verdict")(null, track)).toEqual({ verdict: "genuine" });
  expect(mocks.measure).not.toHaveBeenCalled();

  const upgraded = {
    codec: "flac",
    verdict: "genuine",
    ...baseMetrics,
    spectrogram: new Uint8Array([9]),
  };
  mocks.measure.mockResolvedValueOnce(upgraded);
  expect(await handlers.get("analysis:analyze")(null, track)).toEqual(upgraded);
  expect(mocks.measure).toHaveBeenCalledTimes(1);
  expect(await handlers.get("analysis:analyze")(null, track)).toEqual(upgraded);
  expect(mocks.measure).toHaveBeenCalledTimes(1);
});
