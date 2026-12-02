import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Track } from "@shared/types/player";

const state = vi.hoisted(() => ({
  dirs: [] as string[],
  enabled: true,
  getMatchedId: vi.fn(),
}));

vi.mock("node:fs/promises", async (load) => {
  const fs = await load<typeof import("node:fs/promises")>();
  return { ...fs, readdir: vi.fn(fs.readdir) };
});

vi.mock("@main/store", () => ({
  store: {
    get: (key: string) => (key === "localLyric.repoDirs" ? state.dirs : state.enabled),
  },
}));

vi.mock("@main/database/lyricMatchCache", () => ({
  buildFingerprint: () => "track",
  getMatchedId: state.getMatchedId,
}));

import { closeLocalLyricRepos, matchLocalLyric, pruneLocalLyricRepos } from "./localLyricRepo";

const song: Track = {
  id: "123",
  source: "netease",
  title: "夜曲",
  artists: [{ name: "周杰伦" }],
  duration: 0,
};

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "splayer-lyrics-"));
  state.dirs = [root];
  state.enabled = true;
  state.getMatchedId.mockReset();
});

afterEach(async () => {
  state.dirs = [];
  closeLocalLyricRepos();
  await rm(root, { recursive: true, force: true });
});

describe("localLyricRepo", () => {
  it("prefers format order and directory order while falling back past empty files", async () => {
    const first = join(root, "A");
    const second = join(root, "B");
    for (const dir of [first, second]) await mkdir(dir);
    await writeFile(join(first, "123.lrc"), "第一目录");
    await writeFile(join(second, "收藏.123.lrc"), "第二目录");
    await writeFile(join(second, "123.ttml"), '<tt><amll:meta key="ncmMusicId" value="123"/></tt>');
    await writeFile(join(first, "123.ass"), " ");

    state.dirs = [first, second];
    expect(await matchLocalLyric(song)).toContain("<tt>");

    vi.mocked(readdir).mockClear();
    expect(await matchLocalLyric(song, ["ass", "lrc", "ttml"])).toBe("第一目录");

    state.dirs.reverse();
    expect(await matchLocalLyric(song, ["lrc"])).toBe("第二目录");
    expect(readdir).not.toHaveBeenCalled();
  });

  it("decodes XML entities in TTML metadata and isolates multi-ID entries from numeric filename IDs", async () => {
    const text =
      "<tt><head><amll:meta key='musicName' value='A &amp; B&#x21;'/>" +
      "<amll:meta key='ncmMusicId' value='77'/><amll:meta key='ncmMusicId' value='78'/></head></tt>";
    await writeFile(join(root, "77.ttml"), text);

    expect(await matchLocalLyric({ ...song, title: "A & B!" })).toBe(text);
    for (const id of ["77", "78"]) expect(await matchLocalLyric({ ...song, id })).toBe(text);
    expect(await matchLocalLyric({ ...song, source: "qqmusic", extId: "77" })).toBeNull();
    expect(await matchLocalLyric({ ...song, source: "kugou", extId: "77" })).toBeNull();
  });

  it("matches local and streaming tracks by LRC, TTML, and filename title/artist fallbacks", async () => {
    await writeFile(join(root, "Nocturne.ass"), "[Script Info]\nTitle: Nocturne");
    await writeFile(join(root, "Artist B - Starlight.srt"), "1\n00:00:01,000 --> 00:00:02,000\nHi");
    await writeFile(
      join(root, "Artist A - Starlight.lrc"),
      "[ti:Starlight]\n[ar:Artist A]\n[00:01.00]A",
    );

    const localTrack: Track = {
      id: "local-hash-1",
      source: "local",
      title: "Nocturne",
      artists: [{ name: "Jay Chou" }],
      duration: 1000,
    };
    const streamingTrack: Track = {
      id: "srv:starlight",
      source: "streaming",
      serverId: "srv",
      originalId: "starlight",
      title: "Starlight",
      artists: [{ name: "Artist B" }],
      duration: 1000,
    };

    expect(await matchLocalLyric(localTrack)).toContain("Title: Nocturne");
    expect(await matchLocalLyric(streamingTrack, ["lrc", "srt"])).toContain("00:00:01,000");
  });

  it("supports legacy numeric IDs and lyricMatchCache lookups without network access", async () => {
    const qq: Track = { ...song, source: "qqmusic", id: "abcMID" };
    await writeFile(join(root, "abcMID.lys"), "仅文件名");
    await writeFile(join(root, "收藏.987.srt"), "数字 ID");

    expect(await matchLocalLyric(qq)).toBeNull();
    expect(await matchLocalLyric({ ...qq, extId: "987" })).toBe("数字 ID");

    state.getMatchedId.mockImplementation((_key, platform) =>
      platform === "qqmusic" ? { platformId: "987", extra: { mid: qq.id } } : null,
    );
    expect(await matchLocalLyric({ ...song, source: "local" })).toBe("数字 ID");

    const meta = '<tt><amll:meta key="qqMusicId" value="abcMID"/></tt>';
    await writeFile(join(root, "收藏.ttml"), meta);
    await vi.waitFor(async () => expect(await matchLocalLyric(qq)).toBe(meta));
  });

  it("disambiguates by artist and invalidates watched indexes on recursive create, edit, and delete", async () => {
    const sub = join(root, "收藏");
    await mkdir(sub);
    expect(await matchLocalLyric(song)).toBeNull();

    const file = join(sub, "自校.lrc");
    await writeFile(file, "[ti:夜曲]\n[ar:周杰伦]");
    await writeFile(join(sub, "翻唱.lys"), "[ti:夜曲]\n[ar:其他歌手]");
    await vi.waitFor(async () => expect(await matchLocalLyric(song)).toContain("周杰伦"));

    await writeFile(file, "[ti:新歌]\n[ar:周杰伦]");
    await vi.waitFor(async () => {
      expect(await matchLocalLyric({ ...song, title: "新歌" })).toContain("新歌");
      expect(await matchLocalLyric(song)).toContain("其他歌手");
    });

    await rm(file);
    await vi.waitFor(async () =>
      expect(await matchLocalLyric({ ...song, title: "新歌" })).toBeNull(),
    );
  });

  it("skips scanning when disabled, reuses in-flight scans, and isolates switched directories", async () => {
    state.enabled = false;
    expect(await matchLocalLyric(song)).toBeNull();
    expect(readdir).not.toHaveBeenCalled();

    state.enabled = true;
    await writeFile(join(root, "123.lrc"), "旧目录");
    const other = join(root, "新目录");
    await mkdir(other);

    const pending = [matchLocalLyric(song), matchLocalLyric(song)];
    state.dirs = [other];
    pruneLocalLyricRepos();

    expect(await matchLocalLyric(song)).toBeNull();
    expect(await Promise.all(pending)).toEqual(["旧目录", "旧目录"]);
    expect(await matchLocalLyric(song)).toBeNull();
    expect(vi.mocked(readdir).mock.calls.filter(([dir]) => dir === root)).toHaveLength(1);
  });
});
