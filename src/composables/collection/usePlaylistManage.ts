import type { Ref } from "vue";
import type { Collection } from "@/types/collection";
import { usePlaylistStore } from "@/stores/playlist";
import { toast } from "@/composables/useToast";

export interface PlaylistManageOptions {
  /** 编辑成功后回调 */
  onEdited?: () => void;
  /** 删除成功后回调 */
  onDeleted?: () => void;
}

/** 取服务端错误 message，没有则用兜底 */
const errorMessage = (err: unknown, fallback: string): string =>
  err instanceof Error && err.message ? err.message : fallback;

/**
 * Local playlist management: edit title/description and delete.
 * @param collection - Currently displayed collection ref.
 * @param options - Lifecycle callbacks after editing or deleting.
 * @returns Modal state and actions for playlist management.
 */
export const usePlaylistManage = (
  collection: Ref<Collection | null>,
  options: PlaylistManageOptions = {},
) => {
  const { t } = useI18n();
  const playlistStore = usePlaylistStore();

  /** 是否可管理 */
  const canManage = computed(() => {
    const current = collection.value;
    return current?.type === "playlist" && current.source === "local";
  });

  /** 编辑弹窗 */
  const editOpen = ref(false);
  const editTitle = ref("");
  const editDescription = ref("");
  const submitting = ref(false);

  const openEdit = (): void => {
    const current = collection.value;
    if (!current) return;
    editTitle.value = current.title;
    editDescription.value = current.description ?? "";
    editOpen.value = true;
  };

  const saveEdit = async (): Promise<void> => {
    const current = collection.value;
    if (!current || submitting.value || !editTitle.value.trim()) return;
    submitting.value = true;
    try {
      const title = editTitle.value.trim();
      const description = editDescription.value.trim();
      if (current.source === "local") {
        await playlistStore.update(current.id, {
          title,
          description: description || undefined,
        });
      }
      editOpen.value = false;
      options.onEdited?.();
    } catch (err) {
      toast.error(errorMessage(err, t("liked.toast.failed")));
    } finally {
      submitting.value = false;
    }
  };

  /** 删除弹窗 */
  const deleteOpen = ref(false);
  const deleting = ref(false);

  const openDelete = (): void => {
    if (!collection.value) return;
    deleteOpen.value = true;
  };

  const confirmDelete = async (): Promise<void> => {
    const current = collection.value;
    if (!current || deleting.value) return;
    deleting.value = true;
    try {
      if (current.source === "local") {
        await playlistStore.remove(current.id);
      }
      deleteOpen.value = false;
      options.onDeleted?.();
    } catch (err) {
      toast.error(errorMessage(err, t("liked.toast.failed")));
    } finally {
      deleting.value = false;
    }
  };

  return {
    canManage,
    editOpen,
    editTitle,
    editDescription,
    submitting,
    openEdit,
    saveEdit,
    deleteOpen,
    deleting,
    openDelete,
    confirmDelete,
  };
};
