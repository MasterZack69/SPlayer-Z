import { mount } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import { parsePlaybackLyric } from "@/utils/lyric/parse";
import Lyrics from "./index.vue";

vi.mock("./LyricCredit.vue", () => ({ default: { template: "<span />" } }));
vi.mock("./AMLLLyrics.vue", () => ({
  default: {
    name: "AMLLLyrics",
    props: ["lyricLines", "lyricFormat", "playing", "initialTime"],
    template: '<div class="amll"><slot name="bottom" /></div>',
  },
}));
vi.mock("@/stores/settings", () => ({
  useSettingsStore: () => ({ lyric: { engine: "physics" } }),
}));

describe("AMLL-only lyric playback", () => {
  it("leaves untimed text under manual control through seeks, pauses and visibility changes", async () => {
    const { lines } = parsePlaybackLyric({ content: "**First**\n*Second*\n<img src=x>" }, "lrc");
    const wrapper = mount(Lyrics, {
      props: { lyricLines: lines, untimed: true, playing: true, initialTime: 60000 },
      slots: { bottom: "Credits" },
    });
    const reader = wrapper.get<HTMLElement>(".untimed-lyrics");
    expect(wrapper.emitted("ready")).toHaveLength(1);
    expect(reader.element.scrollTop).toBe(0);
    expect(reader.get("strong").text()).toBe("First");
    expect(reader.get("em").text()).toBe("Second");
    expect(reader.find("img").exists()).toBe(false);
    expect(reader.text()).toContain("<img src=x>");
    expect(reader.text()).toContain("Credits");
    reader.element.scrollTop = 130;
    await reader.get("p").trigger("click");
    wrapper.vm.setCurrentTime(82000);
    wrapper.vm.setCurrentTime(2000, true);
    await wrapper.setProps({ playing: false });
    wrapper.vm.freeze();
    wrapper.vm.resume();
    await wrapper.setProps({ playing: true });
    expect(wrapper.get(".untimed-lyrics").element.scrollTop).toBe(130);
    expect(wrapper.emitted("seek")).toBeUndefined();
    expect(wrapper.findComponent({ name: "AMLLLyrics" }).exists()).toBe(false);
    await wrapper.setProps({ untimed: false, lyricLines: [] });
    expect(wrapper.findComponent({ name: "AMLLLyrics" }).exists()).toBe(true);
    wrapper.unmount();
  });

  it("uses AMLL even when an old saved engine preference is present", () => {
    const wrapper = mount(Lyrics, {
      props: { lyricLines: [], lyricFormat: "lrc", playing: true, initialTime: 4200 },
      slots: { bottom: "Credits" },
    });
    const amll = wrapper.findComponent({ name: "AMLLLyrics" });
    expect(amll.exists()).toBe(true);
    expect(amll.props()).toMatchObject({
      lyricLines: [],
      lyricFormat: "lrc",
      playing: true,
      initialTime: 4200,
    });
    expect(wrapper.text()).toContain("Credits");
    expect(wrapper.find(".lp-root").exists()).toBe(false);
    amll.vm.$emit("seek", 1234);
    expect(wrapper.emitted("seek")).toEqual([[1234]]);
    wrapper.unmount();
  });
});
