import { createApp, toRaw, watch } from "vue";
import { createPinia, setActivePinia } from "pinia";
import piniaPersistedstate from "pinia-plugin-persistedstate";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultSystemConfig } from "@shared/defaults/settings";
import type { SystemConfig } from "@shared/types/settings";
import { useSettingsStore } from "@/stores/settings";

const mocks = vi.hoisted(() => ({
  getAll: vi.fn(),
  set: vi.fn(),
  reset: vi.fn(),
  replaceAll: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock("@/composables/useToast", () => ({ toast: { error: mocks.toastError } }));

beforeEach(() => {
  localStorage.clear();
  const pinia = createPinia().use(piniaPersistedstate);
  createApp({}).use(pinia);
  setActivePinia(pinia);
  mocks.getAll.mockReset();
  mocks.set.mockReset();
  mocks.reset.mockReset();
  mocks.replaceAll.mockReset();
  mocks.toastError.mockReset();
  Object.assign(window, {
    api: {
      config: {
        getAll: mocks.getAll,
        set: mocks.set,
        reset: mocks.reset,
        replaceAll: mocks.replaceAll,
      },
    },
  });
});

/** Build a populated SystemConfig fixture with non-empty arrays. */
const populatedConfig = (): SystemConfig => {
  const config = structuredClone(defaultSystemConfig);
  config.localLyric.repoDirs = ["/lyrics"];
  config.library.scanDirs = ["/music"];
  config.player.equalizer.bands = [1, 0, 0, 0, 0, 0, 0, 0, 0, 2];
  return config;
};

describe("system configuration sync and persistence", () => {
  it("produces no reactive writes when re-syncing identical snapshots", async () => {
    const config = populatedConfig();
    mocks.getAll.mockImplementation(async () => structuredClone(config));
    const settings = useSettingsStore();
    await settings.syncSystem();

    const onChange = vi.fn();
    watch(() => settings.system, onChange, { deep: true, flush: "sync" });
    await settings.syncSystem();

    expect(onChange).not.toHaveBeenCalled();
  });

  it("updates only changed array fields while keeping unchanged array references intact", async () => {
    const config = populatedConfig();
    mocks.getAll.mockImplementation(async () => structuredClone(config));
    const settings = useSettingsStore();
    await settings.syncSystem();
    const scanDirs = settings.system.library.scanDirs;

    const onChange = vi.fn();
    watch(() => settings.system, onChange, { deep: true, flush: "sync" });
    config.localLyric.repoDirs = ["/lyrics", "/more-lyrics"];
    await settings.syncSystem();

    expect(onChange).toHaveBeenCalled();
    expect(settings.system.localLyric.repoDirs).toEqual(["/lyrics", "/more-lyrics"]);
    expect(settings.system.library.scanDirs).toBe(scanDirs);
  });

  it("ignores stale getAll snapshots older than a confirmed save", async () => {
    const settings = useSettingsStore();
    const stale = Promise.withResolvers<SystemConfig>();
    mocks.getAll.mockReturnValue(stale.promise);
    const read = settings.syncSystem();
    await Promise.resolve();
    expect(mocks.getAll).toHaveBeenCalledOnce();

    expect(await settings.setSystem("localLyric.repoDirs", ["/new-lyrics"])).toBe(true);
    stale.resolve(populatedConfig());
    await read;
    expect(settings.system.localLyric.repoDirs).toEqual(["/new-lyrics"]);
  });

  it("leaves UI unchanged on failed save without blocking subsequent queued saves", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const settings = useSettingsStore();
    const deferred = Promise.withResolvers<void>();
    mocks.set.mockReturnValueOnce(deferred.promise);
    const first = settings.setSystem("player.fadeDuration", 300);
    const second = settings.setSystem("player.fadeDuration", 500);
    await Promise.resolve();
    expect(settings.system.player.fadeDuration).toBe(defaultSystemConfig.player.fadeDuration);
    expect(mocks.set).toHaveBeenCalledExactlyOnceWith("player.fadeDuration", 300);

    deferred.reject(new Error("disk write failed"));
    expect(await first).toBe(false);
    expect(await second).toBe(true);
    expect(settings.system.player.fadeDuration).toBe(500);
    expect(mocks.toastError).toHaveBeenCalledOnce();
  });

  it("resets system snapshot from main and persists clean default renderer preferences", async () => {
    const settings = useSettingsStore();
    const config = populatedConfig();
    config.player.lyricOffsets["song"] = 350;
    mocks.getAll.mockResolvedValue(config);
    await settings.syncSystem();
    settings.appearance.closeAction = "quit";
    settings.player.outputDevice = "external";
    mocks.reset.mockResolvedValue(structuredClone(defaultSystemConfig));

    await settings.resetSystem();
    settings.$reset();
    settings.$persist();
    const saved = JSON.parse(localStorage.getItem("settings")!);
    expect(saved.appearance.closeAction).toBe("hide");
    expect(saved.player.outputDevice).toBeNull();
    expect(saved.system).toBeUndefined();
    expect(settings.system.player.lyricOffsets).toEqual({});
    expect(settings.system.localLyric.repoDirs).toEqual([]);
  });

  it("applies migrated snapshot when restoring a main configuration backup", async () => {
    const settings = useSettingsStore();
    const restored = populatedConfig();
    mocks.replaceAll.mockResolvedValue(restored);
    await settings.restoreSystem(toRaw(restored));
    expect(mocks.replaceAll).toHaveBeenCalledExactlyOnceWith(restored);
    expect(settings.system.library.scanDirs).toEqual(["/music"]);
  });
});
