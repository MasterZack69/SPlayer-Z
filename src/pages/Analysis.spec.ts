import { flushPromises, mount } from "@vue/test-utils";
import { createI18n } from "vue-i18n";
import { createMemoryHistory, createRouter } from "vue-router";
import { expect, it, vi } from "vitest";
import en from "@/i18n/locales/en-US.json";
import zh from "@/i18n/locales/zh-CN.json";
import FileCacheManager from "@/components/settings/custom/FileCacheManager.vue";
import { dialog } from "@/composables/useDialog";
import { analysisTrack, selectedVerdicts } from "@/services/analysisSelection";
import { analysisSummaries } from "@/services/libraryAnalysis";
import type { Track } from "@shared/types/player";
import { analysisKey, type AnalysisSummary } from "@shared/types/analysis";
import Analysis from "./Analysis.vue";

const library = vi.hoisted(() => ({
  initialized: true,
  tracks: [
    { id: "missing", source: "local", path: "missing.flac" },
    { id: "song", source: "local", path: "song.flac" },
  ] as Track[],
}));
vi.mock("@/stores/library", () => ({ useLibraryStore: () => library }));
vi.mock("@/core/player", () => ({ playFrom: vi.fn() }));
vi.mock("@/components/list/SongList.vue", () => ({
  default: {
    name: "SongList",
    props: {
      items: Array,
      searchQuery: String,
      playbackContext: Object,
      enableSort: Boolean,
      sortKey: String,
    },
    template: '<div><slot v-for="track in items" name="verdict" :track="track" /></div>',
  },
}));

it.each(["analysis", "all"])(
  "resets the open list after clearing %s in Settings",
  async (action) => {
    const pending = Promise.withResolvers<[string, AnalysisSummary][]>();
    const cache = {
      getStats: vi
        .fn()
        .mockResolvedValueOnce([
          { id: "analysis", kind: "file", path: "/analysis", size: 0, hasResults: true },
        ])
        .mockResolvedValue([
          { id: "analysis", kind: "file", path: "/analysis", size: 0, hasResults: false },
        ]),
      getDir: async () => "/cache",
      clear: vi.fn(),
      clearAllByKind: vi.fn(),
    };
    vi.stubGlobal("api", { cache, analysis: { restore: () => pending.promise } });
    const confirm = vi
      .spyOn(dialog, "confirm")
      .mockResolvedValueOnce(false)
      .mockResolvedValue(true);
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: "/analysis", name: "analysis", component: Analysis }],
    });
    await router.push("/analysis");
    const wrapper = mount(
      {
        components: { Analysis, FileCacheManager },
        template: "<Analysis /><FileCacheManager />",
      },
      {
        global: {
          plugins: [
            createI18n({ legacy: false, locale: "en-US", messages: { "en-US": en } }),
            router,
          ],
          stubs: {
            SButton: { template: "<button><slot /></button>" },
            SDivider: true,
            IconLucideX: true,
          },
        },
      },
    );
    try {
      await flushPromises();
      const button =
        action === "analysis"
          ? wrapper.get('button[title="Clear"]')
          : wrapper.findAll("button").find((item) => item.text() === "Clear All")!;
      expect(button.attributes("disabled")).toBeUndefined();
      analysisTrack.value = library.tracks[0];
      analysisSummaries.set(analysisKey(library.tracks[0]), { verdict: "failed" });
      selectedVerdicts.add("failed");
      await button.trigger("click");
      await flushPromises();
      expect(confirm).toHaveBeenCalled();
      expect(cache.clear).not.toHaveBeenCalled();
      expect(cache.clearAllByKind).not.toHaveBeenCalled();
      expect(wrapper.text()).toContain("Failed: (1)");
      await button.trigger("click");
      await flushPromises();
      if (action === "analysis") expect(cache.clear).toHaveBeenCalledWith("analysis");
      else expect(cache.clearAllByKind).toHaveBeenCalledWith("file");
      pending.resolve([[analysisKey(library.tracks[1]), { verdict: "genuine" }]]);
      await flushPromises();
      expect(analysisTrack.value).toBeNull();
      expect(selectedVerdicts.size).toBe(0);
      expect(wrapper.text()).toContain("Failed: (0)");
      expect(wrapper.text()).toContain("Truly Lossless: (0)");
      expect(wrapper.text()).toContain("Unchecked: (2)");
      expect(wrapper.getComponent({ name: "SongList" }).text()).toBe("——");
      expect(button.attributes("disabled")).toBeDefined();
    } finally {
      wrapper.unmount();
      analysisTrack.value = null;
      selectedVerdicts.clear();
      analysisSummaries.clear();
      vi.unstubAllGlobals();
    }
  },
);

it("updates unchecked and failed filters as tracks are analyzed and retried", async () => {
  const verdict = vi
    .fn()
    .mockRejectedValueOnce(new Error("Missing file"))
    .mockResolvedValueOnce({ verdict: "hiRes" })
    .mockResolvedValueOnce({ verdict: "hiRes" })
    .mockResolvedValue({ verdict: "genuine" });
  const restore = vi
    .fn()
    .mockResolvedValue([[analysisKey(library.tracks[1]), { verdict: "hiRes" }]]);
  vi.stubGlobal("api", { analysis: { verdict, restore } });
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/analysis", name: "analysis", component: Analysis }],
  });
  await router.push("/analysis?filter=Night");
  const wrapper = mount(Analysis, {
    global: {
      plugins: [createI18n({ legacy: false, locale: "en-US", messages: { "en-US": en } }), router],
      stubs: {
        SButton: { template: "<button><slot /></button>" },
        IconLucidePlay: true,
        IconLucidePause: true,
        IconLucideX: true,
        SLoading: true,
      },
    },
  });
  try {
    await flushPromises();
    expect(restore).toHaveBeenCalledWith(["missing", "song"]);
    expect(wrapper.text()).toContain("Truly Lossless: (1)");
    expect(wrapper.text()).not.toContain("Hi-Res");
    expect(verdict).not.toHaveBeenCalled();
    const buttons = wrapper.findAll("button");
    const list = wrapper.getComponent({ name: "SongList" });
    expect(list.props()).toMatchObject({ enableSort: true, sortKey: "analysis" });
    expect(list.props("playbackContext")).toEqual({
      originType: "page",
      originId: "analysis",
      originName: en.analysis.libraryTitle,
    });
    const unchecked = buttons.find((button) => button.text() === "Unchecked: (1)")!;
    await unchecked.trigger("click");
    expect(list.props("searchQuery")).toBe("Night");
    expect(list.text()).toBe("—");
    await router.replace({ query: {} });
    expect(list.props("searchQuery")).toBe("");
    expect(list.props("items")).toEqual([library.tracks[0]]);
    await buttons[0].trigger("click");
    await flushPromises();
    expect(unchecked.text()).toBe("Unchecked: (0)");
    expect(list.props("items")).toEqual([]);
    await unchecked.trigger("click");
    const failed = buttons.find((button) => button.text() === "Failed: (1)")!;
    await failed.trigger("click");
    expect(list.props("items")).toEqual([library.tracks[0]]);
    await buttons.find((button) => button.text() === "Truly Lossless: (1)")!.trigger("click");
    expect(list.props("items")).toEqual(library.tracks);
    await buttons[0].trigger("click");
    await flushPromises();
    expect(failed.text()).toBe("Failed: (0)");
    expect(wrapper.text()).toContain("Truly Lossless: (2)");
    expect(list.props("items")).toEqual(library.tracks);
    expect(verdict).toHaveBeenCalledTimes(4);
  } finally {
    wrapper.unmount();
    selectedVerdicts.clear();
    analysisSummaries.clear();
    vi.unstubAllGlobals();
  }
});

it.each([
  ["en-US", en.analysis],
  ["zh-CN", zh.analysis],
] as const)("keeps Atmos separate from ordinary lossy tracks in %s", async (locale, copy) => {
  const [atmos, ordinary] = library.tracks;
  const verdict = vi.fn(async (track: Track) => ({
    verdict: track.id === atmos.id ? "dolbyAtmos" : "lossyCodec",
  }));
  const restore = vi.fn().mockResolvedValue([[analysisKey(atmos), { verdict: "dolbyAtmos" }]]);
  vi.stubGlobal("api", { analysis: { verdict, restore } });
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/analysis", name: "analysis", component: Analysis }],
  });
  await router.push("/analysis");
  const wrapper = mount(Analysis, {
    global: {
      plugins: [
        createI18n({ legacy: false, locale, messages: { "en-US": en, "zh-CN": zh } }),
        router,
      ],
      stubs: {
        SButton: { template: "<button><slot /></button>" },
        IconLucidePlay: true,
        IconLucidePause: true,
        IconLucideX: true,
        SLoading: true,
      },
    },
  });
  try {
    await flushPromises();
    const buttons = wrapper.findAll("button");
    const filter = buttons.find((b) => b.text() === `${copy.verdicts.dolbyAtmos}: (1)`)!;
    const list = wrapper.getComponent({ name: "SongList" });
    expect(wrapper.find("button[aria-pressed][title]").exists()).toBe(false);
    await filter.trigger("click");
    expect(filter.attributes("aria-pressed")).toBe("true");
    expect(list.props("items")).toEqual([atmos]);
    await buttons[0].trigger("click");
    await flushPromises();
    expect(verdict).toHaveBeenCalledTimes(2);
    expect(list.props("items")).toEqual([atmos]);
    const lossy = buttons.find((b) => b.text() === `${copy.verdicts.lossyCodec}: (1)`)!;
    await lossy.trigger("click");
    expect(list.props("items")).toEqual([atmos, ordinary]);
    await filter.trigger("click");
    expect(list.props("items")).toEqual([ordinary]);
  } finally {
    wrapper.unmount();
    selectedVerdicts.clear();
    analysisSummaries.clear();
    vi.unstubAllGlobals();
  }
});
