import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultHotkeyBindings } from "@shared/defaults/hotkeys";

const mocks = vi.hoisted(() => ({
  back: vi.fn(),
  forward: vi.fn(),
  isPlayerExpanded: false,
  setPlayerExpanded: vi.fn(),
}));

vi.mock("@/router", () => ({ default: { back: mocks.back, forward: mocks.forward } }));
vi.mock("@/services/playerTransition", () => ({
  setPlayerExpanded: (expanded: boolean) => {
    mocks.setPlayerExpanded(expanded);
    mocks.isPlayerExpanded = expanded;
  },
}));
vi.mock("@/stores/status", () => ({
  useStatusStore: () => ({ isPlayerExpanded: mocks.isPlayerExpanded }),
}));
vi.mock("@/settings/useSettingsDialog", () => ({
  useSettingsDialog: () => ({ show: vi.fn() }),
}));
vi.mock("@/core/player", () => ({}));

import { buildRegistry, dispatch } from "./registry";

describe("hotkey action registry", () => {
  beforeEach(() => {
    mocks.isPlayerExpanded = false;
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

  it("toggles player expansion via view.togglePlayer", () => {
    expect(dispatch("view.togglePlayer")).toBe(true);
    expect(mocks.setPlayerExpanded).toHaveBeenLastCalledWith(true);
    expect(dispatch("view.togglePlayer")).toBe(true);
    expect(mocks.setPlayerExpanded).toHaveBeenLastCalledWith(false);
  });
});
