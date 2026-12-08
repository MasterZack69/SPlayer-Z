<script setup lang="ts">
import { useSettingsStore } from "@/stores/settings";

defineProps<{ open: boolean }>();
const emit = defineEmits<{ "update:open": [value: boolean] }>();

const { t } = useI18n();

const settings = useSettingsStore();
const percent = computed(() => settings.system.system.uiZoom);
const inputVersion = ref(0);

/**
 * Persist UI zoom so the main process applies it to the window.
 * @param value - Zoom percentage.
 */
const apply = async (value: number | null): Promise<void> => {
  if (value === null || !(await settings.setSystem("system.uiZoom", value))) {
    inputVersion.value++;
  }
};

/** 恢复默认 100% */
const reset = (): Promise<void> => apply(100);
</script>

<template>
  <SDialog
    :open="open"
    :title="t('uiZoom.title')"
    width="360px"
    @update:open="emit('update:open', $event)"
  >
    <div class="flex flex-col items-center gap-5 py-2">
      <span class="text-sm text-on-surface-variant">{{ t("uiZoom.range") }}</span>
      <SNumberInput
        :key="inputVersion"
        :model-value="percent"
        :min="50"
        :max="200"
        :step="5"
        unit="%"
        update-on="blur"
        size="large"
        class="w-50"
        @update:model-value="apply"
      />
    </div>
    <template #footer>
      <SButton variant="secondary" @click="reset">{{ t("uiZoom.reset") }}</SButton>
    </template>
  </SDialog>
</template>
