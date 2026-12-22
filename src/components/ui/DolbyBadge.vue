<script setup lang="ts">
import type { AudioQuality } from "@shared/types/player";
import { getDolbyFormatKey } from "@/utils/quality";

const props = defineProps<{ quality: AudioQuality }>();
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
    :title="label"
    class="inline-flex shrink-0 items-center gap-[0.25em] whitespace-nowrap font-semibold leading-none"
  >
    <IconSpDolby class="h-[1.15em] w-[1.38em]" aria-hidden="true" />
    <span v-if="quality.dolbyAtmos">Atmos</span>
  </span>
</template>
