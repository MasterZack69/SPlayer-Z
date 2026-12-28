<script setup lang="ts">
import type { AudioAnalysis } from "@shared/types/analysis";
import {
  channelSpeakerCode,
  channelSpeakerNameKey,
  formatClock,
  formatGainDb,
  formatLevel,
} from "@/utils/analysis";
import AnalysisStereoCard from "./AnalysisStereoCard.vue";

const props = defineProps<{
  /** Completed track analysis payload. */
  analysis: AudioAnalysis;
}>();

const { t } = useI18n();

const columns = computed(() => [
  { key: "peak", label: t("analysis.levels.peak"), unit: "dBFS" },
  { key: "truePeak", label: t("analysis.levels.truePeak"), unit: "dBTP" },
  { key: "rms", label: t("analysis.levels.rms"), unit: "dBFS" },
  { key: "range", label: t("analysis.levels.range"), unit: "dB" },
  { key: "dr", label: t("analysis.levels.dr") },
  {
    key: "overs",
    label: t("analysis.levels.interSampleOversShort"),
    title: t("analysis.levels.interSampleOvers"),
  },
  {
    key: "clipped",
    label: t("analysis.levels.clippedStretchesShort"),
    title: t("analysis.levels.clippedStretches"),
  },
]);

const channelRows = computed(() =>
  props.analysis.channelStats.map((channel, index) => {
    const count = props.analysis.channelStats.length;
    const nameKey = channelSpeakerNameKey(count, index);
    return {
      index,
      code: channelSpeakerCode(count, index),
      title: nameKey ? t(nameKey) : undefined,
      cells: [
        {
          key: "peak",
          label: t("analysis.levels.peak"),
          value: formatLevel(channel.peakDb),
          note: formatClock(channel.peakAtSec * 1000),
          alert: false,
        },
        {
          key: "truePeak",
          label: t("analysis.levels.truePeak"),
          value: formatGainDb(channel.truePeakDbtp),
          note: formatClock(channel.truePeakAtSec * 1000),
          alert: channel.truePeakDbtp > 0,
        },
        {
          key: "rms",
          label: t("analysis.levels.rms"),
          value: formatLevel(channel.rmsDb),
          note: undefined,
          alert: false,
        },
        {
          key: "range",
          label: t("analysis.levels.range"),
          value: formatLevel(Math.abs(channel.peakDb - channel.rmsDb)),
          note: undefined,
          alert: false,
        },
        {
          key: "dr",
          label: t("analysis.levels.dr"),
          value: channel.dr !== undefined ? formatLevel(channel.dr) : "—",
          note: undefined,
          alert: false,
        },
        {
          key: "overs",
          label: t("analysis.levels.interSampleOversShort"),
          title: t("analysis.levels.interSampleOvers"),
          value: channel.overs.toLocaleString(),
          note: undefined,
          alert: channel.overs > 0,
        },
        {
          key: "clipped",
          label: t("analysis.levels.clippedStretchesShort"),
          title: t("analysis.levels.clippedStretches"),
          value: channel.clippedRuns.toLocaleString(),
          note: undefined,
          alert: channel.clippedRuns > 0,
        },
      ],
    };
  }),
);
</script>

<template>
  <div class="flex flex-col gap-4" data-channels-panel>
    <SCard radius="xl" size="large">
      <template #header>
        <div class="flex items-center gap-2.5">
          <span
            class="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-on-surface/8 text-primary"
            aria-hidden="true"
          >
            <IconLucideSpeaker class="size-4" />
          </span>
          <h3 class="text-base font-semibold text-on-surface">
            {{ t("analysis.channels") }}
          </h3>
        </div>
      </template>

      <div class="pt-1">
        <div
          class="hidden md:grid md:grid-cols-[3rem_repeat(7,minmax(0,1fr))] md:items-end md:gap-3 md:px-4 md:pb-2 md:text-xs"
          aria-hidden="true"
        >
          <span />
          <span v-for="col in columns" :key="col.key" class="text-right" :title="col.title">
            <span class="block font-medium text-on-surface-variant">{{ col.label }}</span>
            <span v-if="col.unit" class="text-[11px] text-on-surface-variant/60">
              {{ col.unit }}
            </span>
          </span>
        </div>

        <div class="flex flex-col gap-2">
          <div
            v-for="row in channelRows"
            :key="row.index"
            class="flex items-start gap-3.5 rounded-lg bg-on-surface/4 px-4 py-3 md:grid md:grid-cols-[3rem_repeat(7,minmax(0,1fr))] md:items-start md:gap-3"
          >
            <span
              class="inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-primary/14 text-sm font-semibold text-primary md:self-center"
              :title="row.title"
            >
              {{ row.code }}
            </span>

            <div
              class="grid min-w-0 flex-1 grid-cols-2 gap-x-4 gap-y-2.5 sm:grid-cols-4 md:contents"
            >
              <div v-for="cell in row.cells" :key="cell.key" class="min-w-0 md:text-right">
                <div class="text-xs text-on-surface-variant/70 md:hidden" :title="cell.title">
                  {{ cell.label }}
                </div>
                <div
                  class="text-sm font-semibold tabular-nums"
                  :class="cell.alert ? 'text-red-500' : 'text-on-surface'"
                >
                  {{ cell.value }}
                </div>
                <div v-if="cell.note" class="text-[11px] text-on-surface-variant/65 tabular-nums">
                  {{ t("analysis.atTime", { time: cell.note }) }}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </SCard>

    <AnalysisStereoCard :analysis="analysis" />
  </div>
</template>
