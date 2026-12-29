import { defineComponent, h, ref, reactive, type PropType } from "vue";
import { flushPromises, shallowMount } from "@vue/test-utils";
import { createI18n } from "vue-i18n";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import en from "@/i18n/locales/en-US.json";
import DolbyBadge from "@/components/ui/DolbyBadge.vue";
import SCheckbox from "@/components/ui/SCheckbox.vue";
import SImg from "@/components/ui/SImg.vue";
import {
  ANALYSIS_LIST_COLUMNS,
  SONG_LIST_COLUMNS,
  type SongListColumn,
} from "@/utils/songListColumns";
import type { Track } from "@shared/types/player";
import { analysisKey, type AnalysisSummary } from "@shared/types/analysis";
import { selectedVerdicts } from "@/services/analysisSelection";
import { analysisProgress, analysisSummaries } from "@/services/libraryAnalysis";
import Analysis from "@/pages/Analysis.vue";

import { createPinia, setActivePinia } from "pinia";
import { useStatusStore } from "@/stores/status";
import { useTrackMenu } from "@/composables/useTrackMenu";
import { navigateToArtist } from "@/utils/navigate";
import * as player from "@/core/player";
beforeEach(() => {
  localStorage.clear();
  media.track = null;
  analysisSummaries.clear();
  appearance.analysisListColumnOrder = [...ANALYSIS_LIST_COLUMNS];
  appearance.analysisListHiddenColumns = [];
  appearance.songListStyle = "comfortable";
  appearance.songListColumnOrder = [...SONG_LIST_COLUMNS];
  appearance.songListHiddenColumns = [];
  preset.ignoreMusicGenre = true;
  preset.hideExplicitTag = false;
  preset.hideQualityTag = false;
  setActivePinia(createPinia());
});
const preset = reactive({ ignoreMusicGenre: true, hideExplicitTag: false, hideQualityTag: false });
const appearance = reactive({
  songListStyle: "comfortable",
  analysisListColumnOrder: [...ANALYSIS_LIST_COLUMNS],
  analysisListHiddenColumns: [] as SongListColumn[],
  songListColumnOrder: [...SONG_LIST_COLUMNS],
  songListHiddenColumns: [] as SongListColumn[],
});
const navigation = vi.hoisted(() => ({ push: vi.fn() }));
const route = reactive({ name: "library", query: { filter: "" } });
vi.mock("vue-router", () => ({
  useRoute: () => route,
  useRouter: () => navigation,
}));
const media = reactive({ track: null as Track | null });
vi.mock("@/stores/media", () => ({ useMediaStore: () => media }));
vi.mock("@/stores/settings", () => ({
  useSettingsStore: () => ({ preset, player: {}, appearance }),
}));
vi.mock("@/core/player", () => ({
  __v_isRef: false,
  playNow: vi.fn(),
  playFrom: vi.fn(),
  togglePlay: vi.fn(),
}));
vi.mock("@/utils/navigate", () => ({
  navigateToAlbum: vi.fn(),
  navigateToArtist: vi.fn(),
  navigateToGenre: vi.fn(),
}));
vi.mock("@/composables/useTrackMenu", () => ({
  useTrackMenu: vi.fn(() => ({ items: ref([]), handleSelect: vi.fn() })),
}));
const localLibrary = { initialized: true, tracks: [] as Track[] };
vi.mock("@/stores/library", () => ({ useLibraryStore: () => localLibrary }));
vi.mock("@/stores/playlist", () => ({ usePlaylistStore: () => ({}) }));
vi.mock("@/composables/useFavorite", () => ({
  useFavorite: () => ({ isSupported: () => true, isLiked: () => false }),
}));
vi.mock("@/composables/usePlaylistPicker", () => ({
  usePlaylistPicker: () => ({
    open: ref(false),
    tracks: ref([]),
    openPicker: vi.fn(),
  }),
}));
vi.mock("@/composables/useFloatingPlayerBar", () => ({
  useFloatingPlayerBar: () => ({ isFloatingBar: ref(false), PLAYER_BAR_GAP: 112 }),
}));
import SongList from "./SongList.vue";

const track: Track = {
  id: "song",
  source: "local",
  title: "Test Song",
  artists: [{ name: "Test Artist" }],
  album: { name: "Test Album" },
  genres: ["Pop"],
  duration: 180000,
  fileSize: 30000000,
};
const RadioGroup = {
  name: "TestRadioGroup",
  props: { value: String },
  emits: ["update:value"],
  template: "<div><slot /></div>",
};
const VirtualList = defineComponent({
  name: "TestVirtualList",
  props: { items: { type: Array as PropType<Track[]>, default: () => [] } },
  setup:
    (props, { slots }) =>
    () =>
      h("div", [
        slots.sticky?.(),
        slots.header?.(),
        ...(props.items as Track[]).map((item, index) => slots.default?.({ item, index })),
        slots.footer?.(),
      ]),
});
/** Mount the real list while keeping virtualization and unrelated popovers out of the test. */
const mountList = (props: Record<string, unknown> = {}) =>
  shallowMount(SongList, {
    props: { items: [track], ...props },
    global: {
      plugins: [createI18n({ legacy: false, locale: "en-US", messages: { "en-US": en } })],
      config: { warnHandler: () => {} },
      stubs: {
        DolbyBadge,
        SCheckbox,
        SImg,
        IconSpDolby: { template: "<svg />" },
        STag: { template: "<span><slot /></span>" },
        SPopover: { template: '<div><slot name="trigger" /><slot /></div>' },
        SRadioGroup: RadioGroup,
        SRadio: {
          props: ["value", "label"],
          template: '<span :data-sort-field="value">{{ label }}</span>',
        },
        SContextMenu: { template: "<div><slot /></div>" },
        SVirtualList: VirtualList,
        SDialog: true,
        PlaylistPickerDialog: true,
        TagEditorDialog: true,
      },
    },
  });

describe("shared song-list columns", () => {
  it("shuffles filtered Analysis results and scans only the selected rows", async () => {
    const other = { ...track, id: "other", title: "Other Song" };
    const checked = { ...track, id: "checked", title: "Checked Song" };
    localLibrary.tracks = [track, other, checked, { ...track, id: "hidden", title: "Hidden" }];
    route.name = "analysis";
    route.query.filter = "Song";
    analysisSummaries.set(analysisKey(checked), { verdict: "genuine" });
    selectedVerdicts.add("unchecked");
    const pending = Promise.withResolvers<AnalysisSummary>();
    const verdict = vi.fn(() => pending.promise);
    vi.stubGlobal("api", { analysis: { verdict, restore: async () => [] } });
    const page = shallowMount(Analysis, {
      global: {
        plugins: [createI18n({ legacy: false, locale: "en-US", messages: { "en-US": en } })],
        config: { warnHandler: () => {} },
        stubs: {
          SongList,
          SContextMenu: { template: "<div><slot /></div>" },
          SVirtualList: VirtualList,
          SButton: { template: "<button><slot /></button>" },
          SDropdownMenu: {
            props: ["items"],
            template: `<button v-for="item in items" :disabled="item.disabled"
              @click="$emit('select', item.key)">{{ item.label }}</button>`,
          },
        },
      },
    });
    /**
     * Find a menu or toolbar action after the latest render.
     * @param label - Visible action label.
     * @returns The matching button wrapper.
     */
    const button = (label: string) => page.findAll("button").find((b) => b.text() === label)!;
    try {
      await flushPromises();
      await button("Shuffle All").trigger("click");
      expect(player.playFrom).toHaveBeenCalledExactlyOnceWith([track, other], {
        shuffle: true,
        context: { originType: "page", originId: "analysis", originName: en.analysis.libraryTitle },
      });
      await button("Batch Manage").trigger("click");
      expect(button("Analyze").attributes("disabled")).toBeDefined();
      const rows = page.findAll("[data-song-item]");
      await rows[0].get('[data-song-column="title"]').trigger("click");
      await rows[1].get('[data-song-column="verdict"]').trigger("click");
      expect(page.text()).toContain("2 selected");
      route.query.filter = "Other";
      await page.vm.$nextTick();
      expect(page.text()).toContain("1 selected");
      expect(navigation.push).not.toHaveBeenCalled();
      await button("Analyze").trigger("click");
      expect(verdict).toHaveBeenCalledExactlyOnceWith(other);
      expect(analysisProgress.value).toEqual({ state: "running", total: 1, completed: 0 });
      expect(page.find("[data-song-header]").exists()).toBe(true);
      await button("Batch Manage").trigger("click");
      await page.get("[data-song-item]").trigger("click");
      expect(button("Analyze").attributes("disabled")).toBeDefined();
      pending.resolve({ verdict: "genuine" });
      await flushPromises();
      expect(analysisProgress.value).toBeNull();
      expect(button("Shuffle All").attributes("disabled")).toBeDefined();
      expect(button("Batch Manage").attributes("disabled")).toBeDefined();
    } finally {
      pending.resolve({ verdict: "genuine" });
      await flushPromises();
      page.unmount();
      route.name = "library";
      route.query.filter = "";
      localLibrary.tracks = [];
      selectedVerdicts.clear();
      analysisSummaries.clear();
      vi.unstubAllGlobals();
    }
  });

  it("shows recycled song thumbnails without waiting for an entrance fade", () => {
    const wrapper = mountList({ items: [{ ...track, cover: "cache://covers/song.jpg" }] });
    const cover = wrapper.get("[data-song-item] img[data-cover-image]");
    expect(cover.attributes("loading")).toBe("eager");
    expect(cover.classes()).not.toContain("opacity-0");
    wrapper.unmount();
  });

  it("replaces bitrate grades with Dolby and restores them when the track changes", async () => {
    const quality = {
      codec: "eac3",
      dolbyAtmos: true,
      channels: 6,
      sampleRate: 48000,
      bitsPerSample: 16,
      bitRate: 768000,
    };
    const wrapper = mountList({ items: [{ ...track, quality }] });
    const title = wrapper.get('[data-song-item] [data-song-column="title"]');
    const badge = title.get('[role="img"]');
    expect(badge.text()).toBe("Atmos");
    expect(badge.find("svg").exists()).toBe(false);
    expect(badge.attributes("title")).toBeUndefined();
    expect(badge.attributes("aria-label")).toBe("Dolby Atmos · Dolby Digital Plus");
    expect(title.text()).not.toContain("HQ");
    await wrapper.setProps({
      items: [{ ...track, quality: { ...quality, dolbyAtmos: false } }],
    });
    expect(title.get('[role="img"]').find("svg").exists()).toBe(true);
    expect(title.text()).not.toContain("Atmos");
    await wrapper.setProps({
      items: [{ ...track, quality: { ...quality, codec: "aac", dolbyAtmos: false } }],
    });
    expect(title.text()).toContain("HQ");
    expect(title.find('[role="img"]').exists()).toBe(false);
    wrapper.unmount();
  });

  it("keeps lossless Dolby labels and respects both ways of hiding the tags", async () => {
    const quality = {
      codec: "truehd",
      dolbyAtmos: true,
      channels: 8,
      sampleRate: 48000,
      bitsPerSample: 24,
      bitRate: 3000000,
    };
    const wrapper = mountList({ items: [{ ...track, quality }] });
    const title = wrapper.get('[data-song-item] [data-song-column="title"]');
    expect(title.text()).toContain("Lossless");
    expect(title.get('[role="img"]').text()).toBe("Atmos");
    expect(title.find('[role="img"] svg').exists()).toBe(false);
    expect(title.get('[role="img"]').attributes("aria-label")).toBe("Dolby Atmos · Dolby TrueHD");
    preset.hideQualityTag = true;
    await wrapper.vm.$nextTick();
    expect(title.text()).not.toContain("Lossless");
    expect(title.find('[role="img"]').exists()).toBe(false);
    preset.hideQualityTag = false;
    await wrapper.setProps({ analysisLayout: true });
    expect(wrapper.find('[aria-label="Dolby Atmos · Dolby TrueHD"]').exists()).toBe(false);
    expect(wrapper.get('[data-song-item] [data-song-column="title"]').text()).not.toContain(
      "Lossless",
    );
    wrapper.unmount();
  });

  it("omits the end message and player spacer in a song preview", async () => {
    const wrapper = mountList({ preview: true });
    const list = wrapper.findComponent(VirtualList);
    expect(wrapper.text()).not.toContain(en.common.noMore);
    expect(list.attributes("padding-bottom")).toBe("0");
    expect(list.attributes("height")).toBe("auto");
    await wrapper.setProps({ preview: false });
    expect(wrapper.text()).toContain(en.common.noMore);
    expect(list.attributes("height")).toBe("100%");
    wrapper.unmount();
  });

  it("opens the report from the analysis row without starting playback", async () => {
    appearance.songListHiddenColumns = ["index", "album"];
    const wrapper = mountList({ analysisLayout: true });
    const row = wrapper.get("[data-song-item]");
    const title = row.get('[data-song-column="title"]');
    const artist = title.get("span.truncate > span");
    expect(artist.text()).toBe("Test Artist");
    expect(
      row.findAll("[data-song-column]").map((cell) => cell.attributes("data-song-column")),
    ).toEqual([
      "index",
      "title",
      "verdict",
      "codec",
      "bitDepth",
      "sampleRate",
      "masteringScore",
      "drMeter",
    ]);
    const verdict = row.get('button[data-song-column="verdict"]');
    for (const [index, target] of [row, title, verdict].entries()) {
      await target.trigger("click");
      expect(wrapper.emitted("analysisSelect")).toHaveLength(index + 1);
      expect(wrapper.emitted("analysisSelect")?.[index]).toEqual([track]);
    }
    await row.trigger("dblclick");
    expect(player.playFrom).not.toHaveBeenCalled();
    expect(player.playNow).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it("opens the clicked artist on an analysis row without opening the report or playing", async () => {
    const duet = { ...track, artists: [{ name: "First Artist" }, { name: "Second Artist" }] };
    const wrapper = mountList({ analysisLayout: true, items: [duet] });
    const credits = wrapper.get('[data-song-item] [data-song-column="title"]');
    const second = credits.findAll("span").find((span) => span.text() === "Second Artist")!;
    await second.trigger("click");
    expect(navigateToArtist).toHaveBeenCalledExactlyOnceWith("Second Artist", {
      source: "local",
      artistId: undefined,
      serverId: undefined,
    });
    expect(wrapper.emitted("analysisSelect")).toBeUndefined();
    expect(player.playNow).not.toHaveBeenCalled();
    expect(player.playFrom).not.toHaveBeenCalled();
    wrapper.unmount();
  });

  it("aligns independent analysis columns and updates measurements without opening reports", async () => {
    const song = {
      ...track,
      quality: { codec: "flac", sampleRate: 44100, bitsPerSample: 16, channels: 2, bitRate: 0 },
    };
    const wrapper = mountList({ analysisLayout: true, items: [song] });
    const header = wrapper.get("[data-song-header]");
    const row = wrapper.get("[data-song-item]");
    for (const column of ANALYSIS_LIST_COLUMNS) {
      const selector = `[data-song-column="${column}"]`;
      expect(header.get(selector).attributes("style")).toBe(row.get(selector).attributes("style"));
    }
    expect(header.attributes("style")).toBe(row.attributes("style"));
    expect(row.get('[data-song-column="codec"]').text()).toBe("FLAC");
    expect(row.get('[data-song-column="bitDepth"]').text()).toBe("16-bit");
    expect(row.get('[data-song-column="sampleRate"]').text()).toBe("44.1 kHz");
    expect(row.get('[data-song-column="masteringScore"]').text()).toBe("—");
    expect(row.get('[data-song-column="drMeter"]').text()).toBe("—");
    analysisSummaries.set(analysisKey(song), {
      verdict: "genuine",
      masteringScore: 85,
      drMeter: 11.8,
      codec: "alac",
      sampleRate: 88200,
      bitDepth: 24,
    });
    await wrapper.vm.$nextTick();
    expect(row.get('[data-song-column="masteringScore"]').text()).toBe("85");
    expect(row.get('[data-song-column="drMeter"]').text()).toBe("DR12");
    expect(row.get('[data-song-column="codec"]').text()).toBe("ALAC");
    expect(row.get('[data-song-column="bitDepth"]').text()).toBe("24-bit");
    expect(row.get('[data-song-column="sampleRate"]').text()).toBe("88.2 kHz");
    appearance.analysisListColumnOrder = [
      "drMeter",
      ...ANALYSIS_LIST_COLUMNS.filter((key) => key !== "drMeter"),
    ];
    appearance.analysisListHiddenColumns = ["index", "verdict", "codec"];
    await wrapper.vm.$nextTick();
    for (const container of [header, row]) {
      expect(container.get('[data-song-column="drMeter"]').attributes("style")).toContain(
        "grid-column: 1",
      );
      expect(container.findAll("[data-song-column]")).toHaveLength(5);
      expect(container.find('[data-song-column="verdict"]').exists()).toBe(false);
    }
    appearance.analysisListHiddenColumns = [...ANALYSIS_LIST_COLUMNS];
    await wrapper.vm.$nextTick();
    expect(row.findAll("[data-song-column]")).toHaveLength(1);
    await row.get('[data-song-column="title"] button').trigger("click");
    expect(wrapper.emitted("analysisSelect")).toEqual([[song]]);
    wrapper.vm.enterBatch();
    await wrapper.vm.$nextTick();
    const checkbox = row.get('[data-song-column="title"] [role="checkbox"]');
    await checkbox.trigger("keydown", { key: " " });
    expect(checkbox.attributes("aria-checked")).toBe("true");
    expect(wrapper.emitted("analysisSelect")).toHaveLength(1);
    expect(appearance.songListHiddenColumns).toEqual([]);
    wrapper.unmount();
  });

  it("plays from the filtered analysis rows and targets the right-clicked song", async () => {
    const other = { ...track, id: "other", title: "Other Song" };
    const context = { originType: "page", originId: "analysis" };
    const wrapper = mountList({
      analysisLayout: true,
      playbackContext: context,
      items: [{ ...track, id: "hidden", title: "Hidden" }, track, other],
      searchQuery: "Song",
    });
    const row = wrapper.findAll("[data-song-item]")[1];
    const play = row.get('[data-song-column="index"] button');
    await play.trigger("click");
    expect(player.playNow).toHaveBeenCalledWith(other, context);
    media.track = other;
    useStatusStore().state = "playing";
    await wrapper.vm.$nextTick();
    expect(play.attributes("aria-label")).toBe("Pause Other Song");
    await play.trigger("click");
    expect(player.togglePlay).toHaveBeenCalledOnce();
    expect(player.playFrom).not.toHaveBeenCalled();
    await row.get('[data-song-column="title"]').trigger("contextmenu");
    const [target, options] = vi.mocked(useTrackMenu).mock.calls[0];
    expect(target.value).toEqual(other);
    expect(options?.playbackContext?.value).toEqual(context);
    expect(wrapper.emitted("analysisSelect")).toBeUndefined();
    wrapper.unmount();
  });
  it("switches density without losing shared year/header alignment", async () => {
    const wrapper = mountList();
    expect(wrapper.get("[data-song-item]").classes()).toContain("h-19");
    appearance.songListStyle = "compact";
    await wrapper.vm.$nextTick();
    expect(wrapper.get("[data-song-item]").classes()).toContain("h-14");
    expect(wrapper.get("[data-song-header]").attributes("style")).toBe(
      wrapper.get("[data-song-item]").attributes("style"),
    );
    expect(wrapper.get("[data-song-item]").element.children).toHaveLength(8);
    wrapper.unmount();
  });
  it("hides optional columns and keeps reordered header and row cells aligned", async () => {
    const wrapper = mountList();
    appearance.songListColumnOrder = [
      "year",
      "title",
      "index",
      "album",
      "genre",
      "actions",
      "duration",
      "size",
    ];
    appearance.songListHiddenColumns = ["album", "genre", "size", "index", "actions"];
    await wrapper.vm.$nextTick();
    const header = wrapper.get("[data-song-header]");
    const row = wrapper.get("[data-song-item]");
    expect(header.findAll("[data-song-column]")).toHaveLength(3);
    expect(row.findAll("[data-song-column]")).toHaveLength(3);
    for (const [column, position] of [
      ["year", 1],
      ["title", 2],
      ["duration", 3],
    ] as const) {
      expect(header.get(`[data-song-column="${column}"]`).attributes("style")).toContain(
        `grid-column: ${position}`,
      );
      expect(row.get(`[data-song-column="${column}"]`).attributes("style")).toBe(
        header.get(`[data-song-column="${column}"]`).attributes("style"),
      );
    }
    expect(header.attributes("style")).toBe(row.attributes("style"));
    wrapper.unmount();
  });

  it("keeps title visible when every optional column is hidden", async () => {
    appearance.songListHiddenColumns = [...SONG_LIST_COLUMNS];
    const wrapper = mountList();
    expect(wrapper.get("[data-song-header]").element.children).toHaveLength(1);
    expect(wrapper.get("[data-song-item]").element.children).toHaveLength(1);
    expect(wrapper.get("[data-song-item]").text()).toContain("Test Song");
    wrapper.unmount();
  });

  it("never renders obsolete VIP or paid EP labels", () => {
    const wrapper = mountList({
      items: [
        { ...track, id: "vip", fee: 1 },
        { ...track, id: "ep", fee: 4 },
      ],
    });
    expect(wrapper.text()).not.toContain("VIP");
    expect(wrapper.text()).not.toContain("EP");
    wrapper.unmount();
  });

  it("shows Album, Genre, Actions, Duration, and Size by default", () => {
    const wrapper = mountList();
    const header = wrapper.get("[data-song-header]");
    for (const label of ["Album", "Genre", "Year", "Actions", "Duration", "Size"])
      expect(header.text()).toContain(label);
    expect(wrapper.get("[data-song-item]").text()).toContain("Pop");
    expect(header.element.children).toHaveLength(8);
    expect(wrapper.get("[data-song-item]").element.children).toHaveLength(8);
    expect(header.attributes("style")).toBe(wrapper.get("[data-song-item]").attributes("style"));
    wrapper.unmount();
  });
  it("updates header and row tracks together when optional columns change", async () => {
    const wrapper = mountList();
    await wrapper.setProps({ showAlbum: false, showGenre: false, showSize: false });
    expect(wrapper.get("[data-song-header]").element.children).toHaveLength(5);
    expect(wrapper.get("[data-song-item]").element.children).toHaveLength(5);
    expect(wrapper.get("[data-song-header]").attributes("style")).toBe(
      wrapper.get("[data-song-item]").attributes("style"),
    );
    wrapper.unmount();
  });
  it("uses the same default columns on every full song-list page", () => {
    for (const page of [
      "Artist",
      "Collection",
      "Folders",
      "Liked",
      "Library",
      "Search",
      "Streaming/Songs",
    ]) {
      const source = readFileSync(`src/pages/${page}.vue`, "utf8");
      expect(source).toContain("<SongList");
      expect(source).not.toMatch(/:show-(?:album|genre|duration|size)=/);
    }
  });
});

/** Change the real list's sorting controls through their model events. */
const setSort = async (wrapper: ReturnType<typeof mountList>, field: string, order = "asc") => {
  const controls = wrapper.findAllComponents(RadioGroup);
  controls[0].vm.$emit("update:value", field);
  controls[1].vm.$emit("update:value", order);
  await wrapper.vm.$nextTick();
};

/** Read the order supplied to virtualization, not the input array. */
const titles = (wrapper: ReturnType<typeof mountList>) =>
  wrapper
    .findComponent({ name: "TestVirtualList" })
    .props("items")
    .map((item: Track) => item.title);

const sortTracks = [
  { ...track, id: "z", title: "Zulu" },
  { ...track, id: "a", title: "Alpha" },
];

describe("song-list sorting scopes", () => {
  it("offers numeric score and DR sorting only in Analysis and keeps unmeasured tracks last", async () => {
    const unknown = { ...track, id: "unmeasured", title: "Missing" };
    const [zulu, alpha] = sortTracks;
    analysisSummaries.set(analysisKey(zulu), {
      verdict: "genuine",
      masteringScore: 100,
      drMeter: 2,
    });
    analysisSummaries.set(analysisKey(alpha), {
      verdict: "genuine",
      masteringScore: 9,
      drMeter: 11,
    });
    const items = [unknown, zulu, alpha];
    const library = mountList({ items, enableSort: true, sortKey: "library" });
    const list = mountList({ items, analysisLayout: true, enableSort: true, sortKey: "analysis" });
    for (const field of ["masteringScore", "drMeter"]) {
      const selector = `[data-sort-field="${field}"]`;
      expect(library.find(selector).exists()).toBe(false);
      expect(list.find(selector).exists()).toBe(true);
    }
    await setSort(list, "masteringScore");
    expect(titles(list)).toEqual(["Alpha", "Zulu", "Missing"]);
    await setSort(list, "masteringScore", "desc");
    expect(titles(list)).toEqual(["Zulu", "Alpha", "Missing"]);
    await setSort(list, "drMeter");
    expect(titles(list)).toEqual(["Zulu", "Alpha", "Missing"]);
    await setSort(list, "drMeter", "desc");
    expect(titles(list)).toEqual(["Alpha", "Zulu", "Missing"]);
    analysisSummaries.set(analysisKey(unknown), {
      verdict: "genuine",
      masteringScore: 0,
      drMeter: 15.2,
    });
    await list.vm.$nextTick();
    expect(titles(list)).toEqual(["Missing", "Alpha", "Zulu"]);
    expect(list.vm.playbackItems).toEqual([unknown, alpha, zulu]);
    expect(titles(library)).toEqual(["Missing", "Zulu", "Alpha"]);
    expect(useStatusStore().getSortPreference("analysis")).toEqual({
      field: "drMeter",
      order: "desc",
    });
    library.unmount();
    list.unmount();
  });
  it("sorts Analysis independently and opens the report for the displayed track", async () => {
    const list = mountList({
      items: sortTracks,
      analysisLayout: true,
      enableSort: true,
      sortKey: "analysis",
    });
    const trigger = list.get('[data-song-header] [data-song-column="title"] button');
    expect(trigger.text()).toBe(en.songList.title);
    await setSort(list, "title");
    expect(trigger.text()).toContain(en.songList.sort.byTitle);
    expect(titles(list)).toEqual(["Alpha", "Zulu"]);
    await list.get("[data-song-item]").trigger("click");
    expect(list.emitted("analysisSelect")).toEqual([[sortTracks[1]]]);
    expect(useStatusStore().getSortPreference("library").field).toBe("none");
    list.unmount();
  });

  it("isolates Library, album and genre sorting while preserving source order", async () => {
    const library = mountList({ items: sortTracks, enableSort: true, sortKey: "library" });
    const album = mountList({ items: sortTracks, enableSort: true, sortKey: "collection.album" });
    const genre = mountList({ items: sortTracks, enableSort: true, sortKey: "collection.genre" });
    await setSort(library, "title");
    expect(titles(library)).toEqual(["Alpha", "Zulu"]);
    expect(titles(album)).toEqual(["Zulu", "Alpha"]);
    expect(titles(genre)).toEqual(["Zulu", "Alpha"]);
    await setSort(genre, "title", "desc");
    expect(titles(library)).toEqual(["Alpha", "Zulu"]);
    expect(titles(genre)).toEqual(["Zulu", "Alpha"]);
    expect(sortTracks.map((item) => item.title)).toEqual(["Zulu", "Alpha"]);
    library.unmount();
    album.unmount();
    genre.unmount();
  });

  it("reuses a category preference after remounting", async () => {
    const first = mountList({ items: sortTracks, enableSort: true, sortKey: "artist" });
    await setSort(first, "title");
    first.unmount();
    const second = mountList({ items: sortTracks, enableSort: true, sortKey: "artist" });
    expect(titles(second)).toEqual(["Alpha", "Zulu"]);
    second.unmount();
  });

  it("keeps unkeyed lists independent and does not persist their sorting", async () => {
    const first = mountList({ items: sortTracks, enableSort: true });
    const second = mountList({ items: sortTracks, enableSort: true });
    await setSort(first, "title");
    expect(titles(first)).toEqual(["Alpha", "Zulu"]);
    expect(titles(second)).toEqual(["Zulu", "Alpha"]);
    expect(useStatusStore().sortPreferences).toEqual({});
    first.unmount();
    second.unmount();
  });

  it("switches sort keys reactively and ignores sorting when disabled", async () => {
    const list = mountList({ items: sortTracks, enableSort: true, sortKey: "library" });
    await setSort(list, "title");
    await list.setProps({ sortKey: "folders" });
    expect(titles(list)).toEqual(["Zulu", "Alpha"]);
    await list.setProps({ sortKey: "library" });
    expect(titles(list)).toEqual(["Alpha", "Zulu"]);
    await list.setProps({ enableSort: false });
    expect(titles(list)).toEqual(["Zulu", "Alpha"]);
    list.unmount();
  });
});

describe("year sorting", () => {
  it("sorts numerically and keeps unknown years last in both directions", async () => {
    const wrapper = mountList({
      enableSort: true,
      items: [
        { ...track, id: "unknown", title: "Unknown" },
        { ...track, id: "new", title: "New", year: 2024 },
        { ...track, id: "old", title: "Old", year: 1999 },
      ],
    });
    await setSort(wrapper, "year");
    expect(titles(wrapper)).toEqual(["Old", "New", "Unknown"]);
    await setSort(wrapper, "year", "desc");
    expect(titles(wrapper)).toEqual(["New", "Old", "Unknown"]);
    expect(wrapper.get("[data-song-header]").element.children[4].textContent).toBe("Year");
    wrapper.unmount();
  });
});

describe("song-list year links", () => {
  it("opens local, album-only server, and unknown years without starting playback", async () => {
    const wrapper = mountList({
      items: [
        { ...track, id: "local", year: 2024 },
        { ...track, id: "remote", source: "streaming", album: { name: "Album", year: 1999 } },
        { ...track, id: "unknown" },
      ],
    });
    const links = wrapper.findAll("[data-year-link]");
    for (const [i, year] of [2024, 1999, "unknown"].entries()) {
      await links[i].trigger("click");
      expect(navigation.push).toHaveBeenLastCalledWith({ name: "year", params: { year } });
      await links[i].trigger("dblclick");
    }
    const player = await import("@/core/player");
    expect(player.playNow).not.toHaveBeenCalled();
    expect(player.playFrom).not.toHaveBeenCalled();
    expect(links[2].attributes("aria-label")).toBe("Unknown year");
    wrapper.unmount();
  });
});

describe("unknown-genre song links", () => {
  it("opens the unknown genre entry without triggering row playback", async () => {
    const wrapper = mountList({ items: [{ ...track, genres: [] }] });
    const link = wrapper.get("[data-unknown-genre-link]");
    await link.trigger("click");
    expect(navigation.push).toHaveBeenLastCalledWith({ name: "unknown-genre" });
    await link.trigger("dblclick");
    const player = await import("@/core/player");
    expect(player.playNow).not.toHaveBeenCalled();
    expect(player.playFrom).not.toHaveBeenCalled();
    wrapper.unmount();
  });
});

describe("Music genre display preference", () => {
  it("hides only the exact generic label and restores it without changing tags", async () => {
    const genres = ["Dubstep", " Music ", "Electronic Music", "Podcast"];
    const wrapper = mountList({ showGenre: true, items: [{ ...track, genres }] });
    expect(wrapper.find('[title="Dubstep / Electronic Music / Podcast"]').exists()).toBe(true);
    preset.ignoreMusicGenre = false;
    await wrapper.vm.$nextTick();
    expect(wrapper.find('[title="Dubstep / Music / Electronic Music / Podcast"]').exists()).toBe(
      true,
    );
    expect(genres).toEqual(["Dubstep", " Music ", "Electronic Music", "Podcast"]);
    wrapper.unmount();
  });
  it("links a Music-only song to Unknown Genre only while ignoring Music", async () => {
    const wrapper = mountList({ showGenre: true, items: [{ ...track, genres: ["Music"] }] });
    expect(wrapper.find("[data-unknown-genre-link]").exists()).toBe(true);
    preset.ignoreMusicGenre = false;
    await wrapper.vm.$nextTick();
    expect(wrapper.find("[data-unknown-genre-link]").exists()).toBe(false);
    expect(wrapper.find('[title="Music"]').exists()).toBe(true);
    wrapper.unmount();
  });
});

describe("album disc sections", () => {
  const albumTracks: Track[] = [
    { ...track, id: "disc2-track7", disc: 2, track: 7, discTitle: "Bonus", title: "Finale" },
    { ...track, id: "disc1-track3", track: 3, title: "Third" },
    { ...track, id: "disc1-track1", disc: 1, track: 1, title: "Opening" },
    { ...track, id: "disc2-track1", disc: 2, track: 1, title: "Encore" },
  ];
  it("groups discs and tagged track numbers without inserting fake playback rows", () => {
    const wrapper = mountList({ items: albumTracks, collectionType: "album" });
    expect(wrapper.findAll("h2").map((heading) => heading.text().replace(/\s+/g, " "))).toEqual([
      "Disc 1",
      "Disc 2 · Bonus",
    ]);
    expect(
      wrapper
        .findAll("[data-song-item]")
        .map((row) => row.get('[data-song-column="index"]').text()),
    ).toEqual(["1", "3", "1", "7"]);
    expect(wrapper.findComponent(VirtualList).props("items")).toHaveLength(4);
    wrapper.unmount();
  });
  it("retains disc title, original track number and album disc count when searching", () => {
    const wrapper = mountList({
      items: albumTracks,
      collectionType: "album",
      searchQuery: "Finale",
    });
    expect(wrapper.get("h2").text().replace(/\s+/g, " ")).toBe("Disc 2 · Bonus");
    expect(wrapper.get('[data-song-item] [data-song-column="index"]').text()).toBe("7");
    expect(wrapper.text()).toContain("2 songs");
    wrapper.unmount();
  });
  it("does not add sections to non-album or single-disc lists", () => {
    for (const props of [
      { items: albumTracks },
      { items: albumTracks.slice(0, 1), collectionType: "album" },
    ]) {
      const wrapper = mountList(props);
      expect(wrapper.find("h2").exists()).toBe(false);
      wrapper.unmount();
    }
  });
  it("keeps double-click playback indexes aligned with real tracks across disc headings", async () => {
    const wrapper = mountList({ items: albumTracks, collectionType: "album" });
    await wrapper.findAll("[data-song-item]")[2].trigger("dblclick");
    const player = await import("@/core/player");
    expect(player.playFrom).toHaveBeenLastCalledWith(
      [albumTracks[2], albumTracks[1], albumTracks[3], albumTracks[0]],
      { startIndex: 2, context: undefined },
    );
    wrapper.unmount();
  });
  it("lets explicit sorting override disc grouping", async () => {
    const wrapper = mountList({ items: albumTracks, collectionType: "album", enableSort: true });
    await wrapper.findAllComponents(RadioGroup)[0].vm.$emit("update:value", "title");
    await wrapper.vm.$nextTick();
    expect(wrapper.find("h2").exists()).toBe(false);
    expect(
      (wrapper.findComponent(VirtualList).props("items") ?? []).map((item: Track) => item.title),
    ).toEqual(["Encore", "Finale", "Opening", "Third"]);
    wrapper.unmount();
  });
  it("updates exact virtual heights when changing row density", async () => {
    const wrapper = mountList({ items: albumTracks, collectionType: "album" });
    expect(wrapper.findComponent(VirtualList).attributes("exact-item-heights")).toBe(
      "124,88,124,88",
    );
    appearance.songListStyle = "compact";
    await wrapper.vm.$nextTick();
    expect(wrapper.findComponent(VirtualList).attributes("exact-item-heights")).toBe("92,56,92,56");
    wrapper.unmount();
  });

  const scrollTo = async (wrapper: ReturnType<typeof mountList>, top: number) => {
    wrapper.findComponent(VirtualList).vm.$emit("scroll", { target: { scrollTop: top } });
    await wrapper.vm.$nextTick();
  };

  it("pins the current disc heading and pushes it back under the next one", async () => {
    const wrapper = mountList({ items: albumTracks, collectionType: "album" });
    expect(wrapper.find("[data-sticky-disc]").exists()).toBe(false);

    await scrollTo(wrapper, 100);
    expect(wrapper.get("[data-sticky-disc]").text()).toContain("Disc 1");
    expect(wrapper.get("[data-sticky-disc]").attributes("style")).toBeUndefined();

    await scrollTo(wrapper, 212);
    expect(wrapper.get("[data-sticky-disc]").text().replace(/\s+/g, " ")).toContain(
      "Disc 2 · Bonus",
    );

    await scrollTo(wrapper, 200);
    expect(wrapper.get("[data-sticky-disc]").text()).toContain("Disc 1");
    expect(wrapper.get("[data-sticky-disc]").attributes("style")).toContain("translateY(-24px)");
    wrapper.unmount();
  });

  it("never pins a heading for lists without disc grouping", async () => {
    const wrapper = mountList({ items: albumTracks, collectionType: "collection" });
    await scrollTo(wrapper, 150);
    expect(wrapper.find("[data-sticky-disc]").exists()).toBe(false);
    wrapper.unmount();
  });
});

describe("displayed playback order", () => {
  it("exposes the same filtered, sorted tracks as the rendered rows", async () => {
    const wrapper = mountList({
      items: [...sortTracks, { ...track, id: "middle", title: "Middle" }],
      enableSort: true,
      sortKey: "library",
    });
    const exposed = wrapper.vm as unknown as { playbackItems: readonly Track[] };
    await setSort(wrapper, "title", "desc");
    expect(exposed.playbackItems.map((item) => item.title)).toEqual(titles(wrapper));
    expect(exposed.playbackItems.map((item) => item.title)).toEqual(["Zulu", "Middle", "Alpha"]);
    await wrapper.setProps({ searchQuery: "Alpha" });
    expect(exposed.playbackItems.map((item) => item.title)).toEqual(["Alpha"]);
    await wrapper.setProps({ searchQuery: "missing" });
    expect(exposed.playbackItems).toEqual([]);
    wrapper.unmount();
  });
});

describe("explicit badges", () => {
  const label = () => `[aria-label="${en.songList.explicitTagLabel}"]`;

  it("marks explicit tracks and hides the mark when the preference is on", async () => {
    const wrapper = mountList({
      items: [
        { ...track, id: "clean", title: "Clean" },
        { ...track, id: "explicit", title: "Explicit", explicit: true },
      ],
    });
    expect(wrapper.findAll(label())).toHaveLength(1);

    preset.hideExplicitTag = true;
    await wrapper.vm.$nextTick();
    expect(wrapper.findAll(label())).toHaveLength(0);
    wrapper.unmount();
  });
});
