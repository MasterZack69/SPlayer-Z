import { beforeEach, describe, expect, it, vi } from "vitest";
import type { HotkeyConfig } from "@shared/types/hotkey";
import { defaultHotkeyConfig } from "@shared/defaults/hotkeys";
import { defaultSystemConfig } from "@shared/defaults/settings";
import { deepMerge } from "@main/store/utils";

const mocks = vi.hoisted(() => ({
  saved: undefined as Partial<HotkeyConfig> | undefined,
  register: vi.fn(() => true),
  unregisterAll: vi.fn(),
  broadcast: vi.fn(),
  isRegistered: vi.fn(() => false),
  unregister: vi.fn(),
  setAndFlush: vi.fn(),
}));
vi.mock("electron", () => ({
  app: { on: vi.fn() },
  globalShortcut: {
    register: mocks.register,
    unregisterAll: mocks.unregisterAll,
    isRegistered: mocks.isRegistered,
    unregister: mocks.unregister,
  },
}));
vi.mock("@main/store", () => ({
  store: {
    get: () => mocks.saved,
    set: (_key: string, config: HotkeyConfig) => {
      mocks.saved = config;
    },
    setAndFlush: (_key: string, config: HotkeyConfig) => {
      mocks.setAndFlush(_key, config);
      mocks.saved = config;
    },
  },
}));
vi.mock("@main/utils/broadcast", () => ({ broadcast: mocks.broadcast }));
vi.mock("@main/utils/logger", () => ({ coreLog: { warn: vi.fn() } }));
import {
  initGlobalHotkey,
  getHotkeyConfig,
  setBinding,
  setGlobalEnabled,
  resetBindings,
  probeAccelerator,
  setRecording,
  cleanupGlobalHotkey,
  setExclusivePlaybackKeys,
} from "./globalHotkey";

beforeEach(() => {
  cleanupGlobalHotkey();
  vi.clearAllMocks();
  mocks.saved = undefined;
  mocks.register.mockReturnValue(true);
});

describe("global shortcut defaults", () => {
  it("does not register shortcuts on a fresh install", () => {
    expect(defaultHotkeyConfig.globalEnabled).toBe(false);
    initGlobalHotkey();
    expect(getHotkeyConfig().globalEnabled).toBe(false);
    expect(mocks.register).not.toHaveBeenCalled();
    expect(mocks.unregisterAll).toHaveBeenCalledOnce();
    expect(getHotkeyConfig().bindings["player.togglePlay"].inApp).toBe("Space");
  });
  it("defaults incomplete saved configurations to off", () => {
    mocks.saved = { bindings: defaultHotkeyConfig.bindings };
    initGlobalHotkey();
    expect(mocks.register).not.toHaveBeenCalled();
  });
  it("honors an explicitly saved opt-in", () => {
    mocks.saved = { ...defaultHotkeyConfig, globalEnabled: true };
    initGlobalHotkey();
    expect(mocks.register).toHaveBeenCalled();
  });
  it("allows opting in and turns registration off again on reset", () => {
    setGlobalEnabled(true);
    expect(mocks.register).toHaveBeenCalled();
    mocks.register.mockClear();
    expect(resetBindings().globalEnabled).toBe(false);
    expect(mocks.register).not.toHaveBeenCalled();
  });
  it("preserves explicit null unbindings across flush and deepMerge restarts", () => {
    setBinding("player.togglePlay", { inApp: null, global: null });
    expect(mocks.setAndFlush).toHaveBeenCalledOnce();
    const persisted = mocks.saved!;
    const merged = deepMerge(structuredClone(defaultSystemConfig), { hotkeys: persisted });
    mocks.saved = merged.hotkeys as HotkeyConfig;
    const config = getHotkeyConfig();
    expect(config.bindings["player.togglePlay"]).toEqual({ inApp: null, global: null });
    expect(config.bindings["view.closePlayer"]).toEqual({
      inApp: "CommandOrControl+Shift+X",
      global: null,
    });
  });
});

describe("exclusive playback volume keys", () => {
  it("takes volume keys during playback and releases them when playback ends", () => {
    setExclusivePlaybackKeys(true);
    expect(mocks.register.mock.calls).toEqual([
      ["VolumeUp", expect.any(Function)],
      ["VolumeDown", expect.any(Function)],
    ]);
    mocks.unregisterAll.mockClear();
    mocks.register.mockClear();
    setExclusivePlaybackKeys(false);
    expect(mocks.unregisterAll).toHaveBeenCalledOnce();
    expect(mocks.register).not.toHaveBeenCalled();
  });
});

describe("shortcut recording", () => {
  it("reports invalid, occupied, and available accelerators distinctly", () => {
    expect(probeAccelerator("Ctrl+A+B")).toBe("invalid");
    expect(probeAccelerator("Ctrl+UnknownKey")).toBe("invalid");
    mocks.register.mockReturnValueOnce(false);
    expect(probeAccelerator("Ctrl+Num1")).toBe("occupied");
    expect(probeAccelerator("Ctrl+Num1")).toBe("ok");
    expect(mocks.unregister).toHaveBeenCalledWith("Ctrl+Num1");
  });
  it("releases global shortcuts during recording and reapplies the current configuration", () => {
    setGlobalEnabled(true);
    mocks.register.mockClear();
    setRecording(true);
    setGlobalEnabled(false);
    expect(mocks.register).not.toHaveBeenCalled();
    setRecording(false);
    expect(mocks.register).not.toHaveBeenCalled();
    setGlobalEnabled(true);
    expect(mocks.register).toHaveBeenCalled();
  });
});
