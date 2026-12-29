import type { HotkeyBindingsMap } from "./hotkey";

/** 支持的语言代码 */
export type LocaleCode = "zh-CN" | "en-US";

/** 语言选项 */
export const LOCALES: { value: LocaleCode; label: string }[] = [
  { value: "zh-CN", label: "简体中文" },
  { value: "en-US", label: "English" },
];

/** 均衡器预设标识 */
export type EqualizerPreset =
  | "flat"
  | "custom"
  | "pop"
  | "rock"
  | "classical"
  | "electronic"
  | "bass"
  | "vocal"
  | "dance"
  | "soft";

/** 均衡器配置 */
export interface EqualizerSettings {
  /** 是否启用均衡器 */
  enabled: boolean;
  /** 当前选中的预设 */
  preset: EqualizerPreset;
  /** 10 频段增益（dB），范围 [-15, 15]，对应 31/62/125/250/500/1k/2k/4k/8k/16k Hz */
  bands: number[];
  /** 前级增益（dB），范围 [-12, 12] */
  preamp: number;
}

/** 播放器配置 */
export interface PlayerSettings {
  /** 加载后自动播放 */
  autoPlay: boolean;
  /** Keep the display awake only while audio is playing. */
  keepScreenAwake: boolean;
  /** 记忆上次播放的歌曲 */
  rememberLastTrack: boolean;
  /** 是否启用渐入渐出 */
  fadeEnabled: boolean;
  /** 渐入渐出时长（毫秒） */
  fadeDuration: number;
  /** 输出设备名称，null 为系统默认 */
  outputDevice: string | null;
  /** 默认音量（0.0 ~ 1.0） */
  volume: number;
  /** 音量均衡（响度归一化） */
  loudnessNormalization: boolean;
  /** Local headphone rendering preferences applied when a track is loaded. */
  spatialAudio: {
    enabled: boolean;
    multichannel: boolean;
    stereo: boolean;
    hrtf: "kemar" | "synthetic";
    reflections: boolean;
    reverb: boolean;
  };
  /** 均衡器配置 */
  equalizer: EqualizerSettings;
  /** 按 `{Track.id}|{歌词源}` 记忆的歌词偏移（ms，正值为歌词提前）；为 0 时不写入 */
  lyricOffsets: Record<string, number>;
}

/** 媒体集成配置 */
export interface MediaSettings {
  /** 是否启用系统媒体控件（Linux MPRIS） */
  systemMediaControls: boolean;
  /** Opt in to sharing playback through the local Discord desktop client. */
  discordRichPresence: boolean;
}

/** 音乐库配置 */
export interface LibrarySettings {
  /** 扫描目录列表 */
  scanDirs: string[];
  /** Separators used when splitting multiple artists in local music tags. */
  artistSeparators: string[];
}

/** 流媒体总开关 */
export interface StreamingSettings {
  /** 启用流媒体；关闭后侧边栏隐藏入口 */
  enabled: boolean;
}

/** 缓存配置 */
export interface CacheSettings {
  /** 自定义缓存目录；null 使用默认 {userData}/app-data/cache */
  dir: string | null;
}

/** File usage and separately stored results that can be cleared in Settings. */
export interface CacheStat {
  id: "covers" | "backgrounds" | "analysis";
  kind: "file";
  path: string;
  size: number;
  hasResults?: boolean;
}

/** 主窗口几何 */
export interface MainWindowState {
  width: number;
  height: number;
  x: number | null;
  y: number | null;
  maximized: boolean;
}

/** 窗口几何状态 */
export interface WindowStates {
  main: MainWindowState;
}

/** Local lyric repository configuration. */
export interface LocalLyricSettings {
  /** Whether matches from the local lyric library override other sources. */
  enableLocalLyricOverride: boolean;
  /** Ordered list of directories scanned recursively for lyric files. */
  repoDirs: string[];
}

/** 后端配置汇总 */
export interface SystemConfig {
  /** 播放器配置 */
  player: PlayerSettings;
  /** 媒体集成配置 */
  media: MediaSettings;
  /** 音乐库配置 */
  library: LibrarySettings;
  /** 缓存配置 */
  cache: CacheSettings;
  /** 流媒体总开关 */
  streaming: StreamingSettings;
  /** Local lyric library settings. */
  localLyric: LocalLyricSettings;
  /** 系统配置 */
  system: {
    /** 记忆窗口状态 */
    rememberWindowState: boolean;
    /** 开启无边框主窗口 */
    borderlessWindow: boolean;
    /** 界面缩放百分比（50-200，默认 100） */
    uiZoom: number;
    /** 首启引导是否已完成 */
    onboardingCompleted: boolean;
    /** 用户已同意的协议版本号 */
    agreedAgreementVersion: number;
    /** 注册为 Orpheus 协议处理程序，抢占网页端「用客户端打开」 */
    registerOrpheusProtocol: boolean;
  };
  /** 窗口几何状态（运行时自动记录，非用户主动配置） */
  windowStates: WindowStates;
  /** Shortcut overrides (owned by the hotkey module). */
  hotkeys: {
    globalEnabled: boolean;
    bindings: Partial<HotkeyBindingsMap>;
  };
}

/** 配置 API */
export interface ConfigApi {
  /** 获取单个配置项（点号路径，如 "player.fadeDuration"） */
  get: (keyPath: string) => Promise<unknown>;
  /** Return after the single setting has been atomically persisted to disk. */
  set: (keyPath: string, value: unknown) => Promise<void>;
  /** 获取全部配置 */
  getAll: () => Promise<SystemConfig>;
  /** Reset configuration to defaults and return the persisted snapshot. */
  reset: () => Promise<SystemConfig>;
  /** Restore an imported backup and return the migrated, persisted snapshot. */
  replaceAll: (config: unknown) => Promise<SystemConfig>;
  /** 写入用户选择的备份文件 */
  exportToFile: (payload: unknown) => Promise<{ ok: boolean; reason?: "canceled" | "writeFailed" }>;
  /** 读取用户选择的备份文件 */
  importFromFile: () => Promise<
    { ok: true; data: unknown } | { ok: false; reason: "canceled" | "readFailed" | "parseFailed" }
  >;
}
