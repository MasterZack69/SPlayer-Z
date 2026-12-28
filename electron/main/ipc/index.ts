import { registerSystemIpc } from "./system";
import { registerPlayerIpc } from "./player";
import { registerConfigIpc } from "./config";
import { registerLibraryIpc } from "./library";
import { registerNowPlayingIpc } from "./nowPlaying";
import { registerWindowIpc } from "./window";
import { registerHotkeyIpc } from "./hotkey";
import { registerThemeIpc } from "./theme";
import { registerStreamingIpc } from "./streaming";
import { registerCacheIpc } from "./cache";
import { registerStatsIpc } from "./stats";
import { registerPlaylistIpc } from "./playlist";
import { registerOpenccIpc } from "./opencc";
import { registerAnalysisIpc } from "./analysis";
import { registerLyricsIpc } from "./lyrics";

/**
 * Register the main process IPC handlers.
 * @param onStartupComplete - Initialize app services after the main window starts.
 */
export const registerIpcHandlers = (onStartupComplete: () => void): void => {
  registerSystemIpc();
  registerPlayerIpc();
  registerConfigIpc();
  registerLibraryIpc();
  registerNowPlayingIpc();
  registerWindowIpc(onStartupComplete);
  registerOpenccIpc();
  registerHotkeyIpc();
  registerThemeIpc();
  registerStreamingIpc();
  registerPlaylistIpc();
  const analysisCache = registerAnalysisIpc();
  registerCacheIpc(analysisCache);
  registerStatsIpc();
  registerLyricsIpc();
};
