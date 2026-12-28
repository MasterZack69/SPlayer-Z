<script setup lang="ts">
import type { AudioAnalysis } from "@shared/types/analysis";
import { formatLevel, formatSigned } from "@/utils/analysis";

const props = defineProps<{
  /** Completed track analysis payload. */
  analysis: AudioAnalysis;
}>();

const { t } = useI18n();

const worstDc = computed(() =>
  props.analysis.dcOffsets.reduce((max, offset) => Math.max(max, Math.abs(offset)), 0),
);
const visible = computed(
  () =>
    props.analysis.correlation !== undefined ||
    props.analysis.balanceDb !== undefined ||
    worstDc.value >= 1e-6,
);

const widthTag = computed(() => {
  const corr = props.analysis.correlation;
  if (corr === undefined) return null;
  if (corr < -0.3) return { label: t("analysis.stereo.widthPhase"), type: "error" as const };
  if (corr < 0.2) return { label: t("analysis.stereo.widthWide"), type: "default" as const };
  if (corr < 0.9) return { label: t("analysis.stereo.widthNormal"), type: "default" as const };
  return { label: t("analysis.stereo.widthMono"), type: "default" as const };
});

const correlationNote = computed(() => {
  const corr = props.analysis.correlation;
  if (corr === undefined) return "";
  if ((props.analysis.stereo?.sideToMidDb ?? 0) < -60) return t("analysis.stereo.noteFake");
  if (corr < -0.3) return t("analysis.stereo.notePhase");
  if (corr < 0.2) return t("analysis.stereo.noteWide");
  if (corr >= 0.9) return t("analysis.stereo.noteMono");
  return "";
});

const stereoReadings = computed(() => {
  const stereo = props.analysis.stereo;
  if (!stereo) return [];
  const items = [
    { label: t("analysis.stereo.sideToMid"), value: `${formatLevel(stereo.sideToMidDb)} dB` },
  ];
  if (stereo.highSideToMidDb !== undefined) {
    items.push({
      label: t("analysis.stereo.sideToMidHighs"),
      value: `${formatLevel(stereo.highSideToMidDb)} dB`,
    });
  }
  items.push({
    label: t("analysis.stereo.outOfPhaseSeconds"),
    value: `${stereo.outOfPhaseSeconds} s`,
  });
  return items;
});

const correlationPercent = computed(() => {
  const corr = props.analysis.correlation;
  if (corr === undefined) return 50;
  return Math.max(0, Math.min(100, ((corr + 1) / 2) * 100));
});

const balancePercent = computed(() => {
  const balance = props.analysis.balanceDb;
  if (balance === undefined) return 50;
  const clamped = Math.max(-12, Math.min(12, balance));
  // Positive balance means the left channel is louder, so the marker sits left of center.
  return (1 - (clamped + 12) / 24) * 100;
});

const balanceLabel = computed(() => {
  const balance = props.analysis.balanceDb;
  if (balance === undefined) return "";
  if (Math.abs(balance) < 0.05) return t("analysis.stereo.centred");
  const value = Math.abs(balance).toFixed(1);
  return t(balance > 0 ? "analysis.stereo.balanceLeft" : "analysis.stereo.balanceRight", { value });
});

const dcEntries = computed(() =>
  props.analysis.dcOffsets.map((offset, index) => ({
    label: t("analysis.stereo.channelShort", { index: index + 1 }),
    value: `${formatSigned(offset * 100, 4)}%`,
  })),
);
</script>

<template>
  <SCard v-if="visible" radius="xl" size="large" data-stereo-card>
    <template #header>
      <div class="flex items-center gap-2.5">
        <span
          class="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-on-surface/8 text-primary"
          aria-hidden="true"
        >
          <IconLucideSlidersHorizontal class="size-4" />
        </span>
        <h3 class="text-base font-semibold text-on-surface">
          {{ t("analysis.stereo.title") }}
        </h3>
      </div>
    </template>
    <template v-if="widthTag" #header-extra>
      <STag :type="widthTag.type" variant="soft" size="small" round>
        {{ widthTag.label }}
      </STag>
    </template>

    <div class="flex flex-col gap-5 pt-1">
      <div v-if="analysis.correlation !== undefined" class="flex flex-col gap-1.5">
        <div class="flex items-baseline justify-between gap-3 text-sm">
          <span class="text-on-surface-variant">{{ t("analysis.stereo.correlation") }}</span>
          <span class="font-semibold text-on-surface tabular-nums">
            {{ formatSigned(analysis.correlation, 2) }}
          </span>
        </div>
        <div class="relative flex h-5 items-center" aria-hidden="true">
          <div class="h-2.5 w-full overflow-hidden rounded-full bg-on-surface/10">
            <div
              class="h-full rounded-full transition-[width] duration-200"
              :class="analysis.correlation < 0 ? 'bg-red-500' : 'bg-primary'"
              :style="{ width: `${correlationPercent}%` }"
            />
          </div>
          <span
            class="absolute left-1/2 top-1/2 size-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-on-surface-variant/60"
          />
          <span
            class="absolute top-0 h-5 w-1 -translate-x-1/2 rounded-full ring-2 ring-surface-panel"
            :class="analysis.correlation < 0 ? 'bg-red-500' : 'bg-primary'"
            :style="{ left: `${correlationPercent}%` }"
          />
        </div>
        <div class="flex justify-between text-xs text-on-surface-variant/70">
          <span>{{ t("analysis.stereo.outOfPhase") }}</span>
          <span>{{ t("analysis.stereo.mono") }}</span>
        </div>
        <p v-if="correlationNote" class="text-xs leading-relaxed text-on-surface-variant/80">
          {{ correlationNote }}
        </p>
      </div>

      <div v-if="analysis.balanceDb !== undefined" class="flex flex-col gap-1.5">
        <div class="flex items-baseline justify-between gap-3 text-sm">
          <span class="text-on-surface-variant">{{ t("analysis.stereo.balance") }}</span>
          <span class="font-semibold text-on-surface tabular-nums">{{ balanceLabel }}</span>
        </div>
        <div class="relative flex h-5 items-center" aria-hidden="true">
          <div class="h-2.5 w-full overflow-hidden rounded-full bg-on-surface/10">
            <div
              class="h-full rounded-full transition-[width] duration-200"
              :class="Math.abs(analysis.balanceDb) > 3 ? 'bg-amber-500' : 'bg-primary'"
              :style="{ width: `${balancePercent}%` }"
            />
          </div>
          <span
            class="absolute left-1/2 top-1/2 size-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-on-surface-variant/60"
          />
          <span
            class="absolute top-0 h-5 w-1 -translate-x-1/2 rounded-full ring-2 ring-surface-panel"
            :class="Math.abs(analysis.balanceDb) > 3 ? 'bg-amber-500' : 'bg-primary'"
            :style="{ left: `${balancePercent}%` }"
          />
        </div>
        <div class="flex justify-between text-xs text-on-surface-variant/70">
          <span>L</span>
          <span>R</span>
        </div>
      </div>

      <div
        v-if="stereoReadings.length"
        class="grid grid-cols-2 gap-x-6 gap-y-3 border-t border-on-surface/8 pt-3.5 sm:grid-cols-3"
      >
        <div v-for="item in stereoReadings" :key="item.label" class="min-w-0">
          <div class="text-xs text-on-surface-variant/75">{{ item.label }}</div>
          <div class="mt-0.5 text-sm font-semibold text-on-surface tabular-nums">
            {{ item.value }}
          </div>
        </div>
      </div>

      <div
        v-if="dcEntries.length"
        class="flex flex-col gap-1.5 border-t border-on-surface/8 pt-3.5"
      >
        <div class="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1.5 text-sm">
          <span class="shrink-0 text-on-surface-variant">{{ t("analysis.stereo.dcOffset") }}</span>
          <div
            class="flex flex-wrap justify-end gap-x-3 gap-y-1 font-medium text-on-surface tabular-nums"
          >
            <span v-for="entry in dcEntries" :key="entry.label">
              <span class="text-on-surface-variant/70">{{ entry.label }}</span>
              {{ entry.value }}
            </span>
          </div>
        </div>
        <p v-if="worstDc > 0.005" class="text-xs leading-relaxed text-on-surface-variant/80">
          {{ t("analysis.stereo.dcNote") }}
        </p>
      </div>
    </div>
  </SCard>
</template>
