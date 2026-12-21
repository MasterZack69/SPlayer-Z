<script setup lang="ts">
import type { AudioStreamInfo } from "@shared/types/player";
import { useMediaStore } from "@/stores/media";
import { useStatusStore } from "@/stores/status";
import { useSettingsStore } from "@/stores/settings";

const { t } = useI18n();
const media = useMediaStore();
const status = useStatusStore();
const settings = useSettingsStore();

/** Current source and negotiated output-stream parameters. */
const streamInfo = ref<AudioStreamInfo | null>(null);

// Discard old responses when the track, playback state, or dialog visibility changes.
watch(
  () => [status.audioInfoOpen, status.state, media.track?.id],
  async ([open], _previous, onCleanup) => {
    let current = true;
    onCleanup(() => {
      current = false;
    });
    streamInfo.value = null;
    if (!open) return;
    try {
      const res = await window.api.player.getStreamInfo();
      if (current) streamInfo.value = res?.success && res.data ? res.data : null;
    } catch {
      if (current) streamInfo.value = null;
    }
  },
  { immediate: true },
);

/** 音频元数据规格 */
const quality = computed(() => media.detail?.quality ?? media.track?.quality);

/** 编码格式 */
const codecText = computed(() => quality.value?.codec?.toUpperCase() || "--");

/**
 * 格式化采样率显示文本
 * @param sampleRateHz - 采样率（Hz）
 * @returns 格式化后的采样率文本
 */
const formatSampleRate = (sampleRateHz?: number): string => {
  if (!sampleRateHz) {
    return "--";
  }
  return `${(sampleRateHz / 1000).toFixed(1)} kHz`;
};

/**
 * 格式化位深显示文本
 * @param bits - 位深
 * @returns 格式化后的位深文本
 */
const formatBitDepth = (bits?: number): string => {
  if (!bits || bits <= 0) {
    return "--";
  }
  return `${bits} bit`;
};

/**
 * 格式化比特率显示文本
 * @param rawBitRate - 原始比特率数值
 * @returns 格式化后的比特率文本
 */
const formatBitRate = (rawBitRate?: number): string => {
  if (!rawBitRate) {
    return "--";
  }
  const bitRateKbps = rawBitRate > 10000 ? Math.round(rawBitRate / 1000) : Math.round(rawBitRate);
  return `${bitRateKbps} kbps`;
};

/**
 * 格式化声道数显示文本
 * @param channelCount - 声道数量
 * @returns 格式化后的声道文本
 */
const formatChannels = (channelCount?: number): string => {
  if (!channelCount) {
    return "--";
  }
  if (channelCount === 1) {
    return `${t("quality.mono")} · 1`;
  }
  if (channelCount === 2) {
    return `${t("quality.stereo")} · 2`;
  }
  return `${t("quality.multiChannel")} · ${channelCount}`;
};

/** Song metadata cards; never substitute output-stream values. */
const coreCards = computed(() => {
  const currentQuality = quality.value;
  return [
    { label: t("quality.sampleRate"), value: formatSampleRate(currentQuality?.sampleRate) },
    { label: t("quality.bitDepth"), value: formatBitDepth(currentQuality?.bitsPerSample) },
    { label: t("quality.bitRate"), value: formatBitRate(currentQuality?.bitRate) },
    { label: t("quality.codec"), value: codecText.value },
  ];
});

/** 当前生效的物理输出设备名称 */
const currentDeviceName = computed(() => {
  if (streamInfo.value?.deviceName) {
    return streamInfo.value.deviceName;
  }
  const selectedDeviceId = settings.player.exclusiveMode
    ? settings.player.exclusiveDevice
    : settings.player.outputDevice;
  if (!selectedDeviceId) {
    const defaultDevice = status.outputDevices.find(
      (device) =>
        device.isDefault && device.id.startsWith("exclusive:") === settings.player.exclusiveMode,
    );
    return defaultDevice?.name
      ? `${t("settings.outputDevice.default")} (${defaultDevice.name})`
      : t("settings.outputDevice.default");
  }
  const matchedDevice = status.outputDevices.find((device) => device.id === selectedDeviceId);
  return matchedDevice?.name || t("settings.outputDevice.default");
});

/** 重采样状态 */
const isResampling = computed(() => {
  if (streamInfo.value != null) {
    return streamInfo.value.isResampling;
  }
  return false;
});
const resamplingStatusText = computed(() => {
  return isResampling.value ? t("common.enabled") : t("common.disabled");
});

/** 均衡器状态 */
const isEqualizerEnabled = computed(() => {
  if (streamInfo.value != null) {
    return streamInfo.value.isEqualizerActive;
  }
  return settings.system.player.equalizer?.enabled ?? false;
});
const equalizerStatusText = computed(() => {
  return isEqualizerEnabled.value ? t("common.enabled") : t("common.disabled");
});

/** 变速变调状态 */
const isTempoActive = computed(() => {
  if (streamInfo.value != null) {
    return streamInfo.value.isTempoActive;
  }
  return (status.speed ?? 1.0) !== 1.0;
});
const tempoPitchStatusText = computed(() => {
  if (streamInfo.value != null) {
    return streamInfo.value.isTempoActive ? `${streamInfo.value.speed}x` : t("common.disabled");
  }
  return isTempoActive.value ? `${status.speed}x` : t("common.disabled");
});

/** 音量均衡状态 */
const isNormalizationEnabled = computed(() => {
  if (streamInfo.value != null) {
    return streamInfo.value.isNormalizationActive;
  }
  return settings.system.player.loudnessNormalization ?? false;
});
const loudnessNormalizationText = computed(() => {
  return isNormalizationEnabled.value ? t("common.enabled") : t("common.disabled");
});

/** 输出限幅器状态 */
const isLimiterActive = computed(() => {
  if (streamInfo.value != null) {
    return streamInfo.value.isLimiterActive;
  }
  return isEqualizerEnabled.value || isTempoActive.value || isNormalizationEnabled.value;
});
const limiterStatusText = computed(() => {
  return isLimiterActive.value ? t("common.enabled") : t("common.disabled");
});

interface InfoItem {
  label: string;
  value: string;
  colSpan?: boolean;
}

interface InfoSection {
  title: string;
  items: InfoItem[];
}

/** 分类参数列表 */
const sections = computed<InfoSection[]>(() => [
  {
    title: t("quality.outputSection"),
    items: [
      {
        label: t("quality.sampleRate"),
        value: formatSampleRate(streamInfo.value?.outputSampleRate),
      },
      { label: t("quality.bitDepth"), value: formatBitDepth(streamInfo.value?.outputBits) },
      { label: t("quality.channels"), value: formatChannels(streamInfo.value?.outputChannels) },
      { label: t("quality.resampling"), value: resamplingStatusText.value },
      { label: t("settings.outputDevice.label"), value: currentDeviceName.value, colSpan: true },
    ],
  },
  {
    title: t("quality.dspSection"),
    items: [
      ...(streamInfo.value?.spatialMode
        ? [
            {
              label: t("settings.section.spatialAudio"),
              value:
                streamInfo.value.spatialMode === "atmos"
                  ? t("quality.atmosHeadphones")
                  : t("quality.binauralHeadphones"),
              colSpan: true,
            },
          ]
        : []),
      { label: t("equalizer.title"), value: equalizerStatusText.value },
      { label: t("quality.tempoPitch"), value: tempoPitchStatusText.value },
      { label: t("settings.loudnessNormalization.label"), value: loudnessNormalizationText.value },
      { label: t("quality.limiter"), value: limiterStatusText.value },
    ],
  },
]);
</script>

<template>
  <SDialog
    v-model:open="status.audioInfoOpen"
    :title="t('quality.songInfo')"
    title-class="text-sm tracking-wide"
    width="min(460px, calc(100vw - 24px))"
    destroy-on-close
  >
    <div class="flex flex-col gap-4">
      <div class="song-info-cards grid grid-cols-4 gap-2">
        <SCard
          v-for="card in coreCards"
          :key="card.label"
          size="small"
          radius="lg"
          variant="settings"
          class="flex flex-col items-center justify-center text-center"
        >
          <span class="text-xs text-on-surface-variant truncate w-full" :title="card.label">
            {{ card.label }}
          </span>
          <span
            class="text-sm font-semibold text-on-surface tabular-nums mt-0.5 truncate w-full"
            :title="card.value"
          >
            {{ card.value }}
          </span>
        </SCard>
      </div>
      <!-- 分组参数信息 -->
      <section v-for="section in sections" :key="section.title" class="flex flex-col gap-2">
        <div class="flex items-center gap-1.5">
          <span class="w-1 h-3 rounded-full bg-primary" />
          <h4 class="text-sm font-semibold text-on-surface tracking-wide">
            {{ section.title }}
          </h4>
        </div>
        <div class="grid grid-cols-2 gap-x-4 gap-y-2 text-xs text-on-surface-variant">
          <div
            v-for="item in section.items"
            :key="item.label"
            class="flex items-center gap-2 min-w-0"
            :class="item.colSpan && 'col-span-2'"
          >
            <span class="shrink-0 text-on-surface-variant">{{ item.label }}</span>
            <span class="text-on-surface font-medium truncate" :title="item.value">
              {{ item.value }}
            </span>
          </div>
        </div>
      </section>
    </div>

    <template #footer="{ close }">
      <SButton variant="secondary" @click="close">{{ t("common.close") }}</SButton>
    </template>
  </SDialog>
</template>

<style scoped>
@media (max-width: 499px) {
  .song-info-cards {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
</style>
