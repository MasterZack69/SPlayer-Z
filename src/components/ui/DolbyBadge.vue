<script setup lang="ts">
import type { AudioQuality } from "@shared/types/player";
import { getDolbyFormatKey } from "@/utils/quality";

const props = defineProps<{ quality: AudioQuality; compact?: boolean }>();
const { t } = useI18n();

const format = computed(() => {
  const key = getDolbyFormatKey(props.quality.codec);
  return key ? t(key) : "";
});
const label = computed(() =>
  props.quality.dolbyAtmos ? `${t("quality.dolbyAtmos")} · ${format.value}` : format.value,
);
</script>

<template>
  <span
    v-if="format"
    role="img"
    :aria-label="label"
    class="inline-flex shrink-0 items-center gap-1 whitespace-nowrap"
  >
    <IconSpDolby
      v-if="!compact || !quality.dolbyAtmos"
      class="h-[1em] w-[1.2em]"
      aria-hidden="true"
    />
    <span v-if="quality.dolbyAtmos">Atmos</span>
  </span>
</template>
