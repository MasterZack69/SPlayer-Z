<script setup lang="ts">
defineOptions({ inheritAttrs: false });

const dirs = defineModel<string[]>({ required: true });

const { t } = useI18n();

const open = ref(false);

/**
 * Extract the display folder name from a full directory path.
 * @param dir - Absolute directory path.
 * @returns Trailing folder name or the original string when root-like.
 */
const folderName = (dir: string): string => {
  const parts = dir.replace(/\\/g, "/").split("/").filter(Boolean);
  return parts[parts.length - 1] || dir;
};

/**
 * Prompt for a directory and append it while preserving user-defined priority order.
 */
const choose = async (): Promise<void> => {
  const dir = await window.api.lyrics.pickLyricRepoDir();
  if (!dir || dirs.value.includes(dir)) return;
  dirs.value = [...dirs.value, dir];
};

/**
 * Remove a configured directory from the local lyric library list.
 * @param dir - Directory path to remove.
 */
const remove = (dir: string): void => {
  dirs.value = dirs.value.filter((item) => item !== dir);
};
</script>

<template>
  <SButton type="primary" variant="secondary" size="small" @click="open = true">
    {{ t("settings.localLyricRepoDirs.button") }}
  </SButton>
  <SDialog
    v-model:open="open"
    :title="t('settings.localLyricRepoDirs.label')"
    :description="t('settings.localLyricRepoDirs.description')"
    width="480px"
  >
    <div class="flex flex-col gap-2">
      <div
        v-for="dir in dirs"
        :key="dir"
        class="flex items-center gap-3 rounded-lg bg-on-surface/4 px-3 py-2"
      >
        <IconLucideFolderOpen class="size-4 shrink-0 text-on-surface-variant" />
        <div class="min-w-0 flex-1">
          <div class="truncate text-sm text-on-surface">{{ folderName(dir) }}</div>
          <div class="truncate text-xs text-on-surface-variant/60">{{ dir }}</div>
        </div>
        <SButton
          variant="ghost"
          size="small"
          :title="t('settings.localLyricRepoDirs.clear')"
          @click="remove(dir)"
        >
          <template #icon><IconLucideTrash /></template>
        </SButton>
      </div>

      <div v-if="dirs.length === 0" class="py-6 text-center text-sm text-on-surface-variant/50">
        {{ t("settings.localLyricRepoDirs.unset") }}
      </div>

      <div class="mt-1 text-xs text-on-surface-variant/60">
        {{ t("settings.localLyricRepoDirs.hint") }}
      </div>

      <SButton variant="secondary" block @click="choose">
        <template #icon><IconLucideFolderPlus /></template>
        {{ t("settings.localLyricRepoDirs.choose") }}
      </SButton>
    </div>
  </SDialog>
</template>
