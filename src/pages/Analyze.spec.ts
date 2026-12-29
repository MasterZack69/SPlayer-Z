import { flushPromises, mount } from "@vue/test-utils";
import { createI18n } from "vue-i18n";
import { reactive } from "vue";
import { beforeEach, expect, it, vi } from "vitest";
import type { AudioAnalysis, ChannelLevel } from "@shared/types/analysis";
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
  IconLucideStar: true,
  IconLucideGauge: true,
  IconLucideHourglass: true,
  IconSpExplicit: { template: "<svg data-explicit-badge />" },
};

const components = { SButton, SCard, STabs, STag };

/** Build a channel stats fixture matching Specty's per-channel readings. */
function makeChannel(overrides: Partial<ChannelLevel> = {}): ChannelLevel {
  return {
    peakDb: -0.1,
    rmsDb: -9.3,
    peakAtSec: 17,
    truePeakDbtp: -0.1,
    truePeakAtSec: 89,
    overs: 0,
    clippedRuns: 0,
    dr: 4.3,
    ...overrides,
  };
}

/** Build a complete analysis payload with defaults for tests. */
function makeAnalysis(overrides: Partial<AudioAnalysis> = {}): AudioAnalysis {
  return {
    codec: "flac",
    verdict: "genuine",
    verdictConfidence: 85,
    sampleRate: 48000,
    channels: 2,
    bitDepth: 24,
    bitRate: 1_820_000,
    durationMs: 123_000,
    framesPerChannel: 5_900_000,
    encoder: "Lavf59.27.100",
    cutoffHz: 22_000,
    sectionsJudged: 3,
    sectionsAgreeing: 3,
    peakDb: -0.1,
    rmsDb: -11.6,
    crestDb: 11.5,
    clippedSamples: 0,
    lufs: -6.4,
    loudnessDetails: {
      range: 12.7,
      maxMomentary: -3.3,
      maxMomentaryAtSec: 84,
      maxShortTerm: -4.0,
      maxShortTermAtSec: 83,
    },
    truePeakDbtp: -0.1,
    drTt: 4.3,
    effectiveBitDepth: 16,
    bitDepthBasis: "zeroPadded",
    channelStats: [
      makeChannel({ peakDb: -0.1, rmsDb: -9.3, truePeakAtSec: 89 }),
      makeChannel({ peakDb: -0.1, rmsDb: -9.4, truePeakAtSec: 55 }),
    ],
    dcOffsets: [-0.000725, -0.000866],
    correlation: 0.55,
    balanceDb: 0.1,
    stereo: {
      sideToMidDb: -5.4,
      outOfPhaseSeconds: 0,
      highSideToMidDb: -4.9,
    },
    silence: {
      leadingSec: 0,
      trailingSec: 0.8,
      gaps: 0,
      gapsSec: 0,
    },
    music: {
      bpm: 115,
      pitchClass: 0,
      minor: true,
    },
    timeline: {
      loudness: [-12.0, -4.6, -9.8],
      peakDb: [-2.0, -0.1, -1.2],
      clips: [0, 0, 2],
    },
    columns: 2,
    bins: 4,
    spectrogram: new Uint8Array([10, 120, 80, 40, 20, 140, 90, 50]),
    spectrumAvg: new Float32Array([-110, -24, -18, -32]),
    spectrumPeak: new Float32Array([-110, -12, -10, -20]),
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

it.each(["genuine", "hiRes"])("uses the lossless explanation for a %s report", async (verdict) => {
  analysisTrack.value = {
    id: "high-rate",
    title: "Studio Mix",
    source: "local",
    artists: [],
    duration: 123_000,
  };
  const report = makeAnalysis({ verdict, sampleRate: 96_000, cutoffHz: undefined });
  vi.stubGlobal("api", { analysis: { analyze: vi.fn().mockResolvedValue(report) } });
  const wrapper = mount(Analyze, {
    global: {
      plugins: [createI18n({ legacy: false, locale: "en-US", messages: { "en-US": en } })],
      components,
      stubs: iconStubs,
    },
  });
  try {
    await flushPromises();
    const card = wrapper.get(".verdict-card");
    expect(card.get("h2").text()).toBe(en.analysis.verdicts.genuine);
    expect(card.get("p").text()).toBe(en.analysis.verdictDetails.genuine);
    expect(wrapper.text()).toContain("96 kHz");
    expect(wrapper.text()).toContain("24-bit");
  } finally {
    wrapper.unmount();
    analysisTrack.value = null;
    vi.unstubAllGlobals();
  }
});

it("shows mastering score, tempo and key, encoder, and samples on Overview", async () => {
  analysisTrack.value = {
    id: "overview-track",
    title: "Studio Mix",
    source: "local",
    artists: [],
    duration: 123_000,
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
    const mastering = wrapper.get("[data-mastering-card]");
    expect(mastering.text()).toContain("41/100");
    expect(mastering.text()).toContain("0/50");
    expect(mastering.text()).toContain("16/25");
    expect(mastering.text()).toContain("25/25");

    const music = wrapper.get("[data-music-card]");
    expect(music.text()).toContain("115");
    expect(music.text()).toContain("C minor");

    const overview = wrapper.get("[data-overview-panel]");
    expect(overview.text()).toContain("Lavf59.27.100");
    expect(overview.text()).toContain("5.9M");
  } finally {
    wrapper.unmount();
    analysisTrack.value = null;
    vi.unstubAllGlobals();
  }
});

it("shows a dash for key when only BPM is detected", async () => {
  analysisTrack.value = {
    id: "bpm-only",
    title: "Percussion",
    source: "local",
    artists: [],
    duration: 60_000,
  };
  vi.stubGlobal("api", {
    analysis: {
      analyze: vi.fn().mockResolvedValue(
        makeAnalysis({
          music: { bpm: 142, pitchClass: undefined, minor: false },
        }),
      ),
    },
  });
  const wrapper = mount(Analyze, {
    global: {
      plugins: [createI18n({ legacy: false, locale: "en-US", messages: { "en-US": en } })],
      components,
      stubs: iconStubs,
    },
  });
  try {
    await flushPromises();
    const music = wrapper.get("[data-music-card]");
    expect(music.text()).toContain("142");
    expect(music.text()).toContain("Key");
    expect(music.text()).toContain("—");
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
  "shows the %s Atmos verdict and spectrum curve",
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
        channelStats: Array.from({ length: 6 }, () => makeChannel({ peakDb: -3.2, rmsDb: -21.4 })),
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
      expect(wrapper.get("[data-spectrum-card]").text()).toContain(copy.analysis.spectrum.average);
      expect(wrapper.get("[data-spectrum-card]").text()).toContain("16.0 kHz");
      expect(wrapper.find("[data-tonal-balance-card]").exists()).toBe(false);
    } finally {
      wrapper.unmount();
      analysisTrack.value = null;
      vi.unstubAllGlobals();
    }
  },
);

it("renders extended Levels and Channels readings for surround tracks", async () => {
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
      lufs: -8.6,
      drTt: 6.2,
      channelStats: [
        makeChannel({ peakDb: -3.2, rmsDb: -21.4, truePeakDbtp: -0.1, truePeakAtSec: 89 }),
        makeChannel({ peakDb: -3.5, rmsDb: -21.3, truePeakDbtp: -0.1, truePeakAtSec: 55 }),
        makeChannel({ peakDb: -89.6, rmsDb: -114.9 }),
        makeChannel({ peakDb: -37.7, rmsDb: -56.8 }),
        makeChannel({ peakDb: -9.1, rmsDb: -30.6 }),
        makeChannel({ peakDb: -9.7, rmsDb: -30.4 }),
      ],
      dcOffsets: [0, 0, 0, 0, 0, 0],
      correlation: 0.61,
      balanceDb: -0.1,
      stereo: { sideToMidDb: -5.4, highSideToMidDb: -4.9, outOfPhaseSeconds: 2 },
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
    expect(wrapper.getComponent(STabs).props("animated")).toBe(true);

    await tabs[1].trigger("click");
    const levels = wrapper.get("[data-levels-panel]");
    expect(levels.text()).toContain("\u22128.6");
    expect(levels.text()).toContain("DR6");
    expect(levels.text()).toContain("16-bit data in 24-bit file");
    expect(levels.text()).toContain("Loudest part");
    expect(levels.text()).toContain("\u22124.6 LUFS");
    const detail = wrapper.get("[data-loudness-detail]");
    expect(detail.text()).toContain("12.7 LU");
    expect(detail.text()).toContain("at 1:24");
    expect(detail.text()).toContain("ReplayGain to \u221218 LUFS");
    const silence = wrapper.get("[data-silence-card]");
    expect(silence.text()).toContain("0.8 s");

    const slider = levels.get('[role="slider"]');
    await slider.trigger("keydown", { key: "ArrowRight" });
    expect(levels.text()).toContain("2 clipped");

    await tabs[2].trigger("click");
    const channels = wrapper.get("[data-channels-panel]");
    for (const code of ["L", "R", "C", "LFE", "Ls", "Rs"]) {
      expect(channels.text()).toContain(code);
    }
    expect(channels.text()).toContain("at 1:29");
    expect(channels.text()).toContain("at 0:17");
    expect(channels.text()).toContain("Overs");
    expect(channels.text()).toContain("Clipped");
    expect(channels.find('[title="Inter-sample overs"]').exists()).toBe(true);
    expect(channels.find('[title="Clipped stretches"]').exists()).toBe(true);
    expect(channels.text()).toContain("Normal width");
    expect(channels.text()).toContain("+0.61");
    expect(channels.text()).toContain("0.1 dB right");
    expect(channels.text()).toContain("\u22125.4 dB");
    expect(channels.text()).toContain("\u22124.9 dB");
    expect(channels.text()).toContain("2 s");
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
      channelStats: [makeChannel({ peakDb: -2.0, rmsDb: -14.0 })],
      dcOffsets: [0.008],
      correlation: undefined,
      balanceDb: undefined,
      stereo: undefined,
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

it("flags fake stereo when side-to-mid energy is below -60 dB", async () => {
  analysisTrack.value = {
    id: "fake",
    title: "Dual Mono",
    source: "local",
    artists: [],
    duration: 1000,
  };
  const analyze = vi.fn().mockResolvedValue(
    makeAnalysis({
      correlation: 1.0,
      stereo: { sideToMidDb: -120, outOfPhaseSeconds: 0 },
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
    await wrapper.findAll('[role="tab"]')[2].trigger("click");
    expect(wrapper.get("[data-stereo-card]").text()).toContain("fake stereo");
  } finally {
    wrapper.unmount();
    analysisTrack.value = null;
    vi.unstubAllGlobals();
  }
});
