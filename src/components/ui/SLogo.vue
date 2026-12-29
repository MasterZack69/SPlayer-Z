<script setup lang="ts">
withDefaults(defineProps<{ size?: number }>(), { size: 30 });

const logo = `${import.meta.env.BASE_URL}icons/logo.svg`;
</script>

<template>
  <img :src="logo" :width="size" :height="size" alt="" draggable="false" />
</template>
