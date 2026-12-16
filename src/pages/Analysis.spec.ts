import { flushPromises, mount } from "@vue/test-utils";
import { createI18n } from "vue-i18n";
import { createMemoryHistory, createRouter } from "vue-router";
import { expect, it, vi } from "vitest";
import en from "@/i18n/locales/en-US.json";
import { selectedVerdicts } from "@/services/analysisSelection";
import { verdicts } from "@/services/libraryAnalysis";
import type { Track } from "@shared/types/player";
import Analysis from "./Analysis.vue";

const library = vi.hoisted(() => ({
  initialized: true,
  tracks: [
    { source: "local", path: "missing.flac" },
    { source: "local", path: "song.flac" },
  ] as Track[],
}));
vi.mock("@/stores/library", () => ({ useLibraryStore: () => library }));
vi.mock("@/components/list/SongList.vue", () => ({
  default: { name: "SongList", props: ["items"], template: "<div />" },
}));

it("filters failed tracks alongside verdicts and clears failures on a successful retry", async () => {
  const verdict = vi
    .fn()
    .mockRejectedValueOnce(new Error("Missing file"))
    .mockResolvedValue("genuine");
  vi.stubGlobal("api", { analysis: { verdict } });
  const wrapper = mount(Analysis, {
    global: {
      plugins: [
        createI18n({ legacy: false, locale: "en-US", messages: { "en-US": en } }),
        createRouter({ history: createMemoryHistory(), routes: [{ path: "/", component: {} }] }),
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
    const buttons = wrapper.findAll("button");
    const list = wrapper.getComponent({ name: "SongList" });
    await buttons[0].trigger("click");
    await flushPromises();
    const failed = buttons.find((button) => button.text() === "Failed: (1)")!;
    await failed.trigger("click");
    expect(list.props("items")).toEqual([library.tracks[0]]);
    await buttons.find((button) => button.text() === "Lossless: (1)")!.trigger("click");
    expect(list.props("items")).toEqual(library.tracks);
    await buttons[0].trigger("click");
    await flushPromises();
    expect(failed.text()).toBe("Failed: (0)");
    expect(wrapper.text()).toContain("Lossless: (2)");
    expect(verdict).toHaveBeenCalledTimes(4);
  } finally {
    wrapper.unmount();
    selectedVerdicts.clear();
    verdicts.clear();
    vi.unstubAllGlobals();
  }
});
