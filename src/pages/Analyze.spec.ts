import { flushPromises, mount } from "@vue/test-utils";
import { createI18n } from "vue-i18n";
import { reactive } from "vue";
import { beforeEach, expect, it, vi } from "vitest";
import type { AudioAnalysis } from "@shared/types/analysis";
import * as player from "@/core/player";
import en from "@/i18n/locales/en-US.json";
import zh from "@/i18n/locales/zh-CN.json";
import { analysisTrack } from "@/services/analysisSelection";
import SButton from "@/components/ui/SButton.vue";
import SCard from "@/components/ui/SCard.vue";
import STabs from "@/components/ui/STabs.vue";
import STag from "@/components/ui/STag.vue";
import Analyze from "./Analyze.vue";

vi.mock("@/stores/library", () => ({ useLibraryStore: () => ({ tracks: [] }) }));
const media = reactive({ track: { id: "other" } });
const status = reactive({ isPlaying: true });
const settings = reactive({
  appearance: { layoutMode: "docked" },
  preset: { hideExplicitTag: false },
});
vi.mock("@/stores/media", () => ({ useMediaStore: () => media }));
vi.mock("@/stores/status", () => ({ useStatusStore: () => status }));
vi.mock("@/stores/settings", () => ({ useSettingsStore: () => settings }));
vi.mock("@/core/player", () => ({ __v_isRef: false, playNow: vi.fn(), togglePlay: vi.fn() }));

const iconStubs = {
  SLoading: true,
  IconLucideMusic2: true,
  IconLucidePlay: true,
  IconLucidePause: true,
  IconLucideShieldCheck: true,
  IconLucideFileAudio: true,
  IconLucideTriangleAlert: true,
  IconLucideTrendingUp: true,
  IconLucideSpeaker: true,
  IconLucideSlidersHorizontal: true,
  IconLucideAudioLines: true,
  IconLucideMinus: true,
  IconLucidePlus: true,
  IconSpExplicit: { template: "<svg data-explicit-badge />" },
};

const components = { SButton, SCard, STabs, STag };

/** Build a complete analysis payload with defaults for tests. */
function makeAnalysis(overrides: Partial<AudioAnalysis> = {}): AudioAnalysis {
  return {
    codec: "flac",
    verdict: "genuine",
    verdictConfidence: 85,
    sampleRate: 48000,
    channels: 2,
    bitDepth: 24,
    bitRate: 1_500_000,
    durationMs: 120_000,
    cutoffHz: 22_000,
    sectionsJudged: 3,
    sectionsAgreeing: 3,
    peakDb: -0.1,
    rmsDb: -11.6,
    crestDb: 11.5,
    clippedSamples: 0,
    lufs: -8.6,
    truePeakDbtp: -0.07,
    drTt: 6.2,
    effectiveBitDepth: 16,
    bitDepthBasis: "zeroPadded",
    channelStats: [
      { peakDb: -0.1, rmsDb: -11.5 },
      { peakDb: -0.1, rmsDb: -11.6 },
    ],
    dcOffsets: [-0.000314, -0.000314],
    correlation: 0.53,
    balanceDb: 0.1,
    timeline: {
      loudness: [-12.0, -4.6, -9.8],
      peakDb: [-2.0, -0.1, -1.2],
      clips: [0, 0, 2],
    },
    columns: 1,
    bins: 1,
    spectrogram: new Uint8Array([100]),
    ...overrides,
  };
}

beforeEach(() => {
  settings.preset.hideExplicitTag = false;
  media.track.id = "other";
  status.isPlaying = true;
});

it("plays the analyzed song from its cover and toggles it without reloading", async () => {
  analysisTrack.value = {
    id: "song",
    title: "Mix",
    source: "local",
    cover: "cover.jpg",
    artists: [],
    duration: 1000,
  };
  const analyze = vi.fn().mockRejectedValue(new Error("Analysis failed"));
  vi.stubGlobal("api", { analysis: { analyze } });
  const wrapper = mount(Analyze, {
    global: {
      plugins: [createI18n({ legacy: false, locale: "en-US", messages: { "en-US": en } })],
      components,
      stubs: iconStubs,
    },
  });
  try {
    const cover = wrapper.get(".track-meta button");
    expect(cover.get("img").attributes("src")).toBe("cover.jpg");
    expect(cover.attributes("aria-label")).toBe("Play Mix");
    await cover.trigger("click");
    expect(player.playNow).toHaveBeenCalledWith(analysisTrack.value);
    media.track.id = "song";
    await wrapper.vm.$nextTick();
    expect(cover.attributes("aria-label")).toBe("Pause Mix");
    await cover.trigger("click");
    status.isPlaying = false;
    await wrapper.vm.$nextTick();
    expect(cover.attributes("aria-label")).toBe("Play Mix");
    await cover.trigger("click");
    expect(player.togglePlay).toHaveBeenCalledTimes(2);
    expect(player.playNow).toHaveBeenCalledOnce();
    expect(analyze).toHaveBeenCalledOnce();
  } finally {
    wrapper.unmount();
    analysisTrack.value = null;
    vi.unstubAllGlobals();
  }
});

it("renders the explicit badge after the title unless hidden in settings", async () => {
  analysisTrack.value = {
    id: "explicit-song",
    title: "Parental Track",
    explicit: true,
    source: "local",
    artists: [],
    duration: 1000,
  };
  vi.stubGlobal("api", { analysis: { analyze: vi.fn().mockResolvedValue(makeAnalysis()) } });
  const wrapper = mount(Analyze, {
    global: {
      plugins: [createI18n({ legacy: false, locale: "en-US", messages: { "en-US": en } })],
      components,
      stubs: iconStubs,
    },
  });
  try {
    await flushPromises();
    const title = wrapper.get(".track-meta h2");
    expect(title.text()).toBe("Parental Track");
    expect(title.element.nextElementSibling?.hasAttribute("data-explicit-badge")).toBe(true);
    expect(wrapper.get("[data-explicit-badge]").attributes("aria-label")).toBe(
      en.songList.explicitTagLabel,
    );
    settings.preset.hideExplicitTag = true;
    await wrapper.vm.$nextTick();
    expect(wrapper.find("[data-explicit-badge]").exists()).toBe(false);
  } finally {
    wrapper.unmount();
    analysisTrack.value = null;
    vi.unstubAllGlobals();
  }
});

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
    const analyze = vi.fn().mockResolvedValue(
      makeAnalysis({
        codec,
        verdict: "dolbyAtmos",
        verdictConfidence: 99,
        channels: 6,
        cutoffHz: 16000,
        sectionsJudged: 3,
        sectionsAgreeing: 2,
        peakDb: -1,
        rmsDb: -12,
        crestDb: 11,
        channelStats: Array.from({ length: 6 }, () => ({ peakDb: -3.2, rmsDb: -21.4 })),
        dcOffsets: Array.from({ length: 6 }, () => 0),
      }),
    );
    vi.stubGlobal("api", { analysis: { analyze } });
    const wrapper = mount(Analyze, {
      global: {
        plugins: [createI18n({ legacy: false, locale, messages: { "en-US": en, "zh-CN": zh } })],
        components,
        stubs: iconStubs,
      },
    });
    try {
      await flushPromises();
      const cover = wrapper.get(".track-meta button");
      expect(cover.find("img").exists()).toBe(false);
      expect(cover.attributes("aria-label")).toBe(
        copy.songList.playTrack.replace("{title}", "Mix"),
      );
      const card = wrapper.get(".verdict-card");
      expect(card.get("h2").text()).toBe(copy.analysis.verdicts.dolbyAtmos);
      expect(card.get("p").text()).toContain(format);
      expect(card.text()).toContain(copy.analysis.observedEdge);
      expect(card.text()).toContain("16 kHz");
      expect(card.text()).toContain("2/3");
      expect(card.text()).toContain(copy.analysis.evidenceLevels.strong);
      expect(wrapper.get(".summary-stats").text()).toContain("11.00");
      expect(wrapper.get(".summary-stats").text()).toContain("LUFS");
      expect(wrapper.get(".summary-stats").text()).toContain("dBTP");

      const tabs = wrapper.findAll('[role="tab"]');
      await tabs.find((tab) => tab.text() === copy.analysis.tabs.spectrogram)!.trigger("click");
      expect(wrapper.get("canvas").attributes("aria-label")).toBe(copy.analysis.spectrogram);
    } finally {
      wrapper.unmount();
      analysisTrack.value = null;
      vi.unstubAllGlobals();
    }
  },
);

it("renders Levels and Channels tabs for surround tracks with speaker labels and scrubbing", async () => {
  analysisTrack.value = {
    id: "surround",
    title: "Atmos Mix",
    source: "local",
    artists: [],
    duration: 120_000,
  };
  const analyze = vi.fn().mockResolvedValue(
    makeAnalysis({
      channels: 6,
      channelStats: [
        { peakDb: -3.2, rmsDb: -21.4 },
        { peakDb: -3.5, rmsDb: -21.3 },
        { peakDb: -89.6, rmsDb: -114.9 },
        { peakDb: -37.7, rmsDb: -56.8 },
        { peakDb: -9.1, rmsDb: -30.6 },
        { peakDb: -9.7, rmsDb: -30.4 },
      ],
      dcOffsets: [0, 0, 0, 0, 0, 0],
      correlation: 0.61,
      balanceDb: -0.1,
    }),
  );
  vi.stubGlobal("api", { analysis: { analyze } });
  const wrapper = mount(Analyze, {
    global: {
      plugins: [createI18n({ legacy: false, locale: "en-US", messages: { "en-US": en } })],
      components,
      stubs: iconStubs,
    },
  });
  try {
    await flushPromises();
    const tabs = wrapper.findAll('[role="tab"]');
    expect(tabs.map((tab) => tab.text())).toEqual([
      "Overview",
      "Levels",
      "Channels",
      "Spectrogram",
    ]);

    await tabs[1].trigger("click");
    const levels = wrapper.get("[data-levels-panel]");
    expect(levels.text()).toContain("\u22128.6");
    expect(levels.text()).toContain("DR6");
    expect(levels.text()).toContain("16-bit data in 24-bit file");
    expect(levels.text()).toContain("Loudest part");
    expect(levels.text()).toContain("\u22124.6 LUFS");
    const slider = levels.get('[role="slider"]');
    await slider.trigger("keydown", { key: "ArrowRight" });
    expect(levels.text()).toContain("2 clipped");

    await tabs[2].trigger("click");
    const channels = wrapper.get("[data-channels-panel]");
    for (const code of ["L", "R", "C", "LFE", "Ls", "Rs"]) {
      expect(channels.text()).toContain(code);
    }
    expect(channels.text()).toContain("Normal width");
    expect(channels.text()).toContain("+0.61");
    expect(channels.text()).toContain("0.1 dB right");
    expect(channels.text()).toContain("Ch 6");
  } finally {
    wrapper.unmount();
    analysisTrack.value = null;
    vi.unstubAllGlobals();
  }
});

it("hides the Channels tab for mono audio and keeps DC offset under Levels", async () => {
  analysisTrack.value = {
    id: "mono",
    title: "Mono Track",
    source: "local",
    artists: [],
    duration: 1000,
  };
  const analyze = vi.fn().mockResolvedValue(
    makeAnalysis({
      channels: 1,
      channelStats: [{ peakDb: -2.0, rmsDb: -14.0 }],
      dcOffsets: [0.008],
      correlation: undefined,
      balanceDb: undefined,
    }),
  );
  vi.stubGlobal("api", { analysis: { analyze } });
  const wrapper = mount(Analyze, {
    global: {
      plugins: [createI18n({ legacy: false, locale: "en-US", messages: { "en-US": en } })],
      components,
      stubs: iconStubs,
    },
  });
  try {
    await flushPromises();
    const tabs = wrapper.findAll('[role="tab"]');
    expect(tabs.map((tab) => tab.text())).toEqual(["Overview", "Levels", "Spectrogram"]);

    await tabs[1].trigger("click");
    const stereo = wrapper.get("[data-stereo-card]");
    expect(stereo.text()).toContain("DC offset");
    expect(stereo.text()).toContain("+0.8000%");
    expect(stereo.text()).toContain("high-pass filter");
  } finally {
    wrapper.unmount();
    analysisTrack.value = null;
    vi.unstubAllGlobals();
  }
});
