<script setup lang="ts">
import type { AudioAnalysis } from "@shared/types/analysis";
import { formatClock, formatGainDb, formatLevel, isAnalysisLossless } from "@/utils/analysis";
import AnalysisStereoCard from "./AnalysisStereoCard.vue";

const props = defineProps<{
  /** Completed track analysis payload. */
  analysis: AudioAnalysis;
}>();

const { t } = useI18n();

const chartViewport = useTemplateRef<HTMLElement>("chartViewport");
const { width: measuredWidth } = useElementSize(chartViewport);
const chartWidth = computed(() => Math.max(240, measuredWidth.value || 640));
const chartHeight = 148;
const pickedIndex = ref(-1);

const timeline = computed(() => props.analysis.timeline);
const loudestIndex = computed(() => {
  const data = timeline.value;
  if (!data?.loudness.length) return -1;
  let bestIndex = -1;
  let bestValue = -Infinity;
  for (let i = 0; i < data.loudness.length; i++) {
    if (data.loudness[i] > bestValue) {
      bestValue = data.loudness[i];
      bestIndex = i;
    }
  }
  return bestValue > -69.9 ? bestIndex : -1;
});
const selectedIndex = computed(() =>
  pickedIndex.value >= 0 ? pickedIndex.value : loudestIndex.value,
);
const clipSliceCount = computed(
  () => timeline.value?.clips.reduce((sum, count) => sum + (count > 0 ? 1 : 0), 0) ?? 0,
);
const yBounds = computed(() => {
  const audible = timeline.value?.loudness.filter((value) => value > -69.9) ?? [];
  const minDb = audible.length
    ? Math.max(-70, Math.trunc((Math.min(...audible) - 6) / 10) * 10 - 10)
    : -60;
  return { minDb, maxDb: 0 };
});

const chartGeometry = computed(() => {
  const data = timeline.value;
  if (!data?.loudness.length) return null;
  const count = data.loudness.length;
  const { minDb, maxDb } = yBounds.value;
  const xOf = (index: number): number => ((index + 0.5) / count) * chartWidth.value;
  const yOf = (db: number): number => {
    const ratio = Math.max(0, Math.min(1, (db - minDb) / (maxDb - minDb)));
    return chartHeight * (1 - ratio);
  };
  let peakArea = `M 0 ${chartHeight}`;
  let loudnessLine = "";
  const clipTicks: number[] = [];
  for (let i = 0; i < count; i++) {
    const x = xOf(i);
    peakArea += ` L ${x} ${yOf(data.peakDb[i])}`;
    loudnessLine += `${i === 0 ? "M" : " L"} ${x} ${yOf(data.loudness[i])}`;
    if (data.clips[i] > 0) clipTicks.push(x);
  }
  peakArea += ` L ${chartWidth.value} ${chartHeight} Z`;
  const active = selectedIndex.value;
  return {
    peakArea,
    loudnessLine,
    clipTicks,
    marker: active >= 0 ? { x: xOf(active), y: yOf(data.loudness[active]), index: active } : null,
  };
});

const selectedReadout = computed(() => {
  const data = timeline.value;
  const index = selectedIndex.value;
  if (!data || index < 0 || index >= data.loudness.length) return null;
  const timeMs = ((index + 0.5) / data.loudness.length) * props.analysis.durationMs;
  const time = formatClock(timeMs);
  const loudnessDb = data.loudness[index];
  return {
    timeLabel: pickedIndex.value >= 0 ? time : t("analysis.levels.loudestPart", { time }),
    loudnessLabel:
      loudnessDb <= -69.9 ? t("analysis.levels.silence") : `${formatLevel(loudnessDb)} LUFS`,
    peakLabel: t("analysis.levels.timelinePeak", { value: formatLevel(data.peakDb[index]) }),
    clipped: data.clips[index] ?? 0,
  };
});

const truePeakOver = computed(() => props.analysis.truePeakDbtp > 0);
const isClipped = computed(() => props.analysis.clippedSamples > 0);
const dynamicRangeDb = computed(() => Math.abs(props.analysis.peakDb - props.analysis.rmsDb));

const REFERENCE_LUFS = -18;

const loudnessReadings = computed(() => {
  const details = props.analysis.loudnessDetails;
  if (!details) return [];
  const items: Array<{ label: string; value: string; note?: string }> = [];
  if (details.range !== undefined) {
    items.push({
      label: t("analysis.levels.loudnessRange"),
      value: `${formatLevel(details.range)} LU`,
    });
  }
  items.push({
    label: t("analysis.levels.maxMomentary"),
    value: `${formatLevel(details.maxMomentary)} LUFS`,
    note: t("analysis.atTime", { time: formatClock(details.maxMomentaryAtSec * 1000) }),
  });
  if (details.maxShortTerm !== undefined) {
    items.push({
      label: t("analysis.levels.maxShortTerm"),
      value: `${formatLevel(details.maxShortTerm)} LUFS`,
      note: t("analysis.atTime", { time: formatClock(details.maxShortTermAtSec * 1000) }),
    });
  }
  if (props.analysis.lufs !== undefined) {
    items.push({
      label: t("analysis.levels.peakToLoudness"),
      value: `${formatLevel(props.analysis.truePeakDbtp - props.analysis.lufs)} dB`,
    });
    items.push({
      label: t("analysis.levels.suggestedGain"),
      value: `${formatGainDb(REFERENCE_LUFS - props.analysis.lufs)} dB`,
      note: t("analysis.levels.replayGainNote"),
    });
  }
  return items;
});

const silenceReadings = computed(() => {
  const { silence } = props.analysis;
  return [
    { label: t("analysis.levels.silenceStart"), value: `${formatLevel(silence.leadingSec)} s` },
    { label: t("analysis.levels.silenceEnd"), value: `${formatLevel(silence.trailingSec)} s` },
    { label: t("analysis.levels.silenceGaps"), value: silence.gaps.toLocaleString() },
    { label: t("analysis.levels.silenceGapTime"), value: `${formatLevel(silence.gapsSec)} s` },
  ];
});

const effectiveDepthText = computed(() => {
  const { codec, bitDepth, effectiveBitDepth, bitDepthBasis } = props.analysis;
  if (effectiveBitDepth === undefined || !isAnalysisLossless(codec)) return null;
  const capacity = bitDepth > 0 ? Math.min(bitDepth, 24) : undefined;
  if (capacity !== undefined && effectiveBitDepth <= capacity - 4) {
    return t("analysis.levels.depthPadded", { effective: effectiveBitDepth, declared: bitDepth });
  }
  if (bitDepthBasis === "allBits") {
    return t("analysis.levels.depthAll", { bits: capacity ?? effectiveBitDepth });
  }
  return t("analysis.levels.depthBits", { bits: effectiveBitDepth });
});

const metricTiles = computed(() => [
  {
    key: "truePeak",
    label: t("analysis.levels.truePeak"),
    value: `${truePeakOver.value ? "+" : ""}${formatLevel(props.analysis.truePeakDbtp)}`,
    unit: "dBTP",
    alert: truePeakOver.value,
  },
  {
    key: "peak",
    label: t("analysis.levels.peak"),
    value: formatLevel(props.analysis.peakDb),
    unit: "dBFS",
    alert: false,
  },
  {
    key: "rms",
    label: t("analysis.levels.rms"),
    value: formatLevel(props.analysis.rmsDb),
    unit: "dBFS",
    alert: false,
  },
  {
    key: "range",
    label: t("analysis.levels.dynamicRange"),
    value: formatLevel(dynamicRangeDb.value),
    unit: "dB",
    alert: false,
  },
]);

/**
 * Select the timeline slice underneath a pointer event.
 * @param event - Pointer click or drag inside the loudness chart.
 */
const pickFromPointer = (event: PointerEvent): void => {
  const data = timeline.value;
  const element = chartViewport.value;
  if (!data?.loudness.length || !element) return;
  const bounds = element.getBoundingClientRect();
  if (bounds.width <= 0) return;
  const ratio = Math.max(0, Math.min(0.9999, (event.clientX - bounds.left) / bounds.width));
  pickedIndex.value = Math.floor(ratio * data.loudness.length);
};

/**
 * Track dragging while the primary pointer button is held inside the timeline.
 * @param event - Pointer movement over the loudness chart.
 */
const dragTimeline = (event: PointerEvent): void => {
  if (event.buttons === 1) pickFromPointer(event);
};

/**
 * Move the timeline cursor via keyboard arrows, Home, and End.
 * @param event - Keydown event on the focusable chart surface.
 */
const handleTimelineKey = (event: KeyboardEvent): void => {
  const count = timeline.value?.loudness.length ?? 0;
  if (!count) return;
  const current = selectedIndex.value >= 0 ? selectedIndex.value : 0;
  if (event.key === "ArrowLeft") pickedIndex.value = Math.max(0, current - 1);
  else if (event.key === "ArrowRight") pickedIndex.value = Math.min(count - 1, current + 1);
  else if (event.key === "Home") pickedIndex.value = 0;
  else if (event.key === "End") pickedIndex.value = count - 1;
  else return;
  event.preventDefault();
};

watch(
  () => props.analysis.timeline,
  () => {
    pickedIndex.value = -1;
  },
);
</script>

<template>
  <div class="flex flex-col gap-4" data-levels-panel>
    <div
      class="grid gap-4"
      :class="
        analysis.drTt !== undefined
          ? 'grid-cols-1 sm:grid-cols-[minmax(0,1fr)_10rem]'
          : 'grid-cols-1'
      "
    >
      <SCard radius="xl" variant="primary" size="large" class="flex flex-col justify-between gap-2">
        <span class="text-xs font-medium text-on-surface-variant">
          {{ t("analysis.levels.loudness") }}
        </span>
        <div class="flex items-baseline gap-2">
          <span class="text-4xl font-bold leading-none text-on-surface tabular-nums">
            {{ analysis.lufs !== undefined ? formatLevel(analysis.lufs) : "—" }}
          </span>
          <span class="text-sm font-medium text-on-surface-variant/80">LUFS</span>
        </div>
      </SCard>

      <SCard
        v-if="analysis.drTt !== undefined"
        radius="xl"
        size="large"
        class="flex flex-col items-center justify-center text-center"
        data-dr-card
      >
        <span class="text-3xl font-bold leading-none text-primary tabular-nums">
          DR{{ Math.round(analysis.drTt) }}
        </span>
        <span class="mt-1.5 text-xs text-on-surface-variant/75">
          {{ t("analysis.levels.drMeter") }}
        </span>
      </SCard>
    </div>

    <div class="grid grid-cols-2 gap-3">
      <SCard
        v-for="tile in metricTiles"
        :key="tile.key"
        radius="lg"
        size="medium"
        :class="tile.alert ? '!border-red-500/30 !bg-red-500/8' : ''"
      >
        <span class="block text-xs text-on-surface-variant/80">{{ tile.label }}</span>
        <div class="mt-1.5 flex items-baseline gap-1">
          <span
            class="text-2xl font-bold leading-none tabular-nums"
            :class="tile.alert ? 'text-red-500' : 'text-on-surface'"
          >
            {{ tile.value }}
          </span>
          <span class="text-xs font-medium text-on-surface-variant/70">{{ tile.unit }}</span>
        </div>
      </SCard>
    </div>

    <div
      class="grid gap-3"
      :class="effectiveDepthText ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-1'"
    >
      <SCard
        radius="lg"
        size="medium"
        class="flex items-center gap-3"
        :class="isClipped ? '!border-red-500/30 !bg-red-500/8' : ''"
      >
        <IconLucideTriangleAlert
          class="size-5 shrink-0"
          :class="isClipped ? 'text-red-500' : 'text-on-surface-variant'"
          aria-hidden="true"
        />
        <div class="min-w-0">
          <div
            class="truncate text-sm font-semibold tabular-nums"
            :class="isClipped ? 'text-red-500' : 'text-on-surface'"
          >
            {{ isClipped ? analysis.clippedSamples.toLocaleString() : t("analysis.levels.none") }}
          </div>
          <div class="text-xs text-on-surface-variant/75">
            {{ t(isClipped ? "analysis.levels.clippedSamples" : "analysis.levels.clipping") }}
          </div>
        </div>
      </SCard>

      <SCard v-if="effectiveDepthText" radius="lg" size="medium" class="flex items-center gap-3">
        <IconLucideMusic2 class="size-5 shrink-0 text-on-surface-variant" aria-hidden="true" />
        <div class="min-w-0">
          <div class="truncate text-sm font-semibold text-on-surface tabular-nums">
            {{ effectiveDepthText }}
          </div>
          <div class="text-xs text-on-surface-variant/75">
            {{ t("analysis.levels.effectiveDepth") }}
          </div>
        </div>
      </SCard>
    </div>

    <SCard v-if="loudnessReadings.length" radius="xl" size="large" data-loudness-detail>
      <template #header>
        <div class="flex items-center gap-2.5">
          <span
            class="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-on-surface/8 text-primary"
            aria-hidden="true"
          >
            <IconLucideGauge class="size-4" />
          </span>
          <h3 class="text-base font-semibold text-on-surface">
            {{ t("analysis.levels.detailTitle") }}
          </h3>
        </div>
      </template>
      <div class="grid grid-cols-2 gap-x-6 gap-y-3 pt-1">
        <div v-for="item in loudnessReadings" :key="item.label" class="min-w-0">
          <div class="text-xs text-on-surface-variant/75">{{ item.label }}</div>
          <div class="mt-0.5 text-sm font-semibold text-on-surface tabular-nums">
            {{ item.value }}
          </div>
          <div v-if="item.note" class="text-[11px] text-on-surface-variant/65 tabular-nums">
            {{ item.note }}
          </div>
        </div>
      </div>
    </SCard>

    <SCard radius="xl" size="large" data-silence-card>
      <template #header>
        <div class="flex items-center gap-2.5">
          <span
            class="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-on-surface/8 text-primary"
            aria-hidden="true"
          >
            <IconLucideHourglass class="size-4" />
          </span>
          <h3 class="text-base font-semibold text-on-surface">
            {{ t("analysis.levels.silenceTitle") }}
          </h3>
        </div>
      </template>
      <div class="grid grid-cols-2 gap-x-6 gap-y-3 pt-1">
        <div v-for="item in silenceReadings" :key="item.label" class="min-w-0">
          <div class="text-xs text-on-surface-variant/75">{{ item.label }}</div>
          <div class="mt-0.5 text-sm font-semibold text-on-surface tabular-nums">
            {{ item.value }}
          </div>
        </div>
      </div>
    </SCard>

    <SCard v-if="chartGeometry && timeline" radius="xl" size="large" data-loudness-timeline>
      <template #header>
        <div class="flex items-center gap-2.5">
          <span
            class="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-on-surface/8 text-primary"
            aria-hidden="true"
          >
            <IconLucideTrendingUp class="size-4" />
          </span>
          <h3 class="text-base font-semibold text-on-surface">
            {{ t("analysis.levels.loudnessOverTime") }}
          </h3>
        </div>
      </template>
      <template v-if="clipSliceCount > 0" #header-extra>
        <STag type="error" variant="soft" size="small" round>
          {{
            t("analysis.levels.timelineClippedOf", {
              count: clipSliceCount,
              total: timeline.loudness.length,
            })
          }}
        </STag>
      </template>

      <div
        ref="chartViewport"
        role="slider"
        tabindex="0"
        :aria-label="t('analysis.levels.timelineScrubber')"
        :aria-valuemin="0"
        :aria-valuemax="timeline.loudness.length - 1"
        :aria-valuenow="Math.max(0, selectedIndex)"
        :aria-valuetext="
          selectedReadout
            ? `${selectedReadout.timeLabel}, ${selectedReadout.loudnessLabel}, ${selectedReadout.peakLabel}`
            : undefined
        "
        class="mt-1 cursor-crosshair select-none rounded-md outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
        @pointerdown="pickFromPointer"
        @pointermove="dragTimeline"
        @keydown="handleTimelineKey"
      >
        <svg
          :width="chartWidth"
          :height="chartHeight"
          class="block w-full overflow-visible text-primary"
          aria-hidden="true"
        >
          <path :d="chartGeometry.peakArea" class="fill-primary/18" />
          <path
            :d="chartGeometry.loudnessLine"
            fill="none"
            stroke="currentColor"
            stroke-width="2"
            stroke-linecap="round"
            stroke-linejoin="round"
          />
          <line
            v-for="(x, idx) in chartGeometry.clipTicks"
            :key="idx"
            :x1="x"
            :x2="x"
            y1="0"
            y2="10"
            class="stroke-red-500"
            stroke-width="2.5"
            stroke-linecap="round"
          />
          <template v-if="chartGeometry.marker">
            <line
              :x1="chartGeometry.marker.x"
              :x2="chartGeometry.marker.x"
              y1="0"
              :y2="chartHeight"
              class="stroke-on-surface/75"
              stroke-width="1.5"
            />
            <circle
              :cx="chartGeometry.marker.x"
              :cy="chartGeometry.marker.y"
              r="6"
              class="fill-surface-panel"
            />
            <circle
              :cx="chartGeometry.marker.x"
              :cy="chartGeometry.marker.y"
              r="4"
              fill="currentColor"
            />
          </template>
        </svg>
      </div>

      <div v-if="selectedReadout" class="mt-3 flex flex-wrap gap-2">
        <STag type="primary" variant="filled" size="small" round class="tabular-nums">
          {{ selectedReadout.timeLabel }}
        </STag>
        <STag type="default" variant="soft" size="small" round class="tabular-nums">
          {{ selectedReadout.loudnessLabel }}
        </STag>
        <STag type="default" variant="soft" size="small" round class="tabular-nums">
          {{ selectedReadout.peakLabel }}
        </STag>
        <STag
          v-if="selectedReadout.clipped > 0"
          type="error"
          variant="soft"
          size="small"
          round
          class="tabular-nums"
        >
          {{ t("analysis.levels.timelineClipped", { count: selectedReadout.clipped }) }}
        </STag>
      </div>
    </SCard>

    <AnalysisStereoCard v-if="analysis.channels < 2" :analysis="analysis" />
  </div>
</template>
