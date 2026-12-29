import fs from "node:fs/promises";
import { refreshPowerBlocker } from "@main/utils/powerBlocker";
import { dialog, ipcMain } from "electron";
import { store } from "@main/store";
import type { ConfigPath } from "@main/store/types";
import { t } from "@main/utils/i18n";
import { systemLog } from "@main/utils/logger";
import { enable as enableMedia, disable as disableMedia } from "@main/services/media";
import { discordPresence } from "@main/services/discord/presence";
import {
  setFadeDuration,
  setNormalizationEnabled,
  syncSpatialAudio,
  setEqualizerEnabled,
  setEqualizerBands,
  setPreampGain,
} from "@main/services/engine";
import type { EqualizerSettings } from "@shared/types/settings";
import { applyMainWindowZoom } from "@main/window";

import { setOrpheusProtocolRegistered } from "@main/services/orpheus";
import { pruneLocalLyricRepos } from "@main/services/localLyricRepo";

/**
 * Apply integration and playback changes after saving configuration.
 * @param keyPath - Updated configuration path.
 * @param value - Saved configuration value.
 * @param previousEqualizer - Previous equalizer settings when replacing the whole equalizer group.
 */
const applyConfigChange = (
  keyPath: string,
  value: unknown,
  previousEqualizer?: EqualizerSettings,
): void => {
  if (keyPath === "player.spatialAudio" || keyPath.startsWith("player.spatialAudio.")) {
    syncSpatialAudio();
    return;
  }
  switch (keyPath) {
    case "player.keepScreenAwake":
      refreshPowerBlocker();
      break;
    case "media.systemMediaControls":
      value ? enableMedia() : disableMedia();
      break;
    case "media":
    case "media.discordRichPresence":
      discordPresence.configure(store.get("media"));
      break;
    case "player.fadeEnabled":
    case "player.fadeDuration": {
      const { fadeEnabled, fadeDuration } = store.get("player");
      setFadeDuration(fadeEnabled ? fadeDuration : 0);
      break;
    }
    case "player.loudnessNormalization":
      setNormalizationEnabled(value as boolean);
      break;
    case "player.equalizer": {
      const { enabled, bands, preamp } = store.get("player.equalizer");
      if (bands.some((gain, index) => gain !== previousEqualizer?.bands[index])) {
        setEqualizerBands(bands);
      }
      if (preamp !== previousEqualizer?.preamp) setPreampGain(preamp);
      if (enabled !== previousEqualizer?.enabled) setEqualizerEnabled(enabled);
      break;
    }
    case "player.equalizer.enabled":
      setEqualizerEnabled(value as boolean);
      break;
    case "player.equalizer.bands":
      setEqualizerBands(value as number[]);
      break;
    case "player.equalizer.preamp":
      setPreampGain(value as number);
      break;
    case "system.registerOrpheusProtocol":
      setOrpheusProtocolRegistered(value as boolean);
      break;
    case "system.uiZoom":
      applyMainWindowZoom();
      break;
    case "localLyric":
    case "localLyric.repoDirs":
    case "localLyric.enableLocalLyricOverride":
      pruneLocalLyricRepos();
      break;
  }
};

/** Register configuration IPC and apply saved playback preferences. */
export const registerConfigIpc = (): void => {
  ipcMain.handle("config:get", (_event, keyPath: string) => store.get(keyPath as ConfigPath));
  ipcMain.handle("config:set", (_event, keyPath: string, value: unknown) => {
    if (keyPath === "media.discordApplicationId") {
      throw new Error("The Discord application ID is fixed by SPlayer-Z");
    }
    const previousEqualizer =
      keyPath === "player.equalizer" ? store.get("player.equalizer") : undefined;
    store.setAndFlush(keyPath, value);
    try {
      applyConfigChange(keyPath, value, previousEqualizer);
    } catch (error) {
      systemLog.error(`[config] Failed to apply saved setting: ${keyPath}`, error);
    }
  });
  ipcMain.handle("config:getAll", () => store.store);
  ipcMain.handle("config:reset", () => {
    store.clear();
    discordPresence.configure(store.get("media"));
    syncSpatialAudio();
    refreshPowerBlocker();
    pruneLocalLyricRepos();
    return store.store;
  });

  /** 替换整盘配置 */
  ipcMain.handle("config:replaceAll", (_event, payload: unknown) => {
    store.replaceAll(payload);
    discordPresence.configure(store.get("media"));
    syncSpatialAudio();
    refreshPowerBlocker();
    pruneLocalLyricRepos();
    return store.store;
  });

  /** 备份 */
  ipcMain.handle(
    "config:exportToFile",
    async (
      _event,
      payload: unknown,
    ): Promise<{ ok: boolean; reason?: "canceled" | "writeFailed" }> => {
      const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      const result = await dialog.showSaveDialog({
        title: t("exportSettingsBackup"),
        defaultPath: `splayer-settings-${stamp}.json`,
        filters: [{ name: "JSON", extensions: ["json"] }],
      });
      if (result.canceled || !result.filePath) return { ok: false, reason: "canceled" };
      try {
        await fs.writeFile(result.filePath, JSON.stringify(payload, null, 2), "utf-8");
        systemLog.info(`[config] settings exported to ${result.filePath}`);
        return { ok: true };
      } catch (err) {
        systemLog.error("[config] exportToFile failed", err);
        return { ok: false, reason: "writeFailed" };
      }
    },
  );

  /** 恢复 */
  ipcMain.handle(
    "config:importFromFile",
    async (): Promise<
      { ok: true; data: unknown } | { ok: false; reason: "canceled" | "readFailed" | "parseFailed" }
    > => {
      const result = await dialog.showOpenDialog({
        title: t("selectSettingsBackup"),
        filters: [{ name: "JSON", extensions: ["json"] }],
        properties: ["openFile"],
      });
      if (result.canceled || result.filePaths.length === 0) {
        return { ok: false, reason: "canceled" };
      }
      try {
        const text = await fs.readFile(result.filePaths[0], "utf-8");
        try {
          return { ok: true, data: JSON.parse(text) };
        } catch (err) {
          systemLog.error("[config] importFromFile parse failed", err);
          return { ok: false, reason: "parseFailed" };
        }
      } catch (err) {
        systemLog.error("[config] importFromFile read failed", err);
        return { ok: false, reason: "readFailed" };
      }
    },
  );
};
