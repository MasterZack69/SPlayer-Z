import { defineComponent, h, nextTick, onMounted } from "vue";
import { createPinia } from "pinia";
import { createI18n } from "vue-i18n";
import { createMemoryHistory, createRouter, RouterView } from "vue-router";
import { mount, flushPromises } from "@vue/test-utils";
import { describe, expect, it, vi } from "vitest";
import en from "@/i18n/locales/en-US.json";
import Analysis from "@/pages/Analysis.vue";
import { useStatusStore } from "@/stores/status";
import { fullPlayerReady } from "@/services/playerTransition";

vi.mock("@/stores/library", () => ({ useLibraryStore: () => ({ initialized: true, tracks: [] }) }));
vi.mock("@/core/player", () => ({ playFrom: vi.fn() }));
vi.mock("@/components/list/SongList.vue", () => ({
  default: {
    props: ["searchQuery"],
    template: '<div data-song-list :data-search="searchQuery" />',
  },
}));

vi.mock("@/stores/status", async () => {
  const { defineStore } = await import("pinia");
  return {
    useStatusStore: defineStore("layout-test-status", {
      state: () => ({ isPlayerExpanded: false }),
    }),
  };
});
const media = vi.hoisted(() => ({ track: null as { id: string } | null }));
vi.mock("@/stores/media", () => ({ useMediaStore: () => media }));
vi.mock("@/components/player/FullPlayer/index.vue", () => ({
  __esModule: true,
  default: { template: "<div data-full-player />" },
}));
vi.mock("@/stores/settings", () => ({
  useSettingsStore: () => ({
    reducedMotion: true,
    appearance: {
      routeTransition: "none",
      seamlessTransition: false,
      layoutMode: "default",
      sidebarCollapsed: false,
    },
  }),
}));
vi.mock("@/composables/useExternalFileHandler", () => ({ useExternalFileHandler: vi.fn() }));
vi.mock("@/services/coverTransition", async () => {
  const { ref } = await import("vue");
  return { coverTransitionActive: ref(false), installCoverTransitions: vi.fn() };
});
vi.mock("@/services/playerTransition", async () => {
  const { ref } = await import("vue");
  return {
    fullPlayerReady: ref(false),
    playerTransitionActive: ref(false),
    cancelPlayerTransition: vi.fn(),
  };
});
import MainLayout from "./MainLayout.vue";

const stubs = {
  PlayerBar: true,
  SPerformanceMonitor: true,
  SideBar: true,
  NavHeader: true,
  SToast: true,
  SDialogProvider: true,
  SettingsDialog: true,
  AudioInfoDialog: true,
};

it("hides the library only once Now Playing mounts and restores it in place", async () => {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: "/", component: { template: "<button>Library</button>" } }],
  });
  await router.push("/");
  const pinia = createPinia();
  media.track = { id: "current" };
  const wrapper = mount(MainLayout, { global: { plugins: [pinia, router], stubs } });
  try {
    const status = useStatusStore(pinia);
    const shell = wrapper.get<HTMLElement>(".player-shell");
    const bar = wrapper.get<HTMLElement>("footer");
    const main = wrapper.get<HTMLElement>("main").element;
    main.scrollTop = 420;
    status.isPlayerExpanded = true;
    await nextTick();
    expect(fullPlayerReady.value).toBe(false);
    expect(shell.classes()).not.toContain("invisible");
    expect(bar.element.inert).toBe(true);
    await vi.waitFor(() => expect(fullPlayerReady.value).toBe(true));
    expect(shell.classes()).toContain("invisible");
    expect(shell.element.inert).toBe(true);
    expect(wrapper.get("[data-full-player]").element.closest("[inert]")).toBeNull();

    status.isPlayerExpanded = false;
    await nextTick();
    expect(shell.classes()).not.toContain("invisible");
    expect(shell.element.inert).toBe(false);
    expect(bar.element.inert).toBe(false);
    expect(wrapper.get("main").element).toBe(main);
    expect(main.scrollTop).toBe(420);
  } finally {
    wrapper.unmount();
    media.track = null;
  }
});

it("retains the Analysis song list and its search while visiting other pages", async () => {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      {
        path: "/",
        component: MainLayout,
        children: [
          { path: "analysis", name: "analysis", component: Analysis },
          { path: "analyze", name: "analyze", component: { template: "<div />" } },
        ],
      },
    ],
  });
  await router.push("/analysis?filter=Night");
  const wrapper = mount(RouterView, {
    global: {
      plugins: [
        createPinia(),
        router,
        createI18n({ legacy: false, locale: "en-US", messages: { "en-US": en } }),
      ],
      stubs: { ...stubs, SButton: true, IconLucideX: true },
    },
  });
  await flushPromises();
  const list = wrapper.get<HTMLElement>("[data-song-list]").element;
  list.scrollTop = 1780;
  await router.push("/analyze");
  await flushPromises();
  expect(wrapper.find("[data-song-list]").exists()).toBe(false);
  expect(list.dataset.search).toBe("Night");
  router.back();
  await flushPromises();
  expect(wrapper.get("[data-song-list]").element).toBe(list);
  expect(list.scrollTop).toBe(1780);
  wrapper.unmount();
});

describe("year route identity", () => {
  it("retains the mounted year browser across selection and history, but not unrelated detail routes", async () => {
    const mounted = vi.fn();
    const view = defineComponent({
      setup: () => {
        onMounted(mounted);
        return () => h("div", { "data-test-view": "" });
      },
    });
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        {
          path: "/",
          component: MainLayout,
          children: [
            { path: "years/local", name: "year-list", component: view },
            { path: "years/local/:year", name: "year", component: view },
            { path: "album/:id", name: "album", component: view },
          ],
        },
      ],
    });
    await router.push("/years/local");
    const wrapper = mount(RouterView, {
      global: {
        plugins: [createPinia(), router],
        stubs,
      },
    });
    await flushPromises();
    const initial = wrapper.get("[data-test-view]").element;
    await router.push("/years/local/2022");
    await flushPromises();
    await router.push("/years/local/2021");
    await flushPromises();
    router.back();
    await flushPromises();
    expect(wrapper.get("[data-test-view]").element).toBe(initial);
    expect(mounted).toHaveBeenCalledTimes(1);
    await router.push("/album/one");
    await flushPromises();
    await router.push("/album/two");
    await flushPromises();
    expect(mounted).toHaveBeenCalledTimes(3);
    wrapper.unmount();
  });
});
