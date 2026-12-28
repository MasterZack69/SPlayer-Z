import type { CacheStat } from "@shared/types/settings";

type CacheKind = CacheStat["kind"];

const stats = ref<CacheStat[]>([
  { id: "covers", kind: "file", path: "", size: 0 },
  { id: "backgrounds", kind: "file", path: "", size: 0 },
]);
const cacheDir = ref<string>("");
const loading = ref(false);
const clearingId = ref<string | null>(null);
const clearingKind = ref<CacheKind | null>(null);

/** Refresh file sizes and saved verdict availability when Settings opens. */
const refresh = async (): Promise<void> => {
  loading.value = true;
  try {
    const [list, dir] = await Promise.all([window.api.cache.getStats(), window.api.cache.getDir()]);
    stats.value = list;
    cacheDir.value = dir;
  } finally {
    loading.value = false;
  }
};

const setCacheDir = (dir: string): void => {
  cacheDir.value = dir;
};

/** @returns Shared cache usage and controls for the settings panel. */
export const useCacheStats = () => ({
  stats,
  cacheDir,
  loading,
  clearingId,
  clearingKind,
  refresh,
  setCacheDir,
});

export type { CacheKind, CacheStat };
