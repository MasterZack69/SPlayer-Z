import { reactive } from "vue";
import { mount } from "@vue/test-utils";
import { createI18n } from "vue-i18n";
import { beforeEach, describe, expect, it, vi } from "vitest";
import english from "@/i18n/locales/en-US.json";
import {
  ANALYSIS_LIST_COLUMNS,
  SONG_LIST_COLUMNS,
  type SongListColumn,
} from "@/utils/songListColumns";
import SongListColumnsConfig from "./SongListColumnsConfig.vue";

const settings = reactive({
  reducedMotion: false,
  appearance: {
    analysisListColumnOrder: [...ANALYSIS_LIST_COLUMNS],
    analysisListHiddenColumns: [] as SongListColumn[],
    songListColumnOrder: [...SONG_LIST_COLUMNS],
    songListHiddenColumns: [] as SongListColumn[],
  },
});
const sortable = vi.hoisted(() => ({ create: vi.fn(() => ({ destroy: vi.fn() })) }));
vi.mock("sortablejs", () => ({ default: sortable }));
vi.mock("@/stores/settings", () => ({ useSettingsStore: () => settings }));

const Dialog = {
  props: { open: Boolean },
  emits: ["update:open"],
  template: `<div v-if="open"><slot /><slot name="footer" :close="() => $emit('update:open', false)" /></div>`,
};
const Switch = {
  props: { modelValue: Boolean, disabled: Boolean },
  emits: ["update:modelValue"],
  template: `<button role="switch" :aria-checked="modelValue" :disabled="disabled" @click="$emit('update:modelValue', !modelValue)" />`,
};

/**
 * Render the column editor with dialog and switch stand-ins.
 * @param analysisLayout - Whether to edit the Analysis page.
 * @returns Mounted editor.
 */
const mountEditor = (analysisLayout = false) =>
  mount(SongListColumnsConfig, {
    props: { analysisLayout },
    global: {
      plugins: [createI18n({ legacy: false, locale: "en-US", messages: { "en-US": english } })],
      stubs: {
        SButton: { template: "<button><slot /></button>" },
        SDialog: Dialog,
        SSwitch: Switch,
        IconLucideGripVertical: true,
      },
    },
  });

beforeEach(() => {
  settings.appearance.analysisListColumnOrder = [...ANALYSIS_LIST_COLUMNS];
  settings.appearance.analysisListHiddenColumns = [];
  settings.appearance.songListColumnOrder = [...SONG_LIST_COLUMNS];
  settings.appearance.songListHiddenColumns = [];
});

describe("song-list column editor", () => {
  it("toggles all seven optional analysis columns and keeps regular lists unchanged", async () => {
    const wrapper = mountEditor(true);
    await wrapper.get("button").trigger("click");
    expect(
      wrapper.findAll("[data-column-key]").map((row) => row.attributes("data-column-key")),
    ).toEqual(ANALYSIS_LIST_COLUMNS);
    for (const column of ANALYSIS_LIST_COLUMNS) {
      const toggle = wrapper.get(`[data-column-key="${column}"] [role="switch"]`);
      expect(toggle.attributes("aria-checked")).toBe("true");
      if (column === "title") expect(toggle.attributes("disabled")).toBeDefined();
      else await toggle.trigger("click");
    }
    await wrapper.get('[data-column-handle="drMeter"]').trigger("keydown", { key: "ArrowUp" });
    await wrapper
      .findAll("button")
      .find((b) => b.text() === "Confirm")!
      .trigger("click");
    expect(settings.appearance.analysisListHiddenColumns).toEqual(
      ANALYSIS_LIST_COLUMNS.filter((column) => column !== "title"),
    );
    expect(settings.appearance.analysisListColumnOrder.at(-2)).toBe("drMeter");
    expect(settings.appearance.songListColumnOrder).toEqual(SONG_LIST_COLUMNS);
    expect(settings.appearance.songListHiddenColumns).toEqual([]);
    await wrapper.get("button").trigger("click");
    await wrapper
      .findAll("button")
      .find((b) => b.text() === "Reset")!
      .trigger("click");
    await wrapper
      .findAll("button")
      .find((b) => b.text() === "Cancel")!
      .trigger("click");
    expect(settings.appearance.analysisListHiddenColumns).toHaveLength(7);
    wrapper.unmount();
  });
  it("supports keyboard reordering and visibility without saving until confirmed", async () => {
    const wrapper = mountEditor();
    await wrapper.get("button").trigger("click");
    const title = wrapper.get('[data-column-key="title"]');
    expect(title.get('[role="switch"]').attributes("disabled")).toBeDefined();
    await wrapper.get('[data-column-key="album"] [role="switch"]').trigger("click");
    await wrapper.get('[data-column-handle="year"]').trigger("keydown", { key: "ArrowUp" });
    expect(settings.appearance.songListHiddenColumns).toEqual([]);
    const confirm = wrapper.findAll("button").find((button) => button.text() === "Confirm")!;
    await confirm.trigger("click");
    expect(settings.appearance.songListHiddenColumns).toEqual(["album"]);
    expect(settings.appearance.songListColumnOrder.indexOf("year")).toBe(3);
    wrapper.unmount();
  });

  it("discards canceled edits and resets only the draft", async () => {
    settings.appearance.songListHiddenColumns = ["size"];
    const wrapper = mountEditor();
    await wrapper.get("button").trigger("click");
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "Reset")!
      .trigger("click");
    expect(settings.appearance.songListHiddenColumns).toEqual(["size"]);
    await wrapper
      .findAll("button")
      .find((button) => button.text() === "Cancel")!
      .trigger("click");
    await wrapper.get("button").trigger("click");
    expect(wrapper.get('[data-column-key="size"] [role="switch"]').attributes("aria-checked")).toBe(
      "false",
    );
    wrapper.unmount();
  });
});
