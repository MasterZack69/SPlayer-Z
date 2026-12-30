<script setup lang="ts">
withDefaults(defineProps<{ size?: number }>(), { size: 30 });
</script>

<template>
  <IconSpLogo :width="size" :height="size" aria-hidden="true" />
</template>
