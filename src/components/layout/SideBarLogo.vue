<script setup lang="ts">
defineProps<{
  collapsed: boolean;
}>();

const router = useRouter();

/** Navigate to the application home page. */
const goHome = (): void => {
  router.push("/");
};
</script>

<template>
  <div class="flex items-center justify-center h-16 shrink-0 px-4">
    <div
      role="link"
      tabindex="0"
      class="inline-flex items-center cursor-pointer transform-gpu transition-transform duration-300 hover:scale-105 active:scale-100"
      @click="goHome"
      @keydown.enter="goHome"
      @keydown.space.prevent="goHome"
    >
      <SLogo :size="30" class="sidebar-logo shrink-0" />
      <span
        class="text-[22px] text-primary mt-0.5 leading-10 overflow-hidden whitespace-nowrap font-semibold transition-[width,opacity,margin] duration-300"
        :class="collapsed ? 'w-0 opacity-0 ml-0' : 'w-[110px] ml-2'"
      >
        SPlayer-Z
      </span>
    </div>
  </div>
</template>

<style scoped>
.sidebar-logo {
  --logo-disc: rgb(var(--s-primary) / 0.3);
  --logo-note: rgb(var(--s-primary));
  --logo-letter: rgb(var(--s-on-primary));
}
</style>
