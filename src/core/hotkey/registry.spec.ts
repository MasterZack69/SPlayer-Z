import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultHotkeyBindings } from "@shared/defaults/hotkeys";

const mocks = vi.hoisted(() => ({
  isPlayerExpanded: false,
  setPlayerExpanded: vi.fn(),
}));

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
    mocks.setPlayerExpanded.mockClear();
    buildRegistry();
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
