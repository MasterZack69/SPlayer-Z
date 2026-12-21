import { useSettingsStore } from "@/stores/settings";
import type { SettingCategory } from "@/types/settings-schema";
import DeviceSelector from "@/components/settings/custom/DeviceSelector.vue";

import IconLucidePlay from "~icons/lucide/play";
import { getActiveDeviceId, applyOutputSelection } from "@/core/player";
import { setDeviceVolume } from "@/services/deviceVolume";
import { useStatusStore } from "@/stores/status";

const playerCategory: SettingCategory = {
  id: "player",
  icon: IconLucidePlay,
  sections: [
    {
      id: "playControl",
      items: [
        {
          key: "keepScreenAwake",
          type: "switch",
          binding: { store: "settings", path: "system.player.keepScreenAwake" },
          defaultValue: true,
        },
        {
          key: "autoPlay",
          type: "switch",
          binding: { store: "settings", path: "system.player.autoPlay" },
          defaultValue: true,
        },
        {
          key: "rememberLastTrack",
          type: "switch",
          binding: { store: "settings", path: "system.player.rememberLastTrack" },
          defaultValue: false,
        },
        {
          key: "searchPlayBehavior",
          type: "select",
          binding: { store: "settings", path: "player.searchPlayBehavior" },
          options: [
            { value: "current", labelKey: "settings.searchPlayBehavior.current" },
            { value: "all", labelKey: "settings.searchPlayBehavior.all" },
          ],
          defaultValue: "current",
        },
        {
          key: "fadeEnabled",
          type: "switch",
          binding: { store: "settings", path: "system.player.fadeEnabled" },
          defaultValue: true,
          children: [
            {
              key: "fadeDuration",
              type: "slider",
              binding: { store: "settings", path: "system.player.fadeDuration" },
              min: 100,
              max: 600,
              step: 100,
              defaultValue: 200,
              marks: { 100: "100", 200: "200", 600: "600" },
            },
          ],
        },
        {
          key: "loudnessNormalization",
          type: "switch",
          binding: { store: "settings", path: "system.player.loudnessNormalization" },
          defaultValue: false,
          tag: { text: "Beta" },
        },
      ],
    },
    {
      id: "spatialAudio",
      items: [
        {
          key: "spatialAudio",
          type: "switch",
          binding: { store: "settings", path: "system.player.spatialAudio.enabled" },
          defaultValue: false,
          tag: { text: "Beta" },
          children: [
            {
              key: "spatialMultichannel",
              type: "switch",
              binding: { store: "settings", path: "system.player.spatialAudio.multichannel" },
              defaultValue: true,
            },
            {
              key: "spatialStereo",
              type: "switch",
              binding: { store: "settings", path: "system.player.spatialAudio.stereo" },
              defaultValue: false,
            },
            {
              key: "spatialHrtf",
              type: "select",
              binding: { store: "settings", path: "system.player.spatialAudio.hrtf" },
              options: [
                { value: "kemar", labelKey: "settings.spatialHrtf.kemar" },
                { value: "synthetic", labelKey: "settings.spatialHrtf.synthetic" },
              ],
              defaultValue: "kemar",
            },
            {
              key: "spatialReflections",
              type: "switch",
              binding: { store: "settings", path: "system.player.spatialAudio.reflections" },
              defaultValue: false,
            },
            {
              key: "spatialReverb",
              type: "switch",
              binding: { store: "settings", path: "system.player.spatialAudio.reverb" },
              defaultValue: false,
            },
          ],
          hideChildren: true,
          childrenCondition: () => useSettingsStore().system.player.spatialAudio.enabled,
        },
      ],
    },
    {
      id: "exclusiveMode",
      items: [
        {
          key: "exclusivePlayback",
          type: "switch",
          binding: { store: "settings", path: "player.exclusiveMode" },
          defaultValue: false,
          action: () => applyOutputSelection(),
        },
        {
          key: "rememberTrackVolume",
          type: "switch",
          binding: { store: "settings", path: "player.rememberTrackVolume" },
          defaultValue: false,
          disabled: () => !useSettingsStore().player.exclusiveMode,
        },
      ],
    },
    {
      id: "audioSource",
      items: [
        {
          key: "preloadNextTrack",
          type: "switch",
          binding: { store: "settings", path: "player.preloadNextTrack" },
          defaultValue: false,
          action: (enabled) => {
            if (!enabled) useSettingsStore().player.transitionMode = "none";
          },
        },
      ],
    },
    {
      id: "playbackTransition",
      items: [
        {
          key: "transitionMode",
          type: "select",
          binding: { store: "settings", path: "player.transitionMode" },
          options: [
            { value: "none", labelKey: "settings.transitionMode.none" },
            { value: "crossfade", labelKey: "settings.transitionMode.crossfade" },
          ],
          defaultValue: "none",
          action: (mode) => {
            if (mode === "crossfade") useSettingsStore().player.preloadNextTrack = true;
          },
          children: [
            {
              key: "transitionPreference",
              type: "select",
              binding: { store: "settings", path: "player.transitionPreference" },
              options: [
                { value: "conservative", labelKey: "settings.transitionPreference.conservative" },
                { value: "standard", labelKey: "settings.transitionPreference.standard" },
                { value: "eager", labelKey: "settings.transitionPreference.eager" },
              ],
              defaultValue: "standard",
            },
          ],
          childrenCondition: () => useSettingsStore().player.transitionMode === "crossfade",
          hideChildren: true,
        },
      ],
    },
    {
      id: "musicSpectrum",
      tag: { text: "Beta" },
      items: [
        {
          key: "enableSpectrum",
          type: "switch",
          binding: { store: "settings", path: "player.enableSpectrum" },
          defaultValue: false,
          children: [
            {
              key: "spectrumBarWidth",
              type: "slider",
              binding: { store: "settings", path: "player.spectrumBarWidth" },
              min: 1,
              max: 12,
              step: 1,
              defaultValue: 4,
              marks: { 1: "1", 4: "4", 8: "8", 12: "12" },
            },
            {
              key: "reverseSpectrum",
              type: "switch",
              binding: { store: "settings", path: "player.reverseSpectrum" },
              defaultValue: false,
            },
          ],
        },
      ],
    },

    {
      id: "device",
      items: [
        {
          key: "outputDevice",
          type: "custom",
          component: DeviceSelector,
        },
        {
          key: "rememberDeviceVolume",
          type: "switch",
          binding: { store: "settings", path: "player.rememberDeviceVolume" },
          defaultValue: false,
          action: (enabled) => {
            if (enabled) {
              const activeId = getActiveDeviceId();
              if (activeId) setDeviceVolume(activeId, useStatusStore().volume);
            }
          },
        },
        {
          key: "pauseOnDeviceSwitch",
          type: "switch",
          binding: { store: "settings", path: "player.pauseOnDeviceSwitch" },
          defaultValue: false,
          action: (enabled) =>
            window.api.player.setPauseOnDeviceSwitch(Boolean(enabled)).then(() => {}),
        },
      ],
    },
  ],
};

export default playerCategory;
