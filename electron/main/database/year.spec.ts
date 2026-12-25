// @vitest-environment node
import { DatabaseSync } from "node:sqlite";
import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({ db: null as DatabaseSync | null }));
vi.mock("./index", () => ({
  getDb: () => ({
    prepare: (sql: string) => state.db!.prepare(sql),
    transaction: (work: () => void) => () => {
      state.db!.exec("BEGIN");
      try {
        work();
        state.db!.exec("COMMIT");
      } catch (error) {
        state.db!.exec("ROLLBACK");
        throw error;
      }
    },
  }),
}));
import { migrate } from "./migration";
import {
  getAllTracks,
  getAlbumList,
  getFileRecords,
  getLibraryStats,
  getPendingMetadataPaths,
  upsertTracks,
  type UpsertTrack,
} from "./queries";
/** Adapt SQLite's test API to the pragma surface used by production migrations. */
const adapter = () =>
  ({
    prepare: (sql: string) => state.db!.prepare(sql),
    exec: (sql: string) => state.db!.exec(sql),
    pragma: (sql: string) =>
      sql.includes("=")
        ? state.db!.exec(`PRAGMA ${sql}`)
        : Object.values(state.db!.prepare(`PRAGMA ${sql}`).get()!)[0],
  }) as unknown as Database.Database;
/**
 * Build a scanner record with deterministic file identity.
 * @param id - Track identifier and file stem.
 * @param year - Optional year read from tags.
 * @returns A completed scan without an explicit advisory.
 */
const track = (id: string, year?: number): UpsertTrack => ({
  id,
  path: `/${id}.flac`,
  title: id,
  explicit: false,
  artists: [],
  album: { name: "Mixed" },
  duration: 1000,
  fileSize: 10,
  mtime: 100,
  ctime: 100,
  year,
});
beforeEach(() => {
  state.db = new DatabaseSync(":memory:");
  state.db.exec(
    `CREATE TABLE tracks (id TEXT PRIMARY KEY, path TEXT UNIQUE NOT NULL, cue_path TEXT, cue_audio_path TEXT, cue_start_ms INTEGER, cue_end_ms INTEGER, title TEXT, track INTEGER, artists TEXT, album TEXT, genres TEXT, duration INTEGER, cover TEXT, codec TEXT, sample_rate INTEGER, bit_rate INTEGER, channels INTEGER, bits_per_sample INTEGER, file_size INTEGER, file_mtime INTEGER, file_ctime INTEGER, scanned_at INTEGER);
     CREATE TABLE analysis_verdicts (track_id TEXT PRIMARY KEY, file_key TEXT NOT NULL, verdict TEXT NOT NULL);
     CREATE TABLE lyric_match_cache (extra TEXT); PRAGMA user_version = 6;`,
  );
});
afterEach(() => state.db?.close());
describe("one-time year backfill", () => {
  it("marks old rows pending but marks scanned unknown years complete", () => {
    state.db!.exec(
      "INSERT INTO tracks (id,path,title,artists,genres,file_size,file_mtime) VALUES ('old','/old.flac','Old','[]','[]',10,100)",
    );
    migrate(adapter());
    expect(getFileRecords()).toEqual([
      { path: "/old.flac", mtime: 100, size: 10, forceScan: true },
    ]);
    upsertTracks([track("old")]);
    expect(getFileRecords()[0].forceScan).toBe(false);
    expect(getAllTracks()[0].year).toBeUndefined();
    migrate(adapter());
    expect(getFileRecords()[0].forceScan).toBe(false);
  });
  it("round-trips years and aggregates album years excluding hidden CUE containers", () => {
    migrate(adapter());
    upsertTracks([
      track("a", 1999),
      track("b", 2024),
      track("c", 2024),
      track("d"),
      track("container", 1980),
      { ...track("cue", 2024), cuePath: "/album.cue", cueAudioPath: "/container.flac" },
    ]);
    expect(getAllTracks().find((track) => track.id === "a")?.year).toBe(1999);
    expect(getAlbumList()[0].years).toEqual([1999, 2024]);
    state.db!.exec("UPDATE tracks SET year_scanned = 0 WHERE id = 'cue'");
    expect([...getPendingMetadataPaths()]).toEqual(["/cue.flac"]);
  });
});

describe("local explicit advisories", () => {
  it("reads old files once, persists advisories and clears them when tags change", () => {
    migrate(adapter());
    const original = track("old");
    const cue = { ...track("cue"), cuePath: "/album.cue", cueAudioPath: original.path };
    upsertTracks([original, cue]);
    state.db!.exec("UPDATE tracks SET explicit = NULL");
    expect(getFileRecords()).toEqual([
      { path: original.path, mtime: 100, size: 10, forceScan: true },
    ]);
    expect([...getPendingMetadataPaths()]).toEqual([cue.path]);
    upsertTracks([
      { ...original, explicit: true },
      { ...cue, explicit: true },
    ]);
    migrate(adapter());
    expect(getAllTracks().map((item) => item.explicit)).toEqual([true, true]);
    expect(getFileRecords()[0].forceScan).toBe(false);
    expect([...getPendingMetadataPaths()]).toEqual([]);
    upsertTracks([original, cue]);
    expect(getAllTracks().map((item) => item.explicit)).toEqual([false, false]);
    expect(getFileRecords()[0].forceScan).toBe(false);
  });
});

describe("Dolby profile migration", () => {
  it("counts Atmos mixes under their original codecs and excludes CUE containers", () => {
    migrate(adapter());
    upsertTracks([
      { ...track("plain"), codec: "eac3", dolbyAtmos: false },
      { ...track("pending"), codec: "eac3" },
      { ...track("plus"), codec: "eac3", dolbyAtmos: true },
      { ...track("container"), codec: "truehd", dolbyAtmos: true },
      {
        ...track("cue"),
        cuePath: "/album.cue",
        cueAudioPath: "/container.flac",
        codec: "truehd",
        dolbyAtmos: true,
      },
    ]);
    expect(getLibraryStats().codecs).toEqual([
      { codec: "eac3", count: 3 },
      { codec: "truehd", count: 1 },
    ]);
  });

  it("checks only eligible older files once and clears Atmos when a mix changes", () => {
    migrate(adapter());
    const plus = { ...track("plus"), codec: "eac3" };
    const hd = { ...track("hd"), codec: "truehd" };
    upsertTracks([plus, hd, { ...track("other"), codec: "flac" }]);
    expect(
      getFileRecords()
        .filter((row) => row.forceScan)
        .map((row) => row.path)
        .sort(),
    ).toEqual([hd.path, plus.path]);
    upsertTracks([
      { ...plus, dolbyAtmos: false },
      { ...hd, dolbyAtmos: true },
    ]);
    migrate(adapter());
    expect(getFileRecords().some((row) => row.forceScan)).toBe(false);
    expect(getAllTracks().find((item) => item.id === "hd")?.quality).toMatchObject({
      codec: "truehd",
      dolbyAtmos: true,
    });
    upsertTracks([{ ...hd, dolbyAtmos: false }]);
    expect(getAllTracks().some((item) => item.quality?.dolbyAtmos)).toBe(false);
    expect(getFileRecords().some((row) => row.forceScan)).toBe(false);
  });
});

describe("disc metadata migration", () => {
  it("backfills existing files and CUE rows once without changing their identities", () => {
    migrate(adapter());
    upsertTracks([track("old"), { ...track("cue"), cuePath: "/album.cue" }]);
    state.db!.exec("UPDATE tracks SET disc_scanned = 0");
    expect(getFileRecords()[0].forceScan).toBe(true);
    expect([...getPendingMetadataPaths()]).toEqual(["/cue.flac"]);
    upsertTracks([
      { ...track("old"), track: 7, disc: 2, discTitle: "Bonus" },
      { ...track("cue"), cuePath: "/album.cue" },
    ]);
    expect(getAllTracks().find((item) => item.id === "old")).toMatchObject({
      track: 7,
      disc: 2,
      discTitle: "Bonus",
    });
    expect(getFileRecords()[0].forceScan).toBe(false);
    expect([...getPendingMetadataPaths()]).toEqual([]);
    migrate(adapter());
    expect(getFileRecords()[0].forceScan).toBe(false);
  });
});
