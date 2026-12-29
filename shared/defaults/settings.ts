import type { SystemConfig } from "../types/settings";
import { defaultHotkeyConfig } from "./hotkeys";

/**
 * 灵动岛基准高度（缩放比例 = 1 时的物理像素，等于"主行高度")
 * 主行高度 = DYNAMIC_ISLAND_BASE_HEIGHT * scale
 * 双行模式下窗口最终高度 = 主行高度 + 副行高度
 * 主进程按渲染端上报的最终高度 setBounds
 */
export const DYNAMIC_ISLAND_BASE_HEIGHT = 40;

/** 默认配置 */
export const defaultSystemConfig: SystemConfig = {
  player: {
    autoPlay: false,
    keepScreenAwake: true,
    rememberLastTrack: true,
    fadeEnabled: true,
    fadeDuration: 200,
    outputDevice: null,
    volume: 1,
    loudnessNormalization: false,
    spatialAudio: {
      enabled: false,
      multichannel: true,
      stereo: false,
      hrtf: "kemar",
      reflections: false,
      reverb: false,
    },
    equalizer: {
      enabled: false,
      preset: "flat",
      bands: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
      preamp: 0,
    },
    lyricOffsets: {},
  },
  media: {
    systemMediaControls: true,
    discordRichPresence: false,
  },
  library: {
    scanDirs: [],
    artistSeparators: ["/", "&", ";", ",", "×", "|", "、", "，", "feat.", "ft."],
  },
  cache: {
    dir: null,
  },
  streaming: {
    enabled: true,
  },
  localLyric: {
    enableLocalLyricOverride: false,
    repoDirs: [],
  },
  system: {
    rememberWindowState: true,
    borderlessWindow: true,
    uiZoom: 100,
    onboardingCompleted: false,
    agreedAgreementVersion: 1,
    registerOrpheusProtocol: false,
  },
  windowStates: {
    main: {
      width: 1280,
      height: 800,
      x: null,
      y: null,
      maximized: false,
    },
  },
  // Persist only user overrides so explicit null unbindings are preserved.
  hotkeys: {
    globalEnabled: defaultHotkeyConfig.globalEnabled,
    bindings: {},
  },
};
