import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultHotkeyBindings } from "@shared/defaults/hotkeys";

const mocks = vi.hoisted(() => ({
  back: vi.fn(),
  forward: vi.fn(),
  isPlayerExpanded: false,
  currentTrack: null as { id: string } | null,
  state: "paused",
}));

vi.mock("@/router", () => ({ default: { back: mocks.back, forward: mocks.forward } }));
vi.mock("@/stores/status", () => ({ useStatusStore: () => mocks }));
vi.mock("@/stores/settings", () => ({
  useSettingsStore: () => ({ appearance: { seamlessTransition: false } }),
}));
vi.mock("@/settings/useSettingsDialog", () => ({
  useSettingsDialog: () => ({ show: vi.fn() }),
}));
vi.mock("@/core/player", () => ({}));

import { buildRegistry, dispatch } from "./registry";

describe("hotkey action registry", () => {
  beforeEach(() => {
    mocks.isPlayerExpanded = false;
    mocks.currentTrack = null;
    vi.clearAllMocks();
    buildRegistry();
  });

  it.each([
    ["view.goBack", "Alt+Left", "back"],
    ["view.goForward", "Alt+Right", "forward"],
  ] as const)("navigates with the in-app shortcut for %s", (action, shortcut, method) => {
    expect(defaultHotkeyBindings[action]).toEqual({ inApp: shortcut, global: null });
    const matches = Object.values(defaultHotkeyBindings).filter(
      ({ inApp, global }) => inApp === shortcut || global === shortcut,
    );
    expect(matches).toHaveLength(1);
    expect(dispatch(action)).toBe(true);
    expect(mocks[method]).toHaveBeenCalledOnce();
  });

  it("defines default binding for view.togglePlayer", () => {
    expect(defaultHotkeyBindings["view.togglePlayer"]).toEqual({
      inApp: "CommandOrControl+Shift+P",
      global: null,
    });
  });

  it.each(["view.openPlayer", "view.togglePlayer"] as const)(
    "%s ignores an empty queue and opens a paused track",
    (action) => {
      expect(dispatch(action)).toBe(false);
      expect(mocks.isPlayerExpanded).toBe(false);
      mocks.currentTrack = { id: "paused-song" };
      expect(dispatch(action)).toBe(true);
      expect(mocks.isPlayerExpanded).toBe(true);
    },
  );

  it.each(["view.closePlayer", "view.togglePlayer"] as const)(
    "%s can still close Now Playing after the track disappears",
    (action) => {
      mocks.isPlayerExpanded = true;
      expect(dispatch(action)).toBe(true);
      expect(mocks.isPlayerExpanded).toBe(false);
    },
  );
});
