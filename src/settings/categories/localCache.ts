import type { SettingCategory } from "@/types/settings-schema";
import ArtistSeparatorsConfig from "@/components/settings/custom/ArtistSeparatorsConfig.vue";
import FileCacheManager from "@/components/settings/custom/FileCacheManager.vue";
import IconLucideHardDrive from "~icons/lucide/hard-drive";

const localCacheCategory: SettingCategory = {
  id: "localCache",
  icon: IconLucideHardDrive,
  sections: [
    {
      id: "localLibrary",
      items: [{ key: "artistSeparators", type: "custom", component: ArtistSeparatorsConfig }],
    },
    {
      id: "cache",
      items: [
        {
          key: "fileCacheManager",
          type: "custom",
          component: FileCacheManager,
          fullWidth: true,
          keywords: ["settings.cacheDir.label", "settings.fileClearAll.label"],
        },
      ],
    },
  ],
};

export default localCacheCategory;
