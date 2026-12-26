<script setup lang="ts">
import type { AudioAnalysis } from "@shared/types/analysis";
import { channelSpeakerCode, channelSpeakerNameKey, formatLevel } from "@/utils/analysis";
import AnalysisStereoCard from "./AnalysisStereoCard.vue";

const props = defineProps<{
  /** Completed track analysis payload. */
  analysis: AudioAnalysis;
}>();

const { t } = useI18n();

const channelRows = computed(() =>
  props.analysis.channelStats.map((channel, index) => {
    const count = props.analysis.channelStats.length;
    const nameKey = channelSpeakerNameKey(count, index);
    return {
      index,
      code: channelSpeakerCode(count, index),
      title: nameKey ? t(nameKey) : undefined,
      peak: formatLevel(channel.peakDb),
      rms: formatLevel(channel.rmsDb),
      range: formatLevel(Math.abs(channel.peakDb - channel.rmsDb)),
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

      <div class="flex flex-col gap-2 pt-1">
        <div
          v-for="row in channelRows"
          :key="row.index"
          class="flex items-center gap-4 rounded-lg bg-on-surface/4 px-3.5 py-2.5"
        >
          <span
            class="inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-primary/14 text-sm font-semibold text-primary"
            :title="row.title"
          >
            {{ row.code }}
          </span>
          <div class="grid min-w-0 flex-1 grid-cols-3 gap-3">
            <div class="min-w-0">
              <div class="text-xs text-on-surface-variant/75">{{ t("analysis.levels.peak") }}</div>
              <div class="truncate text-base font-semibold text-on-surface tabular-nums">
                {{ row.peak }}
              </div>
            </div>
            <div class="min-w-0">
              <div class="text-xs text-on-surface-variant/75">{{ t("analysis.levels.rms") }}</div>
              <div class="truncate text-base font-semibold text-on-surface tabular-nums">
                {{ row.rms }}
              </div>
            </div>
            <div class="min-w-0">
              <div class="text-xs text-on-surface-variant/75">{{ t("analysis.levels.range") }}</div>
              <div class="truncate text-base font-semibold text-on-surface tabular-nums">
                {{ row.range }}
              </div>
            </div>
          </div>
        </div>
      </div>
    </SCard>

    <AnalysisStereoCard :analysis="analysis" />
  </div>
</template>
