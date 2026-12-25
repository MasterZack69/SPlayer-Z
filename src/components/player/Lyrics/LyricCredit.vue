<script setup lang="ts">
import { useMediaStore } from "@/stores/media";
import { useSettingsStore } from "@/stores/settings";
import { openExternal } from "@/utils/url";

const media = useMediaStore();
const settings = useSettingsStore();
</script>

<template>
  <div
    v-if="
      settings.lyric.showCredits && (media.lyricAuthors.length || media.lyricSongwriters.length)
    "
    class="w-full flex flex-col gap-1 text-left text-[max(0.5em,10px)]"
  >
    <div v-if="media.lyricAuthors.length" class="flex flex-wrap items-center">
      <span class="mr-2.5 text-cover/40 select-none">{{ $t("player.lyricCredit") }}</span>
      <span
        v-for="(author, idx) in media.lyricAuthors"
        :key="author"
        class="inline-flex items-center"
      >
        <a
          :href="`https://github.com/${author}`"
          class="py-0.5 rounded-md text-cover/50 transition-all duration-200 hover:text-cover hover:bg-cover/14 active:scale-95"
          @click.stop.prevent="openExternal(`https://github.com/${author}`)"
        >
          {{ "@" + author }}
        </a>
        <span v-if="idx < media.lyricAuthors.length - 1" class="whitespace-pre text-cover/30">
          {{ ", " }}
        </span>
      </span>
    </div>
    <div v-if="media.lyricSongwriters.length" class="flex flex-wrap items-center">
      <span class="mr-2.5 text-cover/40 select-none">{{ $t("player.songwriterCredit") }}</span>
      <span
        v-for="(writer, idx) in media.lyricSongwriters"
        :key="writer"
        class="py-0.5 text-cover/50"
      >
        <span>{{ writer }}</span>
        <span v-if="idx < media.lyricSongwriters.length - 1" class="whitespace-pre text-cover/30">
          {{ ", " }}
        </span>
      </span>
    </div>
  </div>
</template>
