<script setup lang="ts">
import type { FunctionDirective } from "vue";
import type { LyricFormat, LyricLine } from "@shared/types/lyrics";
import { useSettingsStore } from "@/stores/settings";
import { parseLyricMarkdown, renderLyricMarkdown } from "@/utils/lyric/markdown";
import AMLLLyrics from "./AMLLLyrics.vue";
import LyricCredit from "./LyricCredit.vue";

const props = withDefaults(
  defineProps<{
    /** Lines in source order. */
    lyricLines: LyricLine[];
    /** Whether the text has no playback timeline. */
    untimed?: boolean;
    /** Format of the active lyric source. */
    lyricFormat?: LyricFormat | null;
    /** Initial playback position in milliseconds. */
    initialTime?: number;
    /** Whether playback is running. */
    playing?: boolean;
  }>(),
  {
    initialTime: 0,
    playing: false,
  },
);

const emit = defineEmits<{
  (e: "seek", timeMs: number): void;
  (e: "ready"): void;
}>();

const settings = useSettingsStore();

/**
 * Render text and supported emphasis without interpreting lyric markup as HTML.
 * @param element - Main or auxiliary text container.
 * @param binding - Current and previously rendered source text.
 */
const vLyricText: FunctionDirective<HTMLElement, string> = (element, binding) => {
  if (binding.value === binding.oldValue) return;
  const { text, styles } = parseLyricMarkdown(binding.value);
  element.textContent = text;
  renderLyricMarkdown(element, styles);
};

type LyricPlayerInstance = {
  setCurrentTime: (time: number, isSeeking?: boolean) => void;
  freeze: () => void;
  resume: () => void;
};

const lyricPlayerRef = ref<LyricPlayerInstance | null>(null);

/**
 * Synchronize AMLL with playback.
 * @param time - Playback position in milliseconds.
 * @param isSeeking - Whether this update is an explicit seek.
 */
const setCurrentTime = (time: number, isSeeking = false) => {
  lyricPlayerRef.value?.setCurrentTime(time, isSeeking);
};

/** Suspend lyric rendering while the player is hidden. */
const freeze = () => {
  lyricPlayerRef.value?.freeze();
};

/** Resume lyric rendering with the latest buffered lines. */
const resume = () => {
  lyricPlayerRef.value?.resume();
};

defineExpose({
  setCurrentTime,
  freeze,
  resume,
});
</script>

<template>
  <div
    v-if="untimed"
    class="untimed-lyrics h-full overflow-y-auto overscroll-contain scrollbar-hidden"
    tabindex="0"
    @vue:mounted="emit('ready')"
  >
    <div
      v-for="(line, index) in lyricLines"
      :key="index"
      class="py-[0.4em]"
      :class="{ 'text-right': line.isDuet, 'opacity-80': line.isBG }"
    >
      <p v-lyric-text="line.words.map((word) => word.word).join('')" :lang="line.language" />
      <p
        v-if="settings.lyric.showTranslation && line.translatedLyric"
        v-lyric-text="line.translatedLyric"
        class="sub-line"
      />
      <p
        v-if="settings.lyric.showRomanization && line.romanLyric"
        v-lyric-text="line.romanLyric"
        class="sub-line"
      />
    </div>
    <slot name="bottom">
      <LyricCredit />
    </slot>
  </div>
  <AMLLLyrics
    v-else
    ref="lyricPlayerRef"
    :lyric-lines="props.lyricLines"
    :lyric-format="props.lyricFormat"
    :initial-time="props.initialTime"
    :playing="props.playing"
    :align-position="settings.lyric.alignPosition"
    :word-fade-width="settings.lyric.wordFadeWidth"
    :hide-passed-lines="settings.lyric.hidePassedLines"
    :enable-blur="settings.lyric.enableBlur"
    :show-translation="settings.lyric.showTranslation"
    :show-ruby="settings.lyric.showRuby"
    :show-romanization="settings.lyric.showRomanization"
    :show-word-romanization="settings.lyric.showWordRomanization"
    :bg-always-below="settings.lyric.bgAlwaysBelow"
    @seek="emit('seek', $event)"
    @ready="emit('ready')"
  >
    <template #bottom>
      <slot name="bottom">
        <LyricCredit />
      </slot>
    </template>
  </AMLLLyrics>
</template>

<style scoped>
.untimed-lyrics {
  padding-inline: 1em;
  line-height: 1.3;
  overflow-wrap: anywhere;
}

/* Let the first and last lines scroll clear of the player edge masks. */
.untimed-lyrics::before,
.untimed-lyrics::after {
  content: "";
  display: block;
  height: 10%;
}

.untimed-lyrics::after {
  height: 25%;
}

.sub-line {
  font-size: var(--lp-sub-font-size, max(0.5em, 10px));
  opacity: 0.6;
}
</style>
