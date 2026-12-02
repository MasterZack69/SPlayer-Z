import { ElectronAPI } from "@electron-toolkit/preload";
import { PlayerApi, Track } from "@shared/types/player";
import { ConfigApi, LocaleCode } from "@shared/types/settings";
import { LibraryApi } from "@shared/types/library";
import { NowPlayingApi } from "@shared/types/nowPlaying";
import { WindowApi } from "@shared/types/window";
import { HotkeyApi } from "@shared/types/hotkey";
import { StreamingApi } from "@shared/types/streaming";
import { IpcResponse } from "@shared/types/player";
import { StatsApi } from "@shared/types/stats";
import { PlaylistApi } from "@shared/types/playlist";
import { OpenccApi } from "@shared/types/opencc";
import { AnalysisApi } from "@shared/types/analysis";
import { LyricsApi } from "@shared/types/lyrics";

declare global {
  interface Window {
    electron: ElectronAPI;
    api: {
      analysis: AnalysisApi;
      config: ConfigApi;
      player: PlayerApi;
      system: {
        installType: "appimage" | "package";
        platform: "linux";
        osInfo: {
          type: string;
          arch: string;
          release: string;
        };
        toggleDevTools: () => Promise<void>;
        showInExplorer: (filePath: string) => Promise<void>;
        copyTrackFile: (track: Track) => Promise<boolean>;
        openLogsDir: () => Promise<string>;
        setLocale: (locale: LocaleCode) => void;
        focusMainWindow: () => Promise<void>;
        openSettings: (category?: string, highlight?: string) => Promise<void>;
        onOpenSettings: (
          callback: (payload: { category?: string; highlight?: string }) => void,
        ) => () => void;
        listFonts: () => Promise<string[]>;
        fetchRemoteBytes: (url: string) => Promise<IpcResponse<Buffer | null>>;
        saveFile: (
          data: ArrayBuffer,
          fileName: string,
          title?: string,
        ) => Promise<{ success: boolean; path?: string; error?: string; canceled?: boolean }>;
        relaunch: () => Promise<void>;
        onProtocolUrl: (callback: (url: string) => void) => () => void;
        consumePendingProtocolUrl: () => Promise<string | null>;
        onOpenFiles: (callback: (files: string[]) => void) => () => void;
        consumePendingAudioFiles: () => Promise<string[]>;
        getPathForFile: (file: File) => string;
      };
      library: LibraryApi;
      playlist: PlaylistApi;
      window: WindowApi;
      nowPlaying: NowPlayingApi;
      opencc: OpenccApi;
      theme: {
        pickBackgroundImage: () => Promise<string | null>;
        clearBackgroundImages: () => Promise<void>;
      };
      cache: {
        getStats: () => Promise<{ id: string; kind: "file"; path: string; size: number }[]>;
        clear: (id: string) => Promise<void>;
        clearAllByKind: (kind: "file") => Promise<void>;
        getDir: () => Promise<string>;
        pickDir: () => Promise<{ ok: boolean; dir: string; reason?: "canceled" | "notEmpty" }>;
        resetDir: () => Promise<string>;
      };
      stats: StatsApi;
      hotkey: HotkeyApi;
      streaming: StreamingApi;
      lyrics: LyricsApi;
    };
  }
}
