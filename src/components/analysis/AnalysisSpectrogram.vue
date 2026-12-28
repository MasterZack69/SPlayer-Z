<script setup lang="ts">
import type { AudioAnalysis } from "@shared/types/analysis";
import {
  computeTonalBalance,
  deriveSpectra,
  formatClock,
  formatFrequency,
  formatLevel,
} from "@/utils/analysis";

const props = defineProps<{
  /** Completed track analysis payload. */
  analysis: AudioAnalysis;
}>();

const { t } = useI18n();

const canvas = shallowRef<HTMLCanvasElement | null>(null);
const spectrumViewport = useTemplateRef<HTMLElement>("spectrumViewport");
const { width: spectrumMeasuredWidth } = useElementSize(spectrumViewport);
const spectrumWidth = computed(() => Math.max(240, spectrumMeasuredWidth.value || 640));
const spectrumHeight = 160;
const floorDb = -110;

const zoom = ref(1);
const pan = ref(0);
const cursor = ref<{
  timeMs: number;
  frequencyHz: number;
  levelDb: number;
  x: number;
  y: number;
} | null>(null);
let heatmap: HTMLCanvasElement | null = null;
let resizeObserver: ResizeObserver | null = null;

const derived = computed(() => deriveSpectra(props.analysis));
const tonalBalance = computed(() =>
  computeTonalBalance(derived.value.average, props.analysis.sampleRate),
);
const nyquistHz = computed(() => props.analysis.sampleRate / 2);

const spectrumPaths = computed(() => {
  const { average, peak } = derived.value;
  const count = average.length;
  if (count < 2) return null;
  const toPath = (values: Float32Array): string => {
    let path = "";
    for (let i = 0; i < count; i++) {
      const x = (i / (count - 1)) * spectrumWidth.value;
      const ratio = Math.max(0, Math.min(1, (values[i] - floorDb) / -floorDb));
      const y = spectrumHeight * (1 - ratio);
      path += `${i === 0 ? "M" : " L"} ${x} ${y}`;
    }
    return path;
  };
  const cutoff = props.analysis.cutoffHz;
  const cutoffX =
    cutoff !== undefined && nyquistHz.value > 0
      ? Math.max(0, Math.min(spectrumWidth.value, (cutoff / nyquistHz.value) * spectrumWidth.value))
      : null;
  return {
    average: toPath(average),
    peak: toPath(peak),
    cutoffX,
  };
});

const toneRows = computed(() => {
  const tone = tonalBalance.value;
  const entries = [
    { label: t("analysis.spectrum.sub"), db: tone.subDb },
    { label: t("analysis.spectrum.bass"), db: tone.bassDb },
    { label: t("analysis.spectrum.mid"), db: tone.midDb },
    { label: t("analysis.spectrum.treble"), db: tone.trebleDb },
    { label: t("analysis.spectrum.air"), db: tone.airDb },
  ];
  return entries.map((entry) => ({
    ...entry,
    value: `${formatLevel(entry.db)} dB`,
    // Bar spans 48 dB below the full signal, matching Specty.
    percent: Math.max(0, Math.min(100, ((entry.db + 48) / 48) * 100)),
  }));
});

const timeRange = computed(() => {
  const duration = props.analysis.durationMs;
  const span = duration / zoom.value;
  const start = (duration - span) * pan.value;
  return { start, middle: start + span / 2, end: start + span };
});

/**
 * Map a quantized spectral level to the spectrogram's thermal color scale.
 * @param level - Quantized level between zero and 255.
 * @returns RGB color components.
 */
const colorForLevel = (level: number): [number, number, number] => {
  const stops: [number, number, number][] = [
    [8, 8, 26],
    [34, 13, 76],
    [99, 18, 133],
    [184, 28, 104],
    [247, 65, 43],
    [255, 147, 27],
    [255, 220, 67],
  ];
  const scaled = (level / 255) * (stops.length - 1);
  const index = Math.min(stops.length - 2, Math.floor(scaled));
  const fraction = scaled - index;
  return [0, 1, 2].map((channel) =>
    Math.round(stops[index][channel] * (1 - fraction) + stops[index + 1][channel] * fraction),
  ) as [number, number, number];
};

/**
 * Rasterize the column-major spectrogram once into an offscreen canvas.
 * @param data - Native analysis output.
 */
const buildHeatmap = (data: AudioAnalysis): void => {
  heatmap = document.createElement("canvas");
  heatmap.width = data.columns;
  heatmap.height = data.bins;
  const context = heatmap.getContext("2d");
  if (!context) return;
  const image = context.createImageData(data.columns, data.bins);
  for (let x = 0; x < data.columns; x++) {
    for (let y = 0; y < data.bins; y++) {
      const level = data.spectrogram[x * data.bins + y];
      const [red, green, blue] = colorForLevel(level);
      const pixel = ((data.bins - 1 - y) * data.columns + x) * 4;
      image.data[pixel] = red;
      image.data[pixel + 1] = green;
      image.data[pixel + 2] = blue;
      image.data[pixel + 3] = 255;
    }
  }
  context.putImageData(image, 0, 0);
};

/** Draw the visible time slice at the active zoom and pan offset. */
const draw = (): void => {
  const target = canvas.value;
  if (!target || !heatmap) return;
  const bounds = target.getBoundingClientRect();
  if (bounds.width <= 0) return;
  const scale = Math.min(window.devicePixelRatio || 1, 2);
  target.width = Math.round(bounds.width * scale);
  target.height = Math.round(bounds.height * scale);
  const context = target.getContext("2d");
  if (!context) return;
  const visible = Math.max(1, Math.ceil(props.analysis.columns / zoom.value));
  const first = Math.round((props.analysis.columns - visible) * pan.value);
  context.imageSmoothingEnabled = true;
  context.drawImage(
    heatmap,
    first,
    0,
    visible,
    props.analysis.bins,
    0,
    0,
    target.width,
    target.height,
  );
};

/**
 * Inspect time, frequency, and amplitude beneath the pointer.
 * @param event - Pointer movement over the spectrogram canvas.
 */
const inspect = (event: PointerEvent): void => {
  const target = canvas.value;
  const data = props.analysis;
  if (!target) return;
  const bounds = target.getBoundingClientRect();
  const x = Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width));
  const y = Math.min(1, Math.max(0, (event.clientY - bounds.top) / bounds.height));
  const visible = Math.max(1, Math.ceil(data.columns / zoom.value));
  const first = Math.round((data.columns - visible) * pan.value);
  const column = Math.min(data.columns - 1, first + Math.floor(x * visible));
  const bin = Math.min(data.bins - 1, Math.floor((1 - y) * data.bins));
  cursor.value = {
    timeMs: (column / Math.max(1, data.columns - 1)) * data.durationMs,
    frequencyHz: (bin / Math.max(1, data.bins - 1)) * (data.sampleRate / 2),
    levelDb: (data.spectrogram[column * data.bins + bin] / 255) * 110 - 110,
    x: x * 100,
    y: y * 100,
  };
};

/**
 * Change the spectrogram time zoom while keeping the visible center anchored.
 * @param factor - Zoom multiplier.
 */
const changeZoom = (factor: number): void => {
  const oldSpan = 1 / zoom.value;
  const center = pan.value * (1 - oldSpan) + oldSpan / 2;
  zoom.value = Math.max(1, Math.min(8, zoom.value * factor));
  const newSpan = 1 / zoom.value;
  pan.value = newSpan === 1 ? 0 : Math.max(0, Math.min(1, (center - newSpan / 2) / (1 - newSpan)));
};

watch(
  () => props.analysis,
  (data) => {
    zoom.value = 1;
    pan.value = 0;
    cursor.value = null;
    buildHeatmap(data);
    void nextTick(draw);
  },
  { immediate: true },
);
watch([zoom, pan], () => void nextTick(draw));
watch(canvas, (target) => {
  resizeObserver?.disconnect();
  if (target) resizeObserver?.observe(target);
  draw();
});

onMounted(() => {
  resizeObserver = new ResizeObserver(draw);
  if (canvas.value) resizeObserver.observe(canvas.value);
  draw();
});
onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  heatmap = null;
});
</script>

<template>
  <div class="flex flex-col gap-4" data-spectrogram-panel>
    <SCard radius="xl" size="large">
      <template #header>
        <div class="flex items-center gap-2.5">
          <span
            class="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-on-surface/8 text-primary"
            aria-hidden="true"
          >
            <IconLucideAudioLines class="size-4" />
          </span>
          <h3 class="text-base font-semibold text-on-surface">{{ t("analysis.spectrogram") }}</h3>
        </div>
      </template>
      <template #header-extra>
        <div class="flex items-center gap-2 text-xs text-on-surface-variant">
          <SButton
            variant="secondary"
            circle
            size="small"
            :aria-label="t('analysis.zoomOut')"
            :disabled="zoom <= 1"
            @click="changeZoom(0.5)"
          >
            <template #icon><IconLucideMinus /></template>
          </SButton>
          <span class="min-w-7 text-center font-medium text-on-surface tabular-nums">
            {{ zoom }}×
          </span>
          <SButton
            variant="secondary"
            circle
            size="small"
            :aria-label="t('analysis.zoomIn')"
            :disabled="zoom >= 8"
            @click="changeZoom(2)"
          >
            <template #icon><IconLucidePlus /></template>
          </SButton>
        </div>
      </template>

      <div class="pt-1">
        <div class="flex gap-3">
          <div
            class="flex w-13 shrink-0 flex-col justify-between text-right text-[11px] text-on-surface-variant/80 tabular-nums whitespace-nowrap"
          >
            <span>{{ formatFrequency(nyquistHz) }}</span>
            <span>{{ formatFrequency((analysis.sampleRate * 3) / 8) }}</span>
            <span>{{ formatFrequency(analysis.sampleRate / 4) }}</span>
            <span>{{ formatFrequency(analysis.sampleRate / 8) }}</span>
            <span>0 Hz</span>
          </div>
          <div class="relative min-w-0 flex-1">
            <canvas
              ref="canvas"
              class="block h-[clamp(260px,42vh,460px)] w-full rounded-md bg-[#08081a]"
              :aria-label="t('analysis.spectrogram')"
              @pointermove="inspect"
              @pointerleave="cursor = null"
            />
            <template v-if="cursor">
              <div
                class="pointer-events-none absolute inset-y-0 w-px bg-white/65 shadow-[0_0_3px_#160d28]"
                :style="{ left: `${cursor.x}%` }"
              />
              <div
                class="pointer-events-none absolute inset-x-0 h-px bg-white/65 shadow-[0_0_3px_#160d28]"
                :style="{ top: `${cursor.y}%` }"
              />
              <div
                class="pointer-events-none absolute right-2.5 top-2.5 rounded-md bg-[#091321]/85 px-2.5 py-1.5 text-[11px] text-white tabular-nums"
              >
                {{ formatClock(cursor.timeMs) }} · {{ formatFrequency(cursor.frequencyHz) }} ·
                {{ cursor.levelDb.toFixed(0) }} dB
              </div>
            </template>
          </div>
        </div>

        <div
          class="ml-16 mt-2 flex justify-between text-[11px] text-on-surface-variant/80 tabular-nums"
        >
          <span>{{ formatClock(timeRange.start) }}</span>
          <span>{{ formatClock(timeRange.middle) }}</span>
          <span>{{ formatClock(timeRange.end) }}</span>
        </div>

        <input
          v-if="zoom > 1"
          v-model.number="pan"
          type="range"
          min="0"
          max="1"
          step="0.001"
          :aria-label="t('analysis.pan')"
          class="ml-16 mt-3 block w-[calc(100%-4rem)] accent-primary"
        />

        <div class="ml-16 mt-4 flex items-center gap-2 text-xs text-on-surface-variant/80">
          <span>{{ t("analysis.quiet") }}</span>
          <div class="color-key h-2 w-36 rounded-full" aria-hidden="true" />
          <span>{{ t("analysis.loud") }}</span>
          <span class="ml-auto hidden sm:inline">{{ t("analysis.hoverHint") }}</span>
        </div>
      </div>
    </SCard>

    <SCard v-if="spectrumPaths" radius="xl" size="large" data-spectrum-card>
      <template #header>
        <div class="flex items-center gap-2.5">
          <span
            class="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-on-surface/8 text-primary"
            aria-hidden="true"
          >
            <IconLucideTrendingUp class="size-4" />
          </span>
          <h3 class="text-base font-semibold text-on-surface">
            {{ t("analysis.spectrum.title") }}
          </h3>
        </div>
      </template>

      <div ref="spectrumViewport" class="pt-1">
        <svg
          :width="spectrumWidth"
          :height="spectrumHeight"
          class="block w-full overflow-visible"
          role="img"
          :aria-label="t('analysis.spectrum.title')"
        >
          <line
            v-for="step in 3"
            :key="step"
            x1="0"
            :x2="spectrumWidth"
            :y1="(spectrumHeight * step) / 4"
            :y2="(spectrumHeight * step) / 4"
            class="stroke-on-surface/10"
            stroke-width="1"
          />
          <path
            :d="spectrumPaths.peak"
            fill="none"
            class="stroke-purple-500/80 dark:stroke-purple-300/85"
            stroke-width="1.25"
            stroke-linejoin="round"
          />
          <path
            :d="spectrumPaths.average"
            fill="none"
            class="stroke-primary"
            stroke-width="2"
            stroke-linejoin="round"
          />
          <line
            v-if="spectrumPaths.cutoffX !== null"
            :x1="spectrumPaths.cutoffX"
            :x2="spectrumPaths.cutoffX"
            y1="0"
            :y2="spectrumHeight"
            class="stroke-red-500"
            stroke-width="1.5"
            stroke-dasharray="6 4"
          />
        </svg>
      </div>

      <div class="mt-2 flex justify-between text-[11px] text-on-surface-variant/80 tabular-nums">
        <span>0.0 kHz</span>
        <span>{{ (nyquistHz / 2000).toFixed(1) }} kHz</span>
        <span>{{ (nyquistHz / 1000).toFixed(1) }} kHz</span>
      </div>

      <div class="mt-3 flex flex-wrap gap-4 text-xs font-medium">
        <span class="text-primary">{{ t("analysis.spectrum.average") }}</span>
        <span class="text-purple-600 dark:text-purple-300">
          {{ t("analysis.spectrum.peak") }}
        </span>
        <span v-if="analysis.cutoffHz !== undefined" class="text-red-500 tabular-nums">
          {{
            t("analysis.spectrum.cutoff", { value: `${(analysis.cutoffHz / 1000).toFixed(1)} kHz` })
          }}
        </span>
      </div>
    </SCard>

    <SCard radius="xl" size="large" data-tonal-balance-card>
      <template #header>
        <div class="flex items-center gap-2.5">
          <span
            class="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-on-surface/8 text-primary"
            aria-hidden="true"
          >
            <IconLucideChartColumn class="size-4" />
          </span>
          <h3 class="text-base font-semibold text-on-surface">
            {{ t("analysis.spectrum.toneTitle") }}
          </h3>
        </div>
      </template>

      <div class="flex flex-col gap-3 pt-1">
        <div v-for="row in toneRows" :key="row.label" class="flex items-center gap-3 text-sm">
          <span class="w-18 shrink-0 text-on-surface-variant">{{ row.label }}</span>
          <div class="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-on-surface/10">
            <div
              class="h-full rounded-full bg-primary transition-[width] duration-200"
              :style="{ width: `${row.percent}%` }"
            />
          </div>
          <span class="w-18 shrink-0 text-right font-semibold text-on-surface tabular-nums">
            {{ row.value }}
          </span>
        </div>
      </div>
    </SCard>
  </div>
</template>

<style scoped>
.color-key {
  background: linear-gradient(90deg, #08081a, #220d4c, #631285, #b81c68, #f7412b, #ff931b, #ffdc43);
}
</style>
