import { flushPromises, mount } from "@vue/test-utils";
import { createI18n } from "vue-i18n";
import { expect, it, vi } from "vitest";
import en from "@/i18n/locales/en-US.json";
import zh from "@/i18n/locales/zh-CN.json";
import { analysisTrack } from "@/services/analysisSelection";
import Analyze from "./Analyze.vue";

vi.mock("@/stores/library", () => ({ useLibraryStore: () => ({ tracks: [] }) }));

it.each([
  ["en-US", en, "truehd", en.quality.dolbyTrueHd],
  ["zh-CN", zh, "eac3", zh.quality.dolbyDigitalPlus],
] as const)(
  "shows the %s Atmos verdict with measured evidence and the correct carrier",
  async (locale, copy, codec, format) => {
    analysisTrack.value = {
      id: "song",
      title: "Mix",
      source: "local",
      artists: [],
      duration: 1000,
    };
    const analyze = vi.fn().mockResolvedValue({
      codec,
      verdict: "dolbyAtmos",
      verdictConfidence: 99,
      sampleRate: 48000,
      channels: 6,
      durationMs: 1000,
      cutoffHz: 16000,
      sectionsJudged: 3,
      sectionsAgreeing: 2,
      peakDb: -1,
      rmsDb: -12,
      crestDb: 11,
      clippedSamples: 0,
      columns: 1,
      bins: 1,
      spectrogram: new Uint8Array([100]),
    });
    vi.stubGlobal("api", { analysis: { analyze } });
    const wrapper = mount(Analyze, {
      global: {
        plugins: [createI18n({ legacy: false, locale, messages: { "en-US": en, "zh-CN": zh } })],
        stubs: { IconLucideMusic2: true },
      },
    });
    try {
      await flushPromises();
      const card = wrapper.get(".verdict-card");
      expect(card.get("h2").text()).toBe(copy.analysis.verdicts.dolbyAtmos);
      expect(card.get("p").text()).toContain(format);
      expect(card.text()).toContain(copy.analysis.observedEdge);
      expect(card.text()).toContain("16 kHz");
      expect(card.text()).toContain("2/3");
      expect(card.text()).toContain(copy.analysis.evidenceLevels.strong);
      expect(wrapper.get(".metrics").text()).toContain("-1.0 dBFS");
      expect(wrapper.get("canvas").attributes("aria-label")).toBe(copy.analysis.spectrogram);
    } finally {
      wrapper.unmount();
      analysisTrack.value = null;
      vi.unstubAllGlobals();
    }
  },
);
