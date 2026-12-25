import { mount } from "@vue/test-utils";
import { createI18n } from "vue-i18n";
import { describe, expect, it } from "vitest";
import type { LibraryStats } from "@shared/types/stats";
import en from "@/i18n/locales/en-US.json";
import zh from "@/i18n/locales/zh-CN.json";
import StatsAudioFormats from "./StatsAudioFormats.vue";
import StatsDonutChart from "./StatsDonutChart.vue";

const library: LibraryStats = {
  trackCount: 100,
  albumCount: 1,
  artistCount: 1,
  genreCount: 1,
  totalDurationMs: 0,
  totalFileSize: 0,
  codecs: [
    { codec: "flac", count: 70 },
    { codec: "alac", count: 15 },
    { codec: "aac", count: 6 },
    { codec: "mp3", count: 5 },
    { codec: "eac3", count: 3 },
    { codec: "truehd", count: 1 },
  ],
};

describe("Audio Formats", () => {
  it("lists EAC3 and TrueHD separately and counts TrueHD as lossless", async () => {
    const i18n = createI18n({
      legacy: false,
      locale: "en-US",
      messages: { "en-US": en, "zh-CN": zh },
    });
    const wrapper = mount(StatsAudioFormats, {
      props: { stats: library, loading: false },
      global: {
        plugins: [i18n],
        stubs: { SCard: { template: "<section><slot /></section>" } },
      },
    });

    expect(wrapper.text()).toContain("6 formats");
    expect(wrapper.getComponent(StatsDonutChart).text()).toContain("86.0%");
    expect(wrapper.findAll("svg path")).toHaveLength(6);
    expect(wrapper.getComponent(StatsDonutChart).props("segments")).toMatchObject([
      { id: "flac", percent: 70 },
      { id: "alac", percent: 15 },
      { id: "aac", percent: 6 },
      { id: "mp3", percent: 5 },
      { id: "eac3", percent: 3 },
      { id: "truehd", percent: 1 },
    ]);
    const rows = wrapper.findAll("li");
    expect(rows).toHaveLength(6);
    expect(rows[4].text()).toContain("EAC3");
    expect(rows[4].text()).toContain("3 tracks · 3.0%");
    expect(rows[5].text()).toContain("TRUEHD");
    expect(rows[5].text()).toContain("1 track · 1.0%");
    expect(wrapper.text()).not.toContain("Dolby Atmos");

    await wrapper.setProps({
      stats: { ...library, trackCount: 1, codecs: [{ codec: "eac3", count: 1 }] },
    });
    expect(wrapper.text()).toContain("1 format");
    expect(wrapper.get("li").text()).toContain("1 track · 100.0%");
    expect(wrapper.getComponent(StatsDonutChart).text()).toBe("Lossless0.0%");
    i18n.global.locale.value = "zh-CN";
    await wrapper.vm.$nextTick();
    expect(wrapper.get("li").text()).toContain("EAC3");
    expect(wrapper.get("li").text()).toContain("1 首 · 100.0%");

    await wrapper.setProps({
      stats: { ...library, trackCount: 1, codecs: [{ codec: "truehd", count: 1 }] },
    });
    expect(wrapper.get("li").text()).toContain("TRUEHD");
    expect(wrapper.getComponent(StatsDonutChart).text()).toContain("100.0%");
    expect(wrapper.text()).not.toContain("杜比全景声");
    wrapper.unmount();
  });
});
