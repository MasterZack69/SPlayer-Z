import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Track } from "@shared/types/player";
const mocks = vi.hoisted(() => ({
  server: vi.fn(),
  online: vi.fn(),
  repo: vi.fn(),
  settings: {
    lyric: { lyricFormatOrder: ["ttml", "lrc"] },
    system: { localLyric: { enableLocalLyricOverride: false, repoDirs: ["/lyrics"] } },
  },
}));
vi.mock("@/stores/settings", () => ({ useSettingsStore: () => mocks.settings }));
vi.mock("./request", () => ({ requestStreamingLyric: mocks.server }));
import {
  resolveOnlineByPreference,
  resolveTTMLOverlay,
  resolvePluginLyric,
  resolveStreamingByPreference,
  resolveLocalRepoLyric,
  resolveLyricForPreload,
} from "./resolve";
const track: Track = {
  id: "server:1",
  source: "streaming",
  serverId: "server",
  originalId: "1",
  title: "歌曲",
  artists: [],
  duration: 1000,
};
beforeEach(() => {
  vi.resetAllMocks();
  mocks.settings.system.localLyric.enableLocalLyricOverride = false;
  mocks.settings.system.localLyric.repoDirs = ["/lyrics"];
  Object.assign(window, {
    api: {
      lyrics: {
        matchById: mocks.online,
        matchByQuery: mocks.online,
        fetchTTMLOverlay: mocks.online,
        matchLocalLyric: mocks.repo,
      },
      plugins: { matchLyric: mocks.online },
    },
  });
});
describe("不再获取在线歌词", () => {
  it.each(["netease", "qqmusic", "kugou", "local", "streaming"] as const)(
    "旧 %s 来源偏好不能发起网络匹配",
    async (source) => {
      expect(
        await resolveOnlineByPreference(
          { ...track, source },
          { hasLocal: false, localFormat: null },
        ),
      ).toBeNull();
      expect(await resolvePluginLyric(track)).toBeNull();
      expect(
        await resolveTTMLOverlay(track, {
          source: { source: "online", format: "lrc", platform: "netease" },
          input: { content: "旧歌词" },
        }),
      ).toBeNull();
      expect(mocks.online).not.toHaveBeenCalled();
    },
  );
  it("只读取当前媒体服务器的歌词", async () => {
    mocks.server.mockResolvedValue("[00:01.00]服务器歌词");
    expect((await resolveStreamingByPreference(track))?.input.content).toContain("服务器歌词");
    expect(mocks.server).toHaveBeenCalledWith(track);
    expect(mocks.online).not.toHaveBeenCalled();
  });
  it("切歌后丢弃旧服务器响应", async () => {
    mocks.server.mockResolvedValue("[00:01.00]旧歌词");
    expect(await resolveStreamingByPreference(track, () => false)).toBeNull();
  });
  it("uses local lyric library matches before media server lyrics when enabled", async () => {
    mocks.settings.system.localLyric.enableLocalLyricOverride = true;
    mocks.repo.mockResolvedValue({ ok: true, data: "[00:01.00]Local Repo" });
    mocks.server.mockResolvedValue("[00:01.00]Server lyrics");
    expect((await resolveLyricForPreload(track, () => true))?.input.content).toContain(
      "Local Repo",
    );
    expect(mocks.repo).toHaveBeenCalledWith(expect.objectContaining({ id: "server:1" }), [
      "ttml",
      "lrc",
    ]);
    expect(mocks.server).not.toHaveBeenCalled();

    mocks.repo.mockResolvedValue({ ok: true, data: null });
    expect((await resolveLyricForPreload(track, () => true))?.input.content).toContain(
      "Server lyrics",
    );
  });
  it("resolves local lyric library matches for local tracks only when enabled", async () => {
    const localTrack = { ...track, source: "local" as const };
    expect(await resolveLocalRepoLyric(localTrack)).toBeNull();
    expect(await resolveLyricForPreload(localTrack, () => true)).toBeNull();
    expect(mocks.repo).not.toHaveBeenCalled();

    mocks.settings.system.localLyric.enableLocalLyricOverride = true;
    mocks.repo.mockResolvedValue({
      ok: true,
      data: '<tt xmlns="http://www.w3.org/ns/ttml"><body><div/></body></tt>',
    });
    const preloaded = await resolveLyricForPreload(localTrack, () => true);
    expect(preloaded?.source).toEqual({ source: "external", format: "ttml" });
    expect(mocks.server).not.toHaveBeenCalled();
  });
  it("does not preload removed platform tracks even when local lyric library is enabled", async () => {
    mocks.settings.system.localLyric.enableLocalLyricOverride = true;
    expect(await resolveLyricForPreload({ ...track, source: "kugou" }, () => true)).toBeNull();
    expect(mocks.repo).not.toHaveBeenCalled();
    expect(mocks.server).not.toHaveBeenCalled();
  });
});
