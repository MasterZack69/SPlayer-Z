<script setup lang="ts">
import { analysisKey, type AudioAnalysis } from "@shared/types/analysis";
import * as player from "@/core/player";
import { useFloatingPlayerBar } from "@/composables/useFloatingPlayerBar";
import { requestAnalysis, verdictCategory } from "@/services/libraryAnalysis";
import { analysisTrack } from "@/services/analysisSelection";
import { useLibraryStore } from "@/stores/library";
import { useMediaStore } from "@/stores/media";
import { useSettingsStore } from "@/stores/settings";
import { useStatusStore } from "@/stores/status";
import { computeMasteringScore } from "@shared/utils/analysis";
import {
  formatBitRate,
  formatClock,
  formatCodecName,
  formatFrequency,
  formatLevel,
  formatSampleCount,
  isAnalysisLossless,
} from "@/utils/analysis";
import { getDolbyFormatKey } from "@/utils/quality";
import type { TabItem } from "@/components/ui/STabs.vue";
import AnalysisChannels from "@/components/analysis/AnalysisChannels.vue";
import AnalysisLevels from "@/components/analysis/AnalysisLevels.vue";
import AnalysisSpectrogram from "@/components/analysis/AnalysisSpectrogram.vue";

defineOptions({ name: "AnalyzePage" });

type AnalysisSection = "overview" | "levels" | "channels" | "spectrogram";

const { t } = useI18n();
const library = useLibraryStore();
const media = useMediaStore();
const settings = useSettingsStore();
const status = useStatusStore();
const { isFloatingBar } = useFloatingPlayerBar();

const result = shallowRef<AudioAnalysis | null>(null);
const loading = ref(false);
const error = ref("");
const activeSection = ref<AnalysisSection>("overview");
let requestId = 0;

const track = analysisTrack;
const isCurrent = computed(() => media.track?.id === track.value?.id);
const isPlaying = computed(() => isCurrent.value && status.isPlaying);
const artist = computed(() => track.value?.artists.map((item) => item.name).join(" / ") || "—");
const category = computed(() => result.value && verdictCategory(result.value.verdict));

const verdictTagType = computed(() => {
  switch (category.value) {
    case "genuine":
    case "dolbyAtmos":
      return "success" as const;
    case "damaged":
    case "lossySource":
    case "upsampled":
      return "error" as const;
    case "possibleLossySource":
      return "warning" as const;
    default:
      return "default" as const;
  }
});

const verdictDetail = computed(() => {
  const data = result.value;
  if (!data) return "";
  if (category.value === "dolbyAtmos") {
    const format = getDolbyFormatKey(data.codec);
    return t("analysis.verdictDetails.dolbyAtmos", {
      format: format ? t(format) : data.codec.toUpperCase(),
    });
  }
  if (category.value === "genuine" && data.cutoffHz) {
    return t("analysis.contentReaches", { frequency: formatFrequency(data.cutoffHz) });
  }
  return t("analysis.verdictDetails." + category.value);
});

const evidenceLevel = computed(() => {
  const score = result.value?.verdictConfidence ?? 0;
  if (score >= 80) return t("analysis.evidenceLevels.strong");
  if (score >= 55) return t("analysis.evidenceLevels.moderate");
  return t("analysis.evidenceLevels.limited");
});

const showEvidenceCard = computed(() => {
  const data = result.value;
  return (
    !!data &&
    data.verdict !== "damaged" &&
    data.verdict !== "inconclusive" &&
    data.verdictConfidence > 0
  );
});

const channelLayout = computed(() => {
  const count = result.value?.channels ?? 0;
  if (count === 1) return t("analysis.channelLabelMono");
  if (count === 2) return t("analysis.channelLabelStereo");
  return String(count);
});

const decodedSummary = computed(() => {
  const data = result.value;
  if (!data) return "—";
  const layout =
    data.channels === 1
      ? t("analysis.layoutMono")
      : data.channels === 2
        ? t("analysis.layoutStereo")
        : t("analysis.layoutChannels", { count: data.channels });
  return t("analysis.decodedSummary", {
    rate: formatFrequency(data.sampleRate),
    layout,
  });
});

const headerTags = computed(() => {
  const data = result.value;
  if (!data) return [];
  const tags: Array<{ label: string; type: "primary" | "default" }> = [
    {
      label: formatCodecName(data.codec),
      type: isAnalysisLossless(data.codec) ? "primary" : "default",
    },
    { label: formatFrequency(data.sampleRate), type: "default" },
  ];
  if (data.bitDepth > 0) tags.push({ label: `${data.bitDepth}-bit`, type: "default" });
  tags.push({
    label:
      data.channels === 1
        ? t("analysis.layoutMono")
        : data.channels === 2
          ? t("analysis.layoutStereo")
          : t("analysis.layoutChannels", { count: data.channels }),
    type: "default",
  });
  return tags;
});

const summaryCards = computed(() => {
  const data = result.value;
  if (!data) return [];
  const over = data.truePeakDbtp > 0;
  return [
    {
      key: "dynamicRange",
      label: t("analysis.levels.dynamicRange"),
      value: formatLevel(Math.abs(data.peakDb - data.rmsDb), 2),
      unit: "dB",
      alert: false,
    },
    {
      key: "loudness",
      label: t("analysis.levels.loudness"),
      value: data.lufs !== undefined ? formatLevel(data.lufs, 1) : "—",
      unit: "LUFS",
      alert: false,
    },
    {
      key: "truePeak",
      label: t("analysis.levels.truePeak"),
      value: `${over ? "+" : ""}${formatLevel(data.truePeakDbtp, 2)}`,
      unit: "dBTP",
      alert: over,
    },
  ];
});

const PITCH_NAMES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];

const masteringScore = computed(() => (result.value ? computeMasteringScore(result.value) : null));
const masteringRows = computed(() => {
  const mastering = masteringScore.value;
  if (!mastering) return [];
  return [
    {
      label: t("analysis.mastering.dynamics"),
      value: `${mastering.dynamics}/50`,
      percent: (mastering.dynamics / 50) * 100,
    },
    {
      label: t("analysis.mastering.headroom"),
      value: `${mastering.headroom}/25`,
      percent: (mastering.headroom / 25) * 100,
    },
    {
      label: t("analysis.mastering.clipping"),
      value: `${mastering.clipping}/25`,
      percent: (mastering.clipping / 25) * 100,
    },
  ];
});

const musicReadings = computed(() => {
  const music = result.value?.music;
  if (!music) return [];
  const key =
    music.pitchClass !== undefined && PITCH_NAMES[music.pitchClass]
      ? `${PITCH_NAMES[music.pitchClass]} ${t(music.minor ? "analysis.music.minor" : "analysis.music.major")}`
      : "—";
  return [
    {
      label: t("analysis.music.bpm"),
      value: music.bpm !== undefined ? String(Math.round(music.bpm)) : "—",
    },
    { label: t("analysis.music.key"), value: key },
  ];
});

const formatRows = computed(() => {
  const data = result.value;
  if (!data) return [];
  const rows = [
    { label: t("analysis.codec"), value: formatCodecName(data.codec) },
    { label: t("analysis.sampleRate"), value: formatFrequency(data.sampleRate) },
    { label: t("analysis.channels"), value: channelLayout.value },
    {
      label: t("analysis.bitDepth"),
      value: data.bitDepth > 0 ? `${data.bitDepth}-bit` : "—",
    },
    { label: t("analysis.bitRate"), value: formatBitRate(data.bitRate) },
    { label: t("analysis.duration"), value: formatClock(data.durationMs) },
    { label: t("analysis.nyquist"), value: formatFrequency(data.sampleRate / 2) },
    { label: t("analysis.decodedPcm"), value: decodedSummary.value },
  ];
  if (data.encoder) rows.push({ label: t("analysis.encoder"), value: data.encoder });
  if (data.framesPerChannel > 0) {
    rows.push({ label: t("analysis.samples"), value: formatSampleCount(data.framesPerChannel) });
  }
  rows.push({
    label: t("analysis.upperBand"),
    value: data.upperBandHz ? formatFrequency(data.upperBandHz) : "—",
  });
  return rows;
});

const sectionTabs = computed<TabItem[]>(() => {
  const tabs: TabItem[] = [
    { key: "overview", label: t("analysis.tabs.overview") },
    { key: "levels", label: t("analysis.tabs.levels") },
  ];
  if ((result.value?.channels ?? 0) > 1) {
    tabs.push({ key: "channels", label: t("analysis.tabs.channels") });
  }
  tabs.push({ key: "spectrogram", label: t("analysis.tabs.spectrogram") });
  return tabs;
});

/**
 * Switch the active analysis report section.
 * @param key - Target tab identifier.
 */
const selectSection = (key: string): void => {
  activeSection.value = key as AnalysisSection;
};

watch(
  track,
  async (selected) => {
    const current = ++requestId;
    result.value = null;
    error.value = "";
    activeSection.value = "overview";
    if (!selected) return;
    loading.value = true;
    try {
      const indexed =
        selected.source === "local" &&
        library.tracks.some(
          (item) => item.id === selected.id && analysisKey(item) === analysisKey(selected),
        );
      const measured = indexed
        ? await requestAnalysis(selected, window.api.analysis.analyze)
        : await window.api.analysis.analyze(toRaw(selected));
      if (current !== requestId) return;
      result.value = measured;
    } catch {
      if (current === requestId) error.value = t("analysis.failed");
    } finally {
      if (current === requestId) loading.value = false;
    }
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  requestId++;
});
</script>

<template>
  <div class="h-full overflow-auto text-on-surface">
    <div
      class="mx-auto flex max-w-[1200px] flex-col gap-5 px-6 pt-6"
      :class="isFloatingBar ? 'pb-28' : 'pb-10'"
    >
      <header>
        <h1 class="text-3xl font-bold text-on-surface text-balance">{{ t("analysis.title") }}</h1>
      </header>

      <SCard
        v-if="!track"
        radius="xl"
        class="flex min-h-60 items-center justify-center text-center"
      >
        <p class="text-sm text-on-surface-variant">{{ t("analysis.noTrack") }}</p>
      </SCard>

      <template v-else>
        <SCard radius="xl" size="large" class="track-meta">
          <div class="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
            <div class="flex min-w-0 items-center gap-3.5">
              <button
                type="button"
                class="group relative grid size-14 shrink-0 cursor-pointer place-items-center overflow-hidden rounded-lg border-none bg-on-surface/8 text-on-surface-variant focus-visible:ring-2 focus-visible:ring-primary"
                :aria-label="
                  t(isPlaying ? 'songList.pauseTrack' : 'songList.playTrack', {
                    title: track.title,
                  })
                "
                @click="isCurrent ? player.togglePlay() : player.playNow(track)"
              >
                <img
                  v-if="track.cover"
                  :src="track.cover"
                  class="size-full object-cover"
                  alt=""
                  decoding="async"
                />
                <IconLucideMusic2
                  v-else
                  class="size-7 group-hover:opacity-0 group-focus-visible:opacity-0"
                  aria-hidden="true"
                />
                <span
                  class="absolute inset-0 grid place-items-center bg-black/50 text-white opacity-0 transition-opacity duration-200 group-hover:opacity-100 group-focus-visible:opacity-100"
                  aria-hidden="true"
                >
                  <IconLucidePause v-if="isPlaying" class="size-5" />
                  <IconLucidePlay v-else class="size-5" />
                </span>
              </button>
              <div class="min-w-0">
                <div class="flex min-w-0 items-center gap-1.5">
                  <h2 class="truncate text-lg font-semibold text-on-surface" :title="track.title">
                    {{ track.title }}
                  </h2>
                  <IconSpExplicit
                    v-if="track.explicit && !settings.preset.hideExplicitTag"
                    :aria-label="t('songList.explicitTagLabel')"
                    class="size-4 shrink-0 text-on-surface-variant/60"
                  />
                </div>
                <p class="mt-0.5 truncate text-sm text-on-surface-variant/75">
                  {{ artist }}
                  <template v-if="track.album">· {{ track.album.name }}</template>
                </p>
              </div>
            </div>

            <div v-if="headerTags.length" class="flex shrink-0 flex-wrap gap-1.5">
              <STag
                v-for="chip in headerTags"
                :key="chip.label"
                :type="chip.type"
                variant="soft"
                size="small"
                round
              >
                {{ chip.label }}
              </STag>
            </div>
          </div>
        </SCard>

        <SCard
          v-if="loading"
          radius="xl"
          class="flex min-h-60 flex-col items-center justify-center gap-2.5 text-center"
        >
          <div class="loading-bars mb-2 flex h-10 items-center gap-1" aria-hidden="true">
            <span v-for="index in 7" :key="index" class="h-5 w-1.5 rounded-full bg-primary" />
          </div>
          <p class="text-sm font-semibold text-on-surface">{{ t("analysis.loading") }}</p>
          <p class="text-xs text-on-surface-variant/80">{{ t("analysis.loadingDetail") }}</p>
        </SCard>

        <SCard
          v-else-if="error"
          radius="xl"
          class="flex min-h-60 items-center justify-center text-center"
        >
          <p class="text-sm text-on-surface-variant">{{ error }}</p>
        </SCard>

        <template v-else-if="result">
          <SCard radius="xl" size="large" class="verdict-card" :aria-label="t('analysis.verdict')">
            <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div class="min-w-0">
                <span class="text-xs font-medium text-on-surface-variant/80">
                  {{ t("analysis.verdict") }}
                </span>
                <h2 class="mt-1 text-xl font-bold text-on-surface">
                  {{ t("analysis.verdicts." + category) }}
                </h2>
                <p class="mt-1 max-w-3xl text-sm leading-relaxed text-on-surface-variant">
                  {{ verdictDetail }}
                </p>
                <p
                  v-if="result.verdict !== 'damaged' && result.wrongExtension"
                  class="mt-1.5 text-sm text-amber-600 dark:text-amber-400"
                >
                  {{
                    t("analysis.wrongExtension", {
                      extension: result.wrongExtension,
                      codec: result.codec.toUpperCase(),
                    })
                  }}
                </p>
              </div>
              <div
                v-if="
                  (result.verdict !== 'damaged' && result.cutoffHz) ||
                  (result.verdict !== 'damaged' &&
                    result.verdictConfidence &&
                    result.sectionsJudged) ||
                  result.verdictConfidence
                "
                class="flex shrink-0 flex-wrap gap-2 text-xs text-on-surface-variant tabular-nums sm:flex-col sm:items-end"
              >
                <span v-if="result.verdict !== 'damaged' && result.cutoffHz">
                  {{
                    t(
                      category === "genuine" || category === "dolbyAtmos"
                        ? "analysis.observedEdge"
                        : "analysis.cutoff",
                    )
                  }}
                  · {{ formatFrequency(result.cutoffHz) }}
                </span>
                <span
                  v-if="
                    result.verdict !== 'damaged' &&
                    result.verdictConfidence &&
                    result.sectionsJudged
                  "
                >
                  {{ t("analysis.sections") }} · {{ result.sectionsAgreeing }}/{{
                    result.sectionsJudged
                  }}
                </span>
                <span v-if="result.verdictConfidence">
                  {{ t("analysis.confidence") }} · {{ evidenceLevel }}
                </span>
              </div>
            </div>
          </SCard>

          <section
            class="summary-stats grid grid-cols-1 gap-4 sm:grid-cols-3"
            :aria-label="t('analysis.measurements')"
          >
            <SCard
              v-for="card in summaryCards"
              :key="card.key"
              radius="xl"
              size="large"
              :class="card.alert ? '!border-red-500/30 !bg-red-500/8' : ''"
            >
              <div class="flex items-baseline gap-1.5">
                <span
                  class="text-3xl font-bold leading-none tabular-nums"
                  :class="card.alert ? 'text-red-500' : 'text-on-surface'"
                >
                  {{ card.value }}
                </span>
                <span class="text-sm font-medium text-on-surface-variant/75">
                  {{ card.unit }}
                </span>
              </div>
              <div class="mt-1.5 text-xs text-on-surface-variant/70">{{ card.label }}</div>
            </SCard>
          </section>

          <STabs
            :model-value="activeSection"
            :tabs="sectionTabs"
            type="segment"
            size="large"
            round
            animated
            @update:model-value="selectSection"
          >
            <template #overview>
              <div class="flex flex-col gap-4" data-overview-panel>
                <SCard v-if="showEvidenceCard" radius="xl" size="large">
                  <template #header>
                    <div class="flex items-center gap-2.5">
                      <span
                        class="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-on-surface/8 text-primary"
                        aria-hidden="true"
                      >
                        <IconLucideShieldCheck class="size-4" />
                      </span>
                      <h3 class="text-base font-semibold text-on-surface">
                        {{ t("analysis.confidence") }}
                      </h3>
                    </div>
                  </template>
                  <template #header-extra>
                    <STag :type="verdictTagType" variant="soft" size="small" round>
                      {{ evidenceLevel }}
                    </STag>
                  </template>
                  <div class="flex flex-col gap-2.5 pt-1">
                    <div class="h-2 w-full overflow-hidden rounded-full bg-on-surface/10">
                      <div
                        class="h-full rounded-full bg-primary transition-[width] duration-300"
                        :style="{
                          width: `${Math.min(100, Math.max(0, result.verdictConfidence))}%`,
                        }"
                      />
                    </div>
                    <p class="text-xs leading-relaxed text-on-surface-variant/80">
                      {{ t("analysis.evidenceCaption") }}
                    </p>
                  </div>
                </SCard>

                <SCard v-if="masteringScore" radius="xl" size="large" data-mastering-card>
                  <template #header>
                    <div class="flex items-center gap-2.5">
                      <span
                        class="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-on-surface/8 text-primary"
                        aria-hidden="true"
                      >
                        <IconLucideStar class="size-4" />
                      </span>
                      <h3 class="text-base font-semibold text-on-surface">
                        {{ t("analysis.mastering.title") }}
                      </h3>
                    </div>
                  </template>
                  <template #header-extra>
                    <STag type="default" variant="soft" size="small" round class="tabular-nums">
                      {{ masteringScore.score }}/100
                    </STag>
                  </template>
                  <div class="flex flex-col gap-3 pt-1">
                    <div
                      v-for="row in masteringRows"
                      :key="row.label"
                      class="flex items-center gap-3 text-sm"
                    >
                      <span class="w-24 shrink-0 text-on-surface-variant">{{ row.label }}</span>
                      <div class="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-on-surface/10">
                        <div
                          class="h-full rounded-full bg-primary transition-[width] duration-300"
                          :style="{ width: `${row.percent}%` }"
                        />
                      </div>
                      <span
                        class="w-14 shrink-0 text-right font-semibold text-on-surface tabular-nums"
                      >
                        {{ row.value }}
                      </span>
                    </div>
                    <p class="pt-0.5 text-xs leading-relaxed text-on-surface-variant/80">
                      {{ t("analysis.mastering.note") }}
                    </p>
                  </div>
                </SCard>

                <SCard v-if="musicReadings.length" radius="xl" size="large" data-music-card>
                  <template #header>
                    <div class="flex items-center gap-2.5">
                      <span
                        class="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-on-surface/8 text-primary"
                        aria-hidden="true"
                      >
                        <IconLucideMusic2 class="size-4" />
                      </span>
                      <h3 class="text-base font-semibold text-on-surface">
                        {{ t("analysis.music.title") }}
                      </h3>
                    </div>
                  </template>
                  <div class="grid grid-cols-2 gap-x-6 gap-y-3 pt-1">
                    <div v-for="item in musicReadings" :key="item.label" class="min-w-0">
                      <div class="text-xs text-on-surface-variant/75">{{ item.label }}</div>
                      <div class="mt-0.5 text-lg font-semibold text-on-surface tabular-nums">
                        {{ item.value }}
                      </div>
                    </div>
                  </div>
                </SCard>

                <SCard radius="xl" size="large">
                  <template #header>
                    <div class="flex items-center gap-2.5">
                      <span
                        class="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-on-surface/8 text-primary"
                        aria-hidden="true"
                      >
                        <IconLucideFileAudio class="size-4" />
                      </span>
                      <h3 class="text-base font-semibold text-on-surface">
                        {{ t("analysis.format") }}
                      </h3>
                    </div>
                  </template>
                  <div class="grid grid-cols-1 gap-x-8 pt-1 md:grid-cols-2">
                    <div
                      v-for="row in formatRows"
                      :key="row.label"
                      class="flex items-baseline justify-between gap-4 border-b border-on-surface/8 py-2.5 text-sm"
                    >
                      <span class="text-on-surface-variant">{{ row.label }}</span>
                      <strong class="text-right font-medium text-on-surface tabular-nums">
                        {{ row.value }}
                      </strong>
                    </div>
                  </div>
                </SCard>
              </div>
            </template>

            <template #levels>
              <AnalysisLevels :analysis="result" />
            </template>

            <template v-if="result.channels > 1" #channels>
              <AnalysisChannels :analysis="result" />
            </template>

            <template #spectrogram>
              <AnalysisSpectrogram :analysis="result" />
            </template>
          </STabs>
        </template>
      </template>
    </div>
  </div>
</template>

<style scoped>
.loading-bars span {
  animation: pulse 1.1s ease-in-out infinite alternate;
}
.loading-bars span:nth-child(2n) {
  animation-delay: 0.2s;
}
.loading-bars span:nth-child(3n) {
  animation-delay: 0.4s;
}
@keyframes pulse {
  to {
    height: 2.25rem;
    opacity: 0.35;
  }
}
@media (prefers-reduced-motion: reduce) {
  .loading-bars span {
    animation: none;
  }
}
</style>
