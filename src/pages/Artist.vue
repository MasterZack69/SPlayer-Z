<script setup lang="ts">
defineOptions({ name: "Artist" });

import { useShuffleAll } from "@/composables/useShuffleAll";
import { usePageSearch } from "@/composables/usePageSearch";
import { matchesSearch } from "@/utils/search/match";
import type { PlaybackContext, TrackSource } from "@shared/types/player";
import type { ArtistProfile, CoverItem } from "@/types/artist";
import { useLibraryStore } from "@/stores/library";
import { useSettingsStore } from "@/stores/settings";
import { useStreamingStore } from "@/stores/streaming";
import { loadArtist as loadArtistService } from "@/services/artistLoader";
import { navigateToAlbum } from "@/utils/navigate";
import SongList from "@/components/list/SongList.vue";
import { formatTime } from "@/utils/time";
import { coverTransitionActive, getCoverPreview } from "@/services/coverTransition";
import * as player from "@/core/player";
import artistFallback from "@/assets/images/artist.jpg";
import type { DropdownMenuItem } from "@/components/ui/SDropdownMenu.vue";
import IconLucideListChecks from "~icons/lucide/list-checks";

const { t } = useI18n();
const route = useRoute();
const router = useRouter();
const { appearance } = useSettingsStore();

const tabTransitionName = computed(() => {
  const transition = appearance.routeTransition;
  return transition === "none" ? "" : `route-${transition}`;
});

const source = route.params.source as TrackSource;
const id = route.params.id as string;
const artistPath = route.path;

const routeServerId = computed(() =>
  typeof route.query.serverId === "string" ? route.query.serverId : undefined,
);
const serverId = routeServerId.value;
const fallbackName = typeof route.query.name === "string" ? route.query.name : undefined;
const isCurrentArtist = computed(
  () => route.path === artistPath && routeServerId.value === serverId,
);

const artist = shallowRef<ArtistProfile | null>(null);
/** 正在加载 */
const loading = ref(false);
/** 错误信息 */
const error = ref("");
/** 取消当次加载 */
let loadAbort: AbortController | null = null;
let needsReload = false;

/** Use a track cover when no artist artwork is available. */
const fallbackTrackCover = computed(() => artist.value?.tracks.find((t) => t.cover)?.cover);
const preview = getCoverPreview(route.fullPath);
const artistName = computed(() => artist.value?.name ?? preview?.title);
const avatarSource = computed(() =>
  coverTransitionActive.value && preview
    ? preview.cover
    : (artist.value?.avatar ?? preview?.cover ?? fallbackTrackCover.value),
);

/** 折叠状态 */
const collapsed = ref(false);

const handleListScroll = (event: Event) => {
  const scrollTop = (event.target as HTMLElement).scrollTop;
  if (!collapsed.value && scrollTop > 10) {
    collapsed.value = true;
  } else if (collapsed.value && scrollTop === 0) {
    collapsed.value = false;
  }
};

/** Load artist details for the active local or streaming source, aborting any prior request. */
const loadArtist = async (): Promise<void> => {
  needsReload = false;
  collapsed.value = false;
  loadAbort?.abort();
  const myAbort = new AbortController();
  loadAbort = myAbort;
  loading.value = true;
  artist.value = null;
  error.value = "";

  try {
    await loadArtistService(source, id, {
      serverId,
      fallbackName,
      signal: myAbort.signal,
      onUpdate: (next) => {
        if (myAbort.signal.aborted) return;
        artist.value = next;
      },
    });
  } catch (err) {
    if (myAbort.signal.aborted) return;
    error.value = err instanceof Error ? err.message : String(err);
  } finally {
    if (!myAbort.signal.aborted) loading.value = false;
  }
};

const library = source === "local" ? useLibraryStore() : undefined;
const streaming = source === "streaming" ? useStreamingStore() : undefined;
if (library || streaming) {
  watch(
    () => {
      if (library) return library.tracks;
      const server = streaming?.servers.find(
        (item) => item.id === (serverId ?? streaming.activeServerId),
      );
      return server ? `${server.id}:${server.mediaRevision ?? 0}` : undefined;
    },
    () => {
      needsReload = true;
    },
  );
}

/** Load on initial activation and reload when returning with stale or missing data. */
onActivated(() => {
  if (needsReload || (!artist.value && !loading.value)) void loadArtist();
});

onBeforeUnmount(() => {
  loadAbort?.abort();
});

/** 总时长 */
const totalDuration = computed(() => {
  if (!artist.value) return "";
  const total = artist.value.tracks.reduce((sum, t) => sum + t.duration, 0);
  return total > 0 ? formatTime(total) : "";
});

const playbackContext = computed<PlaybackContext>(() => ({
  provider: source,
  originId: decodeURIComponent(id),
  originType: "artist",
  originName: artist.value?.name,
}));

/** Replace the queue with the displayed songs in their current order. */
const handlePlayAll = () => {
  if (!artist.value?.tracks.length) return;
  void player.playFrom(songListRef.value?.playbackItems ?? artist.value.tracks, {
    context: playbackContext.value,
    shuffle: false,
  });
};

const searchQuery = usePageSearch();

/** 歌曲列表引用 */
const songListRef = shallowRef<InstanceType<typeof SongList> | null>(null);

/** 更多菜单 */
const { shuffleAllItem, shuffleAll } = useShuffleAll(
  () => artist.value?.tracks ?? [],
  playbackContext,
);

const moreMenuItems = computed<DropdownMenuItem[]>(() => [
  shuffleAllItem.value,
  { key: "batchManage", label: t("songList.batch.manage"), icon: IconLucideListChecks },
]);

const handleMoreMenu = (key: string) => {
  if (key === "shuffleAll") {
    void shuffleAll();
    return;
  }
  if (key === "batchManage") songListRef.value?.enterBatch();
};

type ArtistTab = "songs" | "albums";

/** Preserve the active tab while deactivated so scrolled grids stay mounted. */
const activeTab = computed<ArtistTab>((previous) => {
  if (!isCurrentArtist.value) return previous ?? "songs";
  return route.query.tab === "albums" ? "albums" : "songs";
});

/** Update the route query tab only when this artist view owns the active route. */
const onTabSwitch = (tab: string): void => {
  if (!isCurrentArtist.value) return;
  router.replace({ query: { ...route.query, tab } });
};

watch(activeTab, (tab) => {
  if (tab === "albums") collapsed.value = true;
});

const tabs = computed(() => {
  const items = [{ key: "songs", label: t("artist.songs") }];
  if (artist.value?.albums.length) {
    items.push({ key: "albums", label: t("artist.albums") });
  }
  return items;
});

const albumItems = computed<CoverItem[]>(() => {
  if (!artist.value?.albums.length) return [];
  return artist.value.albums
    .filter((item) =>
      matchesSearch(searchQuery.value, item.title, ...(item.years ?? []).map(String)),
    )
    .map((item) => ({
      ...item,
      subtitle: [item.years?.join(" / "), t("common.totalSongs", { count: item.trackCount })]
        .filter(Boolean)
        .join(" · "),
    }));
});
</script>

<template>
  <div class="flex flex-col h-full">
    <!-- 头部信息 -->
    <div v-if="artist || preview" class="shrink-0 px-5 pb-2">
      <div
        class="flex mt-2 transition-[gap,margin] duration-300"
        :class="collapsed ? 'gap-3 mb-3' : 'gap-5 mb-4'"
      >
        <!-- 头像 -->
        <DetailCover
          :src="avatarSource"
          :fallback="preview?.cover ?? artistFallback"
          :alt="artistName"
          data-cover-hero
          class="shrink-0 rounded-full transition-[width,height] duration-300"
          :class="collapsed ? 'size-20' : 'size-40'"
        />
        <!-- 信息 -->
        <div class="flex-1 flex flex-col min-w-0 py-1">
          <div
            class="flex flex-col transition-[gap] duration-300"
            :class="collapsed ? 'gap-0.5' : 'gap-2'"
          >
            <h1
              class="font-bold text-on-surface truncate lh-normal transition-[font-size,line-height] duration-300"
              :class="collapsed ? 'text-xl' : 'text-3xl'"
            >
              {{ artistName }}
            </h1>
            <div
              class="grid transition-[grid-template-rows,opacity] duration-300"
              :class="collapsed ? 'grid-rows-[0fr] opacity-0' : 'grid-rows-[1fr] opacity-100'"
            >
              <div
                class="overflow-hidden flex items-center gap-3 text-sm leading-none text-on-surface-variant/50"
              >
                <span class="flex items-center gap-1">
                  <IconLucideListMusic class="shrink-0" />
                  {{
                    t("common.totalSongs", {
                      count: artist?.trackCount ?? preview?.trackCount ?? 0,
                    })
                  }}
                </span>
                <span v-if="artist?.albumCount" class="flex items-center gap-1">
                  <IconLucideDisc3 class="shrink-0" />
                  {{ t("common.totalAlbums", { count: artist.albumCount }) }}
                </span>
                <span v-if="totalDuration" class="flex items-center gap-1">
                  <IconLucideHourglass class="shrink-0" />
                  {{ t("collection.totalDuration", { time: totalDuration }) }}
                </span>
              </div>
            </div>
          </div>
          <!-- 操作栏 -->
          <div class="mt-auto flex items-center justify-between gap-4">
            <div class="flex items-center gap-3">
              <SButton
                type="primary"
                variant="secondary"
                round
                :disabled="!artist?.tracks.length || activeTab !== 'songs'"
                @click="handlePlayAll"
              >
                <template #icon>
                  <IconLucidePlay />
                </template>
                {{ t("common.playAll") }}
              </SButton>
              <SDropdownMenu
                :items="moreMenuItems"
                :disabled="!artist || activeTab !== 'songs'"
                align="start"
                @select="handleMoreMenu"
              >
                <template #trigger>
                  <SButton variant="secondary" circle :disabled="!artist || activeTab !== 'songs'">
                    <template #icon>
                      <IconLucideEllipsis />
                    </template>
                  </SButton>
                </template>
              </SDropdownMenu>
            </div>
          </div>
        </div>
      </div>
      <!-- Tab 切换 -->
      <STabs
        :model-value="activeTab"
        :tabs="tabs"
        type="bar"
        size="large"
        @update:model-value="onTabSwitch"
      />
    </div>
    <Transition name="fade" mode="out-in" :duration="150">
      <div
        v-if="artist && artist.tracks.length > 0"
        :key="artist.id"
        class="flex-1 min-h-0 flex flex-col"
      >
        <Transition :name="tabTransitionName" mode="out-in">
          <!-- 歌曲列表 -->
          <div v-if="activeTab === 'songs'" key="songs" class="flex-1 min-h-0">
            <SongList
              ref="songListRef"
              :items="artist.tracks"
              :search-query="searchQuery"
              :source="source"
              :playback-context="playbackContext"
              enable-sort
              sort-key="artist"
              @scroll="handleListScroll"
              @change="loadArtist"
            />
          </div>
          <!-- 专辑网格 -->
          <div v-else-if="activeTab === 'albums'" key="albums" class="flex-1 min-h-0">
            <CoverList
              :items="albumItems"
              :padding-x="20"
              :padding-bottom="24"
              @click="
                (item) =>
                  navigateToAlbum(item.title, {
                    source,
                    albumId: item.id,
                    serverId,
                  })
              "
            />
          </div>
        </Transition>
      </div>
      <!-- 加载中 -->
      <div v-else-if="loading" key="loading" class="flex-1 flex items-center justify-center">
        <div class="text-center text-on-surface-variant/60">
          <SLoading class="text-4xl text-primary/70 mb-4 mx-auto block" />
          <div class="text-sm">{{ t("common.loading") }}</div>
        </div>
      </div>
      <!-- 错误态 -->
      <div v-else-if="error" key="error" class="flex-1 flex items-center justify-center px-6">
        <div class="text-center text-red-500/85">
          <IconLucideTriangleAlert class="size-14 mx-auto mb-4 opacity-50" />
          <div class="text-sm font-medium mb-1">{{ t("search.errorTitle") }}</div>
          <div class="text-xs opacity-80 break-all max-w-xs mb-4">{{ error }}</div>
          <SButton type="primary" variant="secondary" @click="loadArtist">
            <template #icon><IconLucideRefreshCw /></template>
            {{ t("common.retry") }}
          </SButton>
        </div>
      </div>
      <!-- 空状态 -->
      <div v-else-if="artist" key="empty" class="flex-1 flex items-center justify-center">
        <div class="text-center text-on-surface-variant/50">
          <IconLucideMusic class="size-12 mx-auto mb-3 opacity-30" />
          <div class="text-sm">{{ t("collection.empty") }}</div>
        </div>
      </div>
    </Transition>
  </div>
</template>
