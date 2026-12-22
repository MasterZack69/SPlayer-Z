import { mount } from "@vue/test-utils";
import { createI18n } from "vue-i18n";
import { describe, expect, it } from "vitest";
import en from "@/i18n/locales/en-US.json";
import zh from "@/i18n/locales/zh-CN.json";
import DolbyBadge from "./DolbyBadge.vue";

const quality = {
  codec: "eac3",
  channels: 6,
  sampleRate: 48000,
  bitsPerSample: 24,
  bitRate: 768000,
};

describe("Dolby format badge", () => {
  it("distinguishes the format from an Atmos profile on recycled song rows", async () => {
    const i18n = createI18n({
      legacy: false,
      locale: "en-US",
      messages: { "en-US": en, "zh-CN": zh },
    });
    const wrapper = mount(DolbyBadge, {
      props: { quality },
      global: { plugins: [i18n], stubs: { IconSpDolby: { template: "<svg />" } } },
    });
    for (const [codec, name] of [
      ["E-AC-3", "Dolby Digital Plus"],
      ["ec-3", "Dolby Digital Plus"],
      ["ac3", "Dolby Digital"],
      ["AC-4", "Dolby AC-4"],
      ["TrueHD", "Dolby TrueHD"],
      ["thd", "Dolby TrueHD"],
    ]) {
      await wrapper.setProps({ quality: { ...quality, codec } });
      expect(wrapper.get('[role="img"]').attributes("aria-label")).toBe(name);
      expect(wrapper.attributes("title")).toBeUndefined();
      expect(wrapper.get("svg").attributes("aria-hidden")).toBe("true");
      expect(wrapper.text()).toBe("");
    }
    await wrapper.setProps({ quality: { ...quality, dolbyAtmos: true } });
    expect(wrapper.text()).toBe("Atmos");
    expect(wrapper.attributes("title")).toBeUndefined();
    expect(wrapper.attributes("aria-label")).toBe("Dolby Atmos · Dolby Digital Plus");
    i18n.global.locale.value = "zh-CN";
    await wrapper.vm.$nextTick();
    expect(wrapper.attributes("aria-label")).toBe("杜比全景声 · 杜比数字增强版");
    for (const codec of ["aac", "m4a", "flac", "unknown", ""]) {
      await wrapper.setProps({ quality: { ...quality, codec } });
      expect(wrapper.find('[role="img"]').exists()).toBe(false);
    }
    wrapper.unmount();
  });
});
