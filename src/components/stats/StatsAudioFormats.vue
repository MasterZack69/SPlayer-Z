<script setup lang="ts">
import type { LibraryStats } from "@shared/types/stats";
import { isLosslessCodec } from "@/utils/quality";
import StatsDonutChart from "./StatsDonutChart.vue";

const props = defineProps<{ stats: LibraryStats | null; loading: boolean }>();
const { t } = useI18n();

/** Group Atmos mixes for display while measuring losslessness by their original codec. */
const chart = computed(() => {
  const formats: { id: string; label: string; count: number }[] = [];
  let total = 0;
  let lossless = 0;
  let atmos = 0;

  for (const { codec, count, atmosCount } of props.stats?.codecs ?? []) {
    if (!codec) continue;
    total += count;
    if (isLosslessCodec(codec)) lossless += count;
    atmos += atmosCount;
    if (count > atmosCount) {
      formats.push({ id: codec, label: codec.toUpperCase(), count: count - atmosCount });
    }
  }
  if (atmos) formats.push({ id: "dolby-atmos", label: t("quality.dolbyAtmos"), count: atmos });
  formats.sort((a, b) => b.count - a.count);

  const opacityStep = Math.min(0.14, 0.68 / Math.max(1, formats.length - 1));
  return {
    losslessPercent: total ? (lossless / total) * 100 : 0,
    formats: formats.map((format, index) => ({
      ...format,
      percent: (format.count / total) * 100,
      opacity: 0.92 - index * opacityStep,
    })),
  };
});
</script>

<template>
  <SCard radius="xl" class="flex h-60 min-w-0 flex-col gap-3">
    <div class="flex items-baseline justify-between gap-3">
      <h3 class="text-base font-semibold text-on-surface">
        {{ t("stats.audioQuality") }}
      </h3>
      <span class="text-xs text-on-surface-variant/45 tabular-nums">
        {{ loading ? "--" : t("stats.formatCount", { count: chart.formats.length }) }}
      </span>
    </div>

    <div
      v-if="!loading && chart.formats.length"
      class="mx-auto flex min-h-0 w-full max-w-[520px] flex-1 items-center gap-4"
    >
      <StatsDonutChart :segments="chart.formats">
        <span class="text-[10px] text-on-surface-variant/55">
          {{ t("stats.losslessRatio") }}
        </span>
        <span class="mt-1 text-xl font-bold leading-none text-on-surface tabular-nums">
          {{ chart.losslessPercent.toFixed(1) }}%
        </span>
      </StatsDonutChart>

      <ul
        class="grid max-h-full min-w-0 flex-1 grid-cols-[repeat(auto-fit,minmax(min(100%,7rem),1fr))] gap-x-3 gap-y-2 overflow-y-auto"
        :aria-label="t('stats.audioQuality')"
      >
        <li
          v-for="format in chart.formats"
          :key="format.id"
          class="grid min-w-0 grid-cols-[0.5rem_minmax(0,1fr)] items-center gap-2"
        >
          <span class="size-2 rounded-full bg-primary" :style="{ opacity: format.opacity }" />
          <div class="min-w-0">
            <div class="truncate text-xs font-medium text-on-surface">
              {{ format.label }}
            </div>
            <div class="truncate text-[10px] text-on-surface-variant/50 tabular-nums">
              {{ format.count }} {{ t("stats.trackUnit", format.count) }} ·
              {{ format.percent.toFixed(1) }}%
            </div>
          </div>
        </li>
      </ul>
    </div>

    <div v-else-if="loading" class="flex min-h-0 flex-1 items-center justify-center">
      <SLoading class="size-6 text-primary/60" />
    </div>

    <div
      v-else
      class="flex min-h-0 flex-1 flex-col items-center justify-center gap-2 text-on-surface-variant/40"
    >
      <IconLucideMusic class="size-7" />
      <span class="text-sm">{{ t("stats.noDataHint") }}</span>
    </div>
  </SCard>
</template>
