<script setup lang="ts">
import { useStatusStore } from "@/stores/status";
import { useSettingsStore } from "@/stores/settings";
import { useHotkeyStore } from "@/stores/hotkey";
import { refreshDevices, switchDevice } from "@/core/player";

defineOptions({ inheritAttrs: false });

const { t } = useI18n();
const status = useStatusStore();
const settings = useSettingsStore();
const shortcuts = useHotkeyStore();
const volumeKeyConflict = computed(
  () =>
    settings.player.exclusiveMode &&
    status.isPlaying &&
    shortcuts.conflicts.some(
      (conflict) =>
        conflict.scope === "global" &&
        conflict.reason === "os-occupied" &&
        (conflict.id === "player.volumeUp" || conflict.id === "player.volumeDown"),
    ),
);

// 系统默认
const SYSTEM_DEFAULT = "system-default";

const current = computed(() =>
  settings.player.exclusiveMode
    ? (settings.player.exclusiveDevice ?? "")
    : (settings.player.outputDevice ?? SYSTEM_DEFAULT),
);

const options = computed(() => {
  if (settings.player.exclusiveMode)
    return status.outputDevices
      .filter((d) => d.id.startsWith("exclusive:"))
      .map((d) => ({ value: d.id, label: d.name + " (" + d.id.slice(10) + ")" }));
  const defaultName = status.outputDevices.find((device) => device.isDefault)?.name;
  const defaultLabel = defaultName
    ? `${t("settings.outputDevice.default")}（${defaultName}）`
    : t("settings.outputDevice.default");
  return [
    { value: SYSTEM_DEFAULT, label: defaultLabel },
    ...status.outputDevices
      .filter((d) => !d.id.startsWith("exclusive:"))
      .map((device) => ({ value: device.id, label: device.name })),
  ];
});

const onChange = (value: string | number | boolean) => {
  switchDevice(value === SYSTEM_DEFAULT ? null : String(value));
};

onMounted(() => {
  if (status.outputDevices.length === 0) refreshDevices();
});
</script>

<template>
  <SSelect
    :model-value="current"
    :options="options"
    :placeholder="
      t(
        settings.player.exclusiveMode
          ? 'settings.selectHardwareOutput'
          : 'settings.outputDevice.default',
      )
    "
    @update:model-value="onChange"
  />
  <p v-if="volumeKeyConflict" role="status">{{ t("settings.exclusiveKeyConflict") }}</p>
</template>
