<script setup lang="ts">
import SongList from "@/components/list/SongList.vue";
import type { DropdownMenuItem } from "@/components/ui/SDropdownMenu.vue";
import { usePageSearch } from "@/composables/usePageSearch";
import { useShuffleAll } from "@/composables/useShuffleAll";
import { useLibraryStore } from "@/stores/library";
import { analysisTrack, selectedVerdicts } from "@/services/analysisSelection";
import {
  analysisProgress,
  analysisRevision,
  getAnalysisSummary,
  toggleLibraryAnalysis,
  verdictCategory,
  analysisSummaries,
} from "@/services/libraryAnalysis";
import { analysisKey } from "@shared/types/analysis";
import type { PlaybackContext, Track } from "@shared/types/player";
import IconLucideListChecks from "~icons/lucide/list-checks";

defineOptions({ name: "Analysis" });

const { t, tm } = useI18n();
const library = useLibraryStore();
const route = useRoute();
const router = useRouter();
const filter = usePageSearch();
const searchQuery = computed<string>((previous = "") =>
  route.name === "analysis" ? filter.value : previous,
);
const playbackContext = computed<PlaybackContext>(() => ({
  originId: "analysis",
  originType: "page",
  originName: t("analysis.libraryTitle"),
}));
onMounted(() => {
  if (!library.initialized) void library.load();
});
const categories = computed(() => Object.keys(tm("analysis.verdicts")));
const rows = computed(() => library.tracks.map((track) => ({ track, key: analysisKey(track) })));
watch(
  () => library.initialized && rows.value,
  async (entries, _, onCleanup) => {
    if (!entries) return;
    let cancelled = false;
    onCleanup(() => {
      cancelled = true;
    });
    const revision = analysisRevision;
    const missing = entries.filter(({ key }) => !analysisSummaries.has(key));
    for (let offset = 0; offset < missing.length; offset += 128) {
      const ids = missing.slice(offset, offset + 128).map(({ track }) => track.id);
      const saved = await window.api.analysis.restore(ids).catch(() => null);
      if (cancelled || revision !== analysisRevision || !saved) return;
      for (const [key, summary] of saved) {
        if (!analysisSummaries.has(key)) {
          analysisSummaries.set(key, { ...summary, verdict: verdictCategory(summary.verdict) });
        }
      }
    }
  },
  { immediate: true },
);
const analysisPercent = computed(() => {
  if (!analysisProgress.value) return 0;
  const { completed, total } = analysisProgress.value;
  return Math.round((completed / total) * 100);
});
const counts = computed(() => {
  const totals = new Map<string, number>();
  for (const { key } of rows.value) {
    const verdict = analysisSummaries.get(key)?.verdict ?? "unchecked";
    totals.set(verdict, (totals.get(verdict) ?? 0) + 1);
  }
  return totals;
});
const visible = computed(() =>
  selectedVerdicts.size
    ? rows.value
        .filter(({ key }) =>
          selectedVerdicts.has(analysisSummaries.get(key)?.verdict ?? "unchecked"),
        )
        .map((row) => row.track)
    : library.tracks,
);
const songListRef = shallowRef<InstanceType<typeof SongList> | null>(null);
const playbackItems = computed(() => songListRef.value?.playbackItems ?? visible.value);
const { shuffleAllItem, shuffleAll } = useShuffleAll(playbackItems, playbackContext);
const moreMenuItems = computed<DropdownMenuItem[]>(() => [
  shuffleAllItem.value,
  {
    key: "batchManage",
    label: t("songList.batch.manage"),
    icon: IconLucideListChecks,
    disabled: !playbackItems.value.length,
  },
]);

/**
 * Apply a menu action to the filtered song list.
 * @param key - Selected menu action.
 */
function handleMoreMenu(key: string) {
  if (key === "shuffleAll") void shuffleAll();
  else if (key === "batchManage") songListRef.value?.enterBatch();
}

/**
 * Start a new scan of the selection without interrupting an existing scan.
 * @param tracks - Selected tracks in display order.
 * @param exit - Leave batch mode once the analyzer has copied the selection.
 */
function analyzeSelected(tracks: Track[], exit: () => void) {
  if (analysisProgress.value || !tracks.length) return;
  void toggleLibraryAnalysis(tracks);
  exit();
}

/**
 * Toggle a verdict filter for the analysis list.
 * @param verdict - Verdict category to select or clear.
 */
function toggle(verdict: string) {
  if (selectedVerdicts.has(verdict)) selectedVerdicts.delete(verdict);
  else selectedVerdicts.add(verdict);
}
/**
 * Open the spectrum report for the selected song.
 * @param track - Song selected through its verdict.
 */
function open(track: Track) {
  analysisTrack.value = track;
  void router.push({ name: "analyze" });
}
/**
 * Display the current verdict or failure for a library row.
 * @param track - Track displayed in the row.
 * @returns Localized result, or a dash for an unprocessed track.
 */
function label(track: Track) {
  const verdict = getAnalysisSummary(track)?.verdict;
  return verdict ? t("analysis.verdicts." + verdict) : "—";
}
</script>
<template>
  <section class="h-full flex flex-col">
    <header class="shrink-0 px-5 pb-2">
      <h1 class="mt-2 mb-4 text-3xl font-bold text-on-surface text-balance">
        {{ t("analysis.libraryTitle") }}
      </h1>
      <div class="flex flex-wrap gap-2 items-center">
        <SButton
          type="primary"
          variant="secondary"
          round
          :disabled="!analysisProgress && !rows.length"
          :aria-disabled="analysisProgress?.state === 'pausing' || undefined"
          @click="toggleLibraryAnalysis(library.tracks)"
        >
          <template v-if="analysisProgress" #icon>
            <IconLucidePlay v-if="analysisProgress.state === 'paused'" aria-hidden="true" />
            <IconLucidePause v-else-if="analysisProgress.state === 'running'" aria-hidden="true" />
            <SLoading v-else aria-hidden="true" />
          </template>
          <template v-if="analysisProgress">
            <span>{{ t(`analysis.${analysisProgress.state}`) }}</span>
            <span class="tabular-nums">
              {{ analysisProgress.completed }}/{{ analysisProgress.total }}
            </span>
            <span class="tabular-nums">{{ analysisPercent }}%</span>
          </template>
          <template v-else>{{ t("analysis.analyzeAll") }}</template>
        </SButton>
        <SDropdownMenu :items="moreMenuItems" align="start" @select="handleMoreMenu">
          <template #trigger>
            <SButton variant="secondary" circle :aria-label="t('common.more')">
              <template #icon><IconLucideEllipsis /></template>
            </SButton>
          </template>
        </SDropdownMenu>
        <SButton
          v-for="v in categories"
          :key="v"
          round
          :variant="selectedVerdicts.has(v) ? 'filled' : 'secondary'"
          :type="selectedVerdicts.has(v) ? 'primary' : 'default'"
          :aria-pressed="selectedVerdicts.has(v)"
          @click="toggle(v)"
        >
          {{ t("analysis.verdicts." + v) }}: ({{ counts.get(v) ?? 0 }})
          <IconLucideX v-if="selectedVerdicts.has(v)" class="size-3" aria-hidden="true" />
        </SButton>
      </div>
    </header>
    <div class="min-h-0 flex-1">
      <SongList
        ref="songListRef"
        :items="visible"
        :search-query="searchQuery"
        :playback-context="playbackContext"
        analysis-layout
        enable-sort
        sort-key="analysis"
        @analysis-select="open"
      >
        <template #batchActions="{ tracks, exit }">
          <SButton
            variant="ghost"
            size="small"
            :disabled="!tracks.length || !!analysisProgress"
            @click="analyzeSelected(tracks, exit)"
          >
            <template #icon><IconLucideAudioLines class="size-3.5" /></template>
            <span>{{ t("songList.context.analyze") }}</span>
          </SButton>
        </template>
        <template #verdict="{ track }">{{ label(track) }}</template>
      </SongList>
    </div>
  </section>
</template>
