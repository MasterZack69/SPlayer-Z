import { flushPromises, mount } from "@vue/test-utils";
import { createI18n } from "vue-i18n";
import { createMemoryHistory, createRouter } from "vue-router";
import { expect, it, vi } from "vitest";
import en from "@/i18n/locales/en-US.json";
import { selectedVerdicts } from "@/services/analysisSelection";
import { verdicts } from "@/services/libraryAnalysis";
import type { Track } from "@shared/types/player";
import { analysisKey } from "@shared/types/analysis";
import Analysis from "./Analysis.vue";

const library = vi.hoisted(() => ({
  initialized: true,
  tracks: [
    { id: "missing", source: "local", path: "missing.flac" },
    { id: "song", source: "local", path: "song.flac" },
  ] as Track[],
}));
vi.mock("@/stores/library", () => ({ useLibraryStore: () => library }));
vi.mock("@/components/list/SongList.vue", () => ({
  default: { name: "SongList", props: ["items", "searchQuery"], template: "<div />" },
}));

it("updates unchecked and failed filters as tracks are analyzed and retried", async () => {
  const verdict = vi
    .fn()
    .mockRejectedValueOnce(new Error("Missing file"))
    .mockResolvedValueOnce("hiRes")
    .mockResolvedValueOnce("hiRes")
    .mockResolvedValue("genuine");
  const restore = vi.fn().mockResolvedValue([[analysisKey(library.tracks[1]), "hiRes"]]);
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
    expect(wrapper.text()).toContain("Lossless: (1)");
    expect(wrapper.text()).not.toContain("Hi-Res");
    expect(verdict).not.toHaveBeenCalled();
    const buttons = wrapper.findAll("button");
    const list = wrapper.getComponent({ name: "SongList" });
    const unchecked = buttons.find((button) => button.text() === "Unchecked: (1)")!;
    await unchecked.trigger("click");
    expect(list.props("searchQuery")).toBe("Night");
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
    await buttons.find((button) => button.text() === "Lossless: (1)")!.trigger("click");
    expect(list.props("items")).toEqual(library.tracks);
    await buttons[0].trigger("click");
    await flushPromises();
    expect(failed.text()).toBe("Failed: (0)");
    expect(wrapper.text()).toContain("Lossless: (2)");
    expect(list.props("items")).toEqual(library.tracks);
    expect(verdict).toHaveBeenCalledTimes(4);
  } finally {
    wrapper.unmount();
    selectedVerdicts.clear();
    verdicts.clear();
    vi.unstubAllGlobals();
  }
});
