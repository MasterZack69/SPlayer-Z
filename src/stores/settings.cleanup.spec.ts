import { createApp, nextTick } from "vue";
import { createPinia, setActivePinia } from "pinia";
import piniaPluginPersistedstate from "pinia-plugin-persistedstate";
import { afterEach, describe, expect, it, vi } from "vitest";
import en from "@/i18n/locales/en-US.json";
import { useSettingsStore } from "./settings";

vi.mock("@/stores/theme", () => ({ useThemeStore: () => ({}) }));
vi.mock("@/components/settings/custom/FontConfig.vue", () => ({ default: {} }));
vi.mock("@/components/settings/custom/BackgroundImagePicker.vue", () => ({ default: {} }));
vi.mock("@/components/settings/custom/SidebarCustomizeConfig.vue", () => ({ default: {} }));
vi.mock("@/components/settings/custom/SkipKeywordsConfig.vue", () => ({ default: {} }));
import appearanceCategory from "@/settings/categories/appearance";
import lyricCategory from "@/settings/categories/lyric";
import otherCategory from "@/settings/categories/other";

/** Create the real settings store with hydration and persistence installed. */
const mountStore = () => {
  const pinia = createPinia().use(piniaPluginPersistedstate);
  createApp({}).use(pinia);
  setActivePinia(pinia);
  return useSettingsStore();
};
afterEach(() => localStorage.clear());

describe("retired display preferences", () => {
  it("discards old provider preferences while preserving local playlist order", async () => {
    const myLocal = ["/collection/local/playlist/abc"];
    localStorage.setItem(
      "settings",
      JSON.stringify({
        appearance: { sidebarPlaylistOrder: { myLocal, myOnline: ["old"], subscribed: ["old"] } },
        player: { songLevel: "hq", allowTrialPlay: true },
        lyric: {
          lyricSourcePreference: "auto",
          lyricSourceOrder: ["old"],
          smartPreferOnline: true,
          preferPluginLyric: true,
        },
      }),
    );
    const store = mountStore();
    expect(store.appearance.sidebarPlaylistOrder).toEqual({ myLocal });
    store.lyric.fontSize = 42;
    await nextTick();
    const saved = JSON.parse(localStorage.getItem("settings")!);
    expect(saved.appearance.sidebarPlaylistOrder).toEqual({ myLocal });
    for (const key of ["songLevel", "allowTrialPlay"]) expect(saved.player).not.toHaveProperty(key);
    for (const key of [
      "lyricSourcePreference",
      "lyricSourceOrder",
      "smartPreferOnline",
      "preferPluginLyric",
    ]) {
      expect(saved.lyric).not.toHaveProperty(key);
    }
  });

  it("does not expose beat, VIP or blend mode controls in settings search", () => {
    const schema = JSON.stringify([appearanceCategory, lyricCategory, otherCategory]);
    for (const key of ["playerBgBeat", "hideVipTag", "lyricBlendMode"])
      expect(schema).not.toContain(key);
  });

  it("does not include retired fields in new defaults", () => {
    const store = mountStore();
    expect(store.player).not.toHaveProperty("playerBgBeat");
    expect(store.preset).not.toHaveProperty("hideVipTag");
    expect(store.lyric).not.toHaveProperty("lyricBlendMode");
  });

  it.each(["screen", "plus-lighter"])(
    "discards saved %s blending and pulse preferences",
    async (blend) => {
      localStorage.setItem(
        "settings",
        JSON.stringify({
          player: { playerBgBeat: true, playerBgType: "fluid" },
          preset: { hideVipTag: false, hideQualityTag: true },
          lyric: { lyricBlendMode: blend, fontSize: 40 },
        }),
      );
      const store = mountStore();
      expect(store.player).not.toHaveProperty("playerBgBeat");
      expect(store.player.playerBgType).toBe("fluid");
      expect(store.preset).not.toHaveProperty("hideVipTag");
      expect(store.preset.hideQualityTag).toBe(true);
      expect(store.lyric).not.toHaveProperty("lyricBlendMode");
      expect(store.lyric.fontSize).toBe(40);
      store.lyric.fontSize = 42;
      await nextTick();
      const saved = localStorage.getItem("settings")!;
      for (const key of ["playerBgBeat", "hideVipTag", "lyricBlendMode"])
        expect(saved).not.toContain(key);
    },
  );
});

describe("Now Playing genre visibility", () => {
  it("replaces the playback source switch with a default-on genre setting", () => {
    const controls = appearanceCategory.sections?.flatMap((section) => section.items) ?? [];
    expect(controls.some((item) => item.key === "showPlaybackSource")).toBe(false);
    expect(controls.find((item) => item.key === "showGenre")).toMatchObject({
      type: "switch",
      defaultValue: true,
      binding: { store: "settings", path: "player.showGenre" },
    });
    expect(mountStore().player.showGenre).toBe(true);
  });

  it("starts enabled on upgrade, remembers hiding genres and resets to enabled", async () => {
    localStorage.setItem("settings", JSON.stringify({ player: { showPlaybackSource: false } }));
    const store = mountStore();
    expect(store.player).not.toHaveProperty("showPlaybackSource");
    expect(store.player.showGenre).toBe(true);
    store.player.showGenre = false;
    await nextTick();
    const restored = mountStore();
    expect(restored.player.showGenre).toBe(false);
    expect(restored.preset.ignoreMusicGenre).toBe(true);
    restored.$reset();
    expect(restored.player.showGenre).toBe(true);
  });
});

describe("Miscellaneous genre preference", () => {
  it("starts enabled and is discoverable as a default-on settings switch", () => {
    const store = mountStore();
    expect(store.preset.ignoreMusicGenre).toBe(true);
    expect(en.settings.section.preset).toBe("Miscellaneous");
    const control = otherCategory.sections
      ?.flatMap((section) => section.items ?? [])
      .find((item) => item.key === "ignoreMusicGenre");
    expect(control).toMatchObject({
      type: "switch",
      defaultValue: true,
      binding: { store: "settings", path: "preset.ignoreMusicGenre" },
    });
  });
  it("defaults existing profiles to enabled and permanently remembers an explicit opt-out", async () => {
    localStorage.setItem("settings", JSON.stringify({ preset: { hideQualityTag: true } }));
    const store = mountStore();
    expect(store.preset.ignoreMusicGenre).toBe(true);
    store.preset.ignoreMusicGenre = false;
    await nextTick();
    expect(mountStore().preset.ignoreMusicGenre).toBe(false);
  });
});
