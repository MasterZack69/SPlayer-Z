import { flushPromises, mount } from "@vue/test-utils";
import { defineComponent, h } from "vue";
import { createI18n } from "vue-i18n";
import { beforeEach, describe, expect, it, vi } from "vitest";
import SettingsItem from "@/components/settings/SettingsItem.vue";
import { defaultSystemConfig } from "@shared/defaults/settings";
import { deepMerge } from "../../../electron/main/store/utils";
import playerCategory from "./player";

const player = vi.hoisted(() => ({
  preloadNextTrack: false,
  transitionMode: "none",
  fadeDuration: 200,
  writeModel: vi.fn(),
}));
vi.mock("@/stores/settings", () => ({ useSettingsStore: () => ({ player }) }));
vi.mock("@/settings/useSettingModel", () => ({
  useSettingModel: () => ({
    model: { value: player.fadeDuration },
    setValue: (value: number) => {
      player.writeModel(value);
      player.fadeDuration = value;
      return true;
    },
  }),
}));
vi.mock("@/composables/useDialog", () => ({ dialog: { confirm: vi.fn() } }));
vi.mock("@/components/settings/custom/DeviceSelector.vue", () => ({ default: {} }));
vi.mock("~icons/lucide/play", () => ({ default: {} }));
vi.mock("@/core/player", () => ({ getActiveDeviceId: vi.fn() }));
vi.mock("@/services/deviceVolume", () => ({ setDeviceVolume: vi.fn() }));
vi.mock("@/stores/status", () => ({ useStatusStore: () => ({ volume: 1 }) }));

const items = playerCategory.sections!.flatMap((section) => section.items);
const fadeDurationItem = items
  .find((item) => item.key === "fadeEnabled")!
  .children!.find((item) => item.key === "fadeDuration")!;
describe("local preloading and screen-awake settings", () => {
  beforeEach(() => {
    player.preloadNextTrack = false;
    player.transitionMode = "none";
    player.fadeDuration = 200;
    player.writeModel.mockClear();
  });
  it("only previews system sliders during drag and saves once on release", async () => {
    const slider = defineComponent({
      emits: ["change", "update:modelValue"],
      render: () => h("div"),
    });
    const wrapper = mount(SettingsItem, {
      props: { item: fadeDurationItem },
      global: {
        plugins: [
          createI18n({ legacy: false, locale: "en-US", missingWarn: false, fallbackWarn: false }),
        ],
        stubs: {
          SSlider: slider,
          STag: true,
          SSwitch: true,
          SSelect: true,
          SColor: true,
          SButton: true,
          SNumberInput: true,
          SInput: true,
        },
      },
    });
    const control = wrapper.getComponent(slider);
    control.vm.$emit("change", 300);
    control.vm.$emit("change", 400);
    expect(player.writeModel).not.toHaveBeenCalled();
    control.vm.$emit("update:modelValue", 400);
    await flushPromises();
    expect(player.writeModel).toHaveBeenCalledExactlyOnceWith(400);
    wrapper.unmount();
  });
  it("does not enable a disk cache when preloading is enabled", async () => {
    const preload = items.find((item) => item.key === "preloadNextTrack")!;
    expect(preload.confirm).toBeUndefined();
    await preload.action!(true);
    expect(player.transitionMode).toBe("none");
  });
  it("crossfade enables local preloading without a disk cache", async () => {
    const transition = items.find((item) => item.key === "transitionMode")!;
    expect(transition.confirm).toBeUndefined();
    await transition.action!("crossfade");
    expect(player.preloadNextTrack).toBe(true);
  });
  it("disabling preloading also disables crossfade", async () => {
    player.transitionMode = "crossfade";
    await items.find((item) => item.key === "preloadNextTrack")!.action!(false);
    expect(player.transitionMode).toBe("none");
  });
  it("enables screen-awake by default without overriding a saved off preference", () => {
    expect(defaultSystemConfig.player.keepScreenAwake).toBe(true);
    expect(
      deepMerge(defaultSystemConfig, { player: { keepScreenAwake: false } }).player.keepScreenAwake,
    ).toBe(false);
    expect(items.find((item) => item.key === "keepScreenAwake")).toMatchObject({
      type: "switch",
      defaultValue: true,
      binding: { store: "settings", path: "system.player.keepScreenAwake" },
    });
  });
});
