import { shallowMount } from "@vue/test-utils";
import { createI18n } from "vue-i18n";
import { beforeEach, expect, it, vi } from "vitest";
import en from "@/i18n/locales/en-US.json";
import DolbyBadge from "@/components/ui/DolbyBadge.vue";

const defaultTrack = {
  id: "one",
  title: "Track",
  source: "local",
  artists: [] as Array<{ id?: string; name: string }>,
  genres: ["Music", "music", "MUSIC", "mUsIc", "Dubstep", "Electronic Music", "Podcast"],
};

const fixture = await vi.hoisted(async () => {
  const { reactive } = await import("vue");
  return reactive({
    ignoreMusicGenre: true,
    player: { showGenre: true },
    track: {
      id: "one",
      title: "Track",
      source: "local",
      artists: [] as Array<{ id?: string; name: string }>,
      genres: ["Music", "music", "MUSIC", "mUsIc", "Dubstep", "Electronic Music", "Podcast"],
    },
  });
});
vi.mock("@/stores/settings", () => ({
  useSettingsStore: () => ({
    preset: fixture,
    player: fixture.player,
  }),
}));
vi.mock("@/stores/media", () => ({
  useMediaStore: () => fixture,
}));
vi.mock("@/stores/status", () => ({ useStatusStore: () => ({}) }));
vi.mock("@/services/playerTransition", () => ({ setPlayerExpanded: vi.fn() }));
vi.mock("@/utils/navigate", () => ({
  canNavigateToResource: () => true,
  navigateToResource: vi.fn(),
}));
import PlayerData from "./PlayerData.vue";

beforeEach(() => {
  fixture.ignoreMusicGenre = true;
  fixture.player.showGenre = true;
  fixture.track = { ...defaultTrack };
});

/**
 * Mount `PlayerData` with shared translation and icon stubs.
 * @param props - Optional component props.
 * @returns Mounted wrapper instance.
 */
const mountPlayerData = (props?: { align?: "center" | "left" | "right"; simple?: boolean }) =>
  shallowMount(PlayerData, {
    props,
    global: {
      stubs: {
        DolbyBadge,
        IconSpDolby: { template: "<svg />" },
        SMarquee: { template: "<div><slot /></div>" },
        IconLucideDisc3: true,
        IconLucideGuitar: true,
        IconLucideMic: true,
        IconSpExplicit: true,
        IconSpLossless: true,
      },
      plugins: [createI18n({ legacy: false, locale: "en-US", messages: { "en-US": en } })],
    },
  });

it("uses the Dolby mark and Atmos alone in the song information button", () => {
  Object.assign(fixture.track, {
    quality: {
      codec: "eac3",
      channels: 6,
      sampleRate: 48000,
      bitsPerSample: 16,
      bitRate: 768000,
      dolbyAtmos: true,
    },
  });
  const wrapper = mountPlayerData();
  const button = wrapper.get("button");
  expect(button.text()).toBe("Atmos");
  expect(button.find('[role="img"] svg').exists()).toBe(true);
  expect(button.get('[role="img"]').attributes("aria-label")).toBe(
    "Dolby Atmos · Dolby Digital Plus",
  );
  expect(button.find("[title]").exists()).toBe(false);
  wrapper.unmount();
});

it.each([false, true])(
  "toggles the entire genre row in Now Playing (simple: %s)",
  async (simple) => {
    const wrapper = mountPlayerData({ simple });
    expect(wrapper.text()).toContain("Dubstep");
    fixture.player.showGenre = false;
    await wrapper.vm.$nextTick();
    expect(wrapper.text()).not.toContain("Dubstep");
    expect(wrapper.find("icon-lucide-guitar-stub").exists()).toBe(false);
    expect(wrapper.text()).toContain("LOCAL");
    fixture.player.showGenre = true;
    await wrapper.vm.$nextTick();
    expect(wrapper.find("icon-lucide-guitar-stub").exists()).toBe(true);
    expect(wrapper.text()).toContain("Electronic Music");
    expect(wrapper.text()).not.toContain("MUSIC");
    wrapper.unmount();
  },
);

it("filters every Music capitalization in Now Playing and restores original labels on opt-out", async () => {
  const wrapper = mountPlayerData();
  expect(wrapper.text()).toContain("Electronic Music");
  expect(wrapper.text()).toContain("Podcast");
  expect(wrapper.text()).not.toContain("MUSIC");
  expect(wrapper.text()).not.toContain("mUsIc");
  fixture.ignoreMusicGenre = false;
  await wrapper.vm.$nextTick();
  expect(wrapper.text()).toContain("MUSIC");
  expect(wrapper.text()).toContain("mUsIc");
  wrapper.unmount();
});

it("clears previous artist names on track changes even when artists share duplicate ids", async () => {
  fixture.track = {
    id: "song-a",
    title: "Song A",
    source: "streaming",
    artists: [
      { id: "0", name: "Artist Alpha" },
      { id: "0", name: "Artist Beta" },
    ],
    genres: [],
  };
  const wrapper = mountPlayerData({ align: "left", simple: true });
  expect(wrapper.text()).toContain("Artist Alpha");
  expect(wrapper.text()).toContain("Artist Beta");

  fixture.track = {
    id: "song-b",
    title: "Song B",
    source: "streaming",
    artists: [{ id: "123", name: "Artist Gamma" }],
    genres: [],
  };
  await wrapper.vm.$nextTick();
  expect(wrapper.text()).toContain("Artist Gamma");
  expect(wrapper.text()).not.toContain("Artist Alpha");
  expect(wrapper.text()).not.toContain("Artist Beta");

  fixture.track = {
    id: "song-c",
    title: "Song C",
    source: "streaming",
    artists: [
      { id: "0", name: "Artist Delta" },
      { id: "0", name: "Artist Epsilon" },
    ],
    genres: [],
  };
  await wrapper.vm.$nextTick();
  expect(wrapper.text()).toContain("Artist Delta");
  expect(wrapper.text()).toContain("Artist Epsilon");
  expect(wrapper.text()).not.toContain("Artist Gamma");
  expect(wrapper.text()).not.toContain("Artist Alpha");
  wrapper.unmount();
});
