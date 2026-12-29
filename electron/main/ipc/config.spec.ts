import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultSystemConfig } from "@shared/defaults/settings";
import { store } from "@main/store";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  write: vi.fn(),
  refresh: vi.fn(),
  pruneLyrics: vi.fn(),
  eqBands: vi.fn(),
  eqPreamp: vi.fn(),
  eqEnabled: vi.fn(),
  fadeDuration: vi.fn(),
  spatial: vi.fn(),
  discord: vi.fn(),
}));
vi.mock("electron", () => ({
  app: { on: vi.fn() },
  dialog: {},
  ipcMain: {
    handle: (name: string, handler: (...args: unknown[]) => unknown) =>
      mocks.handlers.set(name, handler),
  },
}));
vi.mock("node:fs", () => ({
  default: { existsSync: () => true, readFileSync: () => "{}" },
}));
vi.mock("atomically", () => ({ writeFileSync: mocks.write }));
vi.mock("@main/utils/paths", () => ({ configDir: "config" }));
vi.mock("@main/utils/powerBlocker", () => ({ refreshPowerBlocker: mocks.refresh }));
vi.mock("@main/utils/logger", () => ({ systemLog: { error: vi.fn() } }));
vi.mock("@main/services/media", () => ({}));
vi.mock("@main/services/discord/presence", () => ({
  discordPresence: { configure: mocks.discord },
}));
vi.mock("@main/services/engine", () => ({
  setFadeDuration: mocks.fadeDuration,
  syncSpatialAudio: mocks.spatial,
  setNormalizationEnabled: vi.fn(),
  setEqualizerEnabled: mocks.eqEnabled,
  setEqualizerBands: mocks.eqBands,
  setPreampGain: mocks.eqPreamp,
}));
vi.mock("@main/window", () => ({}));
vi.mock("@main/services/orpheus", () => ({}));
vi.mock("@main/services/localLyricRepo", () => ({
  pruneLocalLyricRepos: mocks.pruneLyrics,
}));
import { registerConfigIpc } from "./config";

describe("screen-awake configuration side effects", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.handlers.clear();
    store.replaceAll({});
    mocks.write.mockClear();
    registerConfigIpc();
  });

  it("applies Discord opt-in, reset and restore without reviving the retired settings", () => {
    const set = mocks.handlers.get("config:set")!;
    expect(defaultSystemConfig.media.discordRichPresence).toBe(false);
    expect(defaultSystemConfig.media).not.toHaveProperty("discordApplicationId");
    expect(() => set(null, "media.discordApplicationId", "private-secret")).toThrow();
    expect(() => set(null, "media.discordApplicationId", "1234567890123456789")).toThrow();
    expect(mocks.write).not.toHaveBeenCalled();
    expect(mocks.discord).not.toHaveBeenCalled();
    set(null, "media.discordRichPresence", true);
    const enabled = {
      ...defaultSystemConfig.media,
      discordRichPresence: true,
    };
    expect(mocks.discord).toHaveBeenLastCalledWith(enabled);
    mocks.handlers.get("config:reset")!();
    expect(mocks.discord).toHaveBeenLastCalledWith(defaultSystemConfig.media);
    const restore = mocks.handlers.get("config:replaceAll")!;
    restore(null, { media: { discord: { enabled: true } } });
    expect(store.get("media.discordRichPresence")).toBe(false);
    restore(null, { media: enabled });
    expect(mocks.discord).toHaveBeenLastCalledWith(enabled);
  });

  it("restores headphone defaults and applies persisted changes to the player", () => {
    const set = mocks.handlers.get("config:set")!;
    expect(store.get("player.spatialAudio")).toEqual(defaultSystemConfig.player.spatialAudio);
    set(null, "player.spatialAudio.enabled", true);
    set(null, "player.spatialAudio.hrtf", "synthetic");
    expect(store.get("player.spatialAudio")).toMatchObject({ enabled: true, hrtf: "synthetic" });
    expect(mocks.spatial).toHaveBeenCalledTimes(2);
    mocks.handlers.get("config:reset")!();
    expect(store.get("player.spatialAudio.enabled")).toBe(false);
    mocks.handlers.get("config:replaceAll")!(null, { player: { spatialAudio: { stereo: true } } });
    expect(store.get("player.spatialAudio")).toEqual({
      ...defaultSystemConfig.player.spatialAudio,
      stereo: true,
    });
    expect(mocks.spatial).toHaveBeenCalledTimes(4);
  });

  it.each([
    ["config:set", [null, "player.keepScreenAwake", false], "setAndFlush"],
    ["config:reset", [], "clear"],
    ["config:replaceAll", [null, { player: { keepScreenAwake: false } }], "replaceAll"],
  ] as const)("%s persists to disk before refreshing inhibitors", (channel, args, method) => {
    const invoke = mocks.handlers.get(channel)!;
    const persist = vi.spyOn(store, method);
    invoke(...args);
    expect(persist).toHaveBeenCalledOnce();
    expect(mocks.refresh).toHaveBeenCalledOnce();
    expect(mocks.write.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.refresh.mock.invocationCallOrder[0],
    );
  });

  it("prunes local lyric repository watchers when lyric directories or reset state changes", () => {
    mocks.handlers.get("config:set")!(null, "localLyric.repoDirs", ["/lyrics"]);
    mocks.handlers.get("config:set")!(null, "localLyric.enableLocalLyricOverride", true);
    mocks.handlers.get("config:set")!(null, "localLyric", {
      enableLocalLyricOverride: false,
      repoDirs: [],
    });
    mocks.handlers.get("config:reset")!();
    mocks.handlers.get("config:replaceAll")!(null, {});
    expect(mocks.pruneLyrics).toHaveBeenCalledTimes(5);
  });

  it("rejects empty numeric inputs and invalid backups without overwriting existing config", () => {
    const set = mocks.handlers.get("config:set")!;
    const replace = mocks.handlers.get("config:replaceAll")!;
    expect(() => set(null, "system.uiZoom", null)).toThrow("Invalid numeric setting");
    expect(() => replace(null, [])).toThrow("Invalid configuration backup");
    expect(store.get("system.uiZoom")).toBe(defaultSystemConfig.system.uiZoom);
    expect(mocks.write).not.toHaveBeenCalled();
  });

  it("keeps old config and skips side effects on write failure, then applies on retry", () => {
    const invoke = mocks.handlers.get("config:set")!;
    mocks.write.mockImplementationOnce(() => {
      throw new Error("read-only disk");
    });
    expect(() => invoke(null, "player.keepScreenAwake", false)).toThrow("read-only disk");
    expect(store.get("player.keepScreenAwake")).toBe(true);
    expect(mocks.refresh).not.toHaveBeenCalled();

    invoke(null, "player.keepScreenAwake", false);
    expect(store.get("player.keepScreenAwake")).toBe(false);
    expect(JSON.parse(mocks.write.mock.lastCall![1]).player.keepScreenAwake).toBe(false);
    expect(mocks.refresh).toHaveBeenCalledOnce();
  });

  it("flushes defaults on reset, preserves onboarding/agreement flags, and cancels pending debounced writes", () => {
    vi.useFakeTimers();
    try {
      store.set("system.onboardingCompleted", true);
      store.set("system.agreedAgreementVersion", 9);
      store.get("library.scanDirs").push("/music");
      store.set("player.autoPlay", true);
      const reset = mocks.handlers.get("config:reset")!;
      const snapshot = reset();
      vi.runAllTimers();
      expect(mocks.write).toHaveBeenCalledOnce();
      expect(JSON.parse(mocks.write.mock.lastCall![1])).toEqual(snapshot);
      expect(snapshot).toMatchObject({
        player: { autoPlay: false },
        library: { scanDirs: [] },
        system: { onboardingCompleted: true, agreedAgreementVersion: 9 },
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("applies only changed equalizer fields when saving the equalizer group", () => {
    const set = mocks.handlers.get("config:set")!;
    const initial = structuredClone(store.get("player.equalizer"));
    set(null, "player.equalizer", { ...initial, enabled: true });
    expect(mocks.eqEnabled).toHaveBeenCalledExactlyOnceWith(true);
    expect(mocks.eqBands).not.toHaveBeenCalled();
    expect(mocks.eqPreamp).not.toHaveBeenCalled();

    vi.clearAllMocks();
    const updatedBands = [...initial.bands];
    updatedBands[0] = 4;
    set(null, "player.equalizer", { ...initial, enabled: true, bands: updatedBands });
    expect(mocks.eqBands).toHaveBeenCalledExactlyOnceWith(updatedBands);
    expect(mocks.eqEnabled).not.toHaveBeenCalled();
    expect(mocks.eqPreamp).not.toHaveBeenCalled();
  });
});
