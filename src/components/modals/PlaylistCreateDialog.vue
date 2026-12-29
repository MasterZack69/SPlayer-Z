<script setup lang="ts">
import { usePlaylistStore } from "@/stores/playlist";
import { toast } from "@/composables/useToast";

const props = defineProps<{
  open: boolean;
  /** 预填歌单名 */
  initialName?: string;
}>();
const emit = defineEmits<{
  "update:open": [value: boolean];
  created: [playlistId: string];
}>();

const { t } = useI18n();
const playlistStore = usePlaylistStore();

const name = ref("");
const submitting = ref(false);

const canSubmit = computed(() => Boolean(name.value.trim()));

watch(
  () => props.open,
  (open) => {
    if (!open) return;
    name.value = props.initialName?.trim() ?? "";
    submitting.value = false;
  },
);

/** Create the named playlist and report its ID to the caller. */
const handleConfirm = async (): Promise<void> => {
  const title = name.value.trim();
  if (!canSubmit.value || submitting.value) return;
  submitting.value = true;
  try {
    const { id } = await playlistStore.create(title);
    if (!id) {
      toast.error(t("liked.toast.failed"));
      return;
    }
    emit("created", id);
    emit("update:open", false);
  } catch (error) {
    const message =
      error instanceof Error && error.message ? error.message : t("liked.toast.failed");
    toast.error(message);
  } finally {
    submitting.value = false;
  }
};
</script>

<template>
  <SDialog
    :open="open"
    :title="t('collection.create', { type: t('collection.playlist') })"
    width="480px"
    @update:open="(value) => emit('update:open', value)"
  >
    <label class="flex flex-col gap-1">
      <span class="text-xs text-on-surface-variant">
        {{ t("collection.name", { type: t("collection.playlist") }) }}
      </span>
      <SInput
        v-model="name"
        :placeholder="t('collection.playlistNamePlaceholder')"
        :disabled="submitting"
        clearable
        @keyup.enter="handleConfirm"
      />
    </label>

    <template #footer="{ close }">
      <SButton variant="tertiary" :disabled="submitting" @click="close">
        {{ t("common.cancel") }}
      </SButton>
      <SButton type="primary" :disabled="!canSubmit" :loading="submitting" @click="handleConfirm">
        {{ t("common.confirm") }}
      </SButton>
    </template>
  </SDialog>
</template>
