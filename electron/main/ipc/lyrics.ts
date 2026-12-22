import { dialog, ipcMain } from "electron";
import type { LyricFormat, LyricTextResponse } from "@shared/types/lyrics";
import type { Track } from "@shared/types/player";
import { coreLog } from "@main/utils/logger";
import { t } from "@main/utils/i18n";
import { matchLocalLyric } from "@main/services/localLyricRepo";
import { getMainWindow } from "@main/window";

/** Register local lyric library IPC handlers. */
export const registerLyricsIpc = (): void => {
  ipcMain.handle(
    "lyrics:matchLocalLyric",
    async (_event, track: Track, order?: readonly LyricFormat[]): Promise<LyricTextResponse> => {
      try {
        return { ok: true, data: await matchLocalLyric(track, order) };
      } catch (err) {
        coreLog.warn(`[lyrics] matchLocalLyric(${track.title}) failed:`, err);
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
  );

  ipcMain.handle("lyrics:pickLyricRepoDir", async (): Promise<string | null> => {
    const win = getMainWindow();
    const options = {
      title: t("selectLyricFolder"),
      properties: ["openDirectory" as const],
    };
    const res = win
      ? await dialog.showOpenDialog(win, options)
      : await dialog.showOpenDialog(options);
    if (res.canceled || res.filePaths.length === 0) return null;
    return res.filePaths[0];
  });
};
