import { app, Menu, MenuItemConstructorOptions, nativeTheme, Tray } from "electron";
import type { RepeatMode, ShuffleMode } from "@shared/types/player";
import { sendToMain } from "@main/utils/broadcast";
import { appName } from "@main/utils/config";
import { loadIcon, loadThemedIcon } from "@main/utils/icon";
import { t } from "@main/utils/i18n";
import { trayLog } from "@main/utils/logger";
import { focusMainWindow } from "@main/window";

type PlayState = "playing" | "paused";

let tray: Tray | null = null;
let playState: PlayState = "paused";
let songName = "";
let liked = false;
let repeatMode: RepeatMode = "list";
let shuffleMode: ShuffleMode = "off";

const repeatLabel = (mode: RepeatMode): string =>
  ({ list: t("repeatList"), one: t("repeatOne") })[mode];

/** 获取菜单图标 */
const menuIcon = (name: string) => {
  try {
    return loadThemedIcon("tray", name, { width: 16, height: 16 });
  } catch {
    return undefined;
  }
};

/** 构建右键菜单 */
const buildMenu = (): Menu => {
  const items: MenuItemConstructorOptions[] = [
    {
      label: songName || appName,
      icon: menuIcon("music"),
      enabled: !!songName,
      click: () => focusMainWindow(),
    },
    {
      label: liked ? t("removeFromLiked") : t("addToLiked"),
      icon: menuIcon(liked ? "like" : "unlike"),
      enabled: !!songName,
      click: () => sendToMain("player:event", { type: "toggleLike" }),
    },
    { type: "separator" },
    {
      label: t("prev"),
      icon: menuIcon("prev"),
      click: () => sendToMain("player:event", { type: "prev" }),
    },
    {
      label: playState === "paused" ? t("play") : t("pause"),
      icon: menuIcon(playState === "paused" ? "play" : "pause"),
      click: () => sendToMain("player:event", { type: playState === "paused" ? "play" : "pause" }),
    },
    {
      label: t("next"),
      icon: menuIcon("next"),
      click: () => sendToMain("player:event", { type: "next" }),
    },
    { type: "separator" },
    {
      label: shuffleMode === "on" ? t("shuffle") : t("sequential"),
      icon: menuIcon(shuffleMode === "on" ? "shuffle" : "sequential"),
      submenu: [
        {
          label: t("shuffle"),
          icon: menuIcon("shuffle"),
          type: "radio",
          checked: shuffleMode === "on",
          click: () => sendToMain("player:event", { type: "setShuffle", data: { mode: "on" } }),
        },
        {
          label: t("sequential"),
          icon: menuIcon("sequential"),
          type: "radio",
          checked: shuffleMode === "off",
          click: () => sendToMain("player:event", { type: "setShuffle", data: { mode: "off" } }),
        },
      ],
    },
    {
      label: repeatLabel(repeatMode),
      icon: menuIcon(repeatMode === "one" ? "repeat-once" : "repeat"),
      submenu: [
        {
          label: t("repeatList"),
          icon: menuIcon("repeat"),
          type: "radio",
          checked: repeatMode === "list",
          click: () => sendToMain("player:event", { type: "setRepeat", data: { mode: "list" } }),
        },
        {
          label: t("repeatOne"),
          icon: menuIcon("repeat-once"),
          type: "radio",
          checked: repeatMode === "one",
          click: () => sendToMain("player:event", { type: "setRepeat", data: { mode: "one" } }),
        },
      ],
    },
    { type: "separator" },
    // 任务栏歌词
    ...[],
    { type: "separator" },
    {
      label: t("quit"),
      icon: menuIcon("power"),
      click: () => app.quit(),
    },
  ];
  return Menu.buildFromTemplate(items);
};

/** 刷新菜单和 tooltip */
export const refreshTray = (): void => {
  if (!tray) return;
  tray.setContextMenu(buildMenu());
  tray.setToolTip(songName || appName);
};

/** Initialize the tray with the icon for the current display scale. */
export const initTray = (): void => {
  const icon = loadIcon("tray/tray.png");
  tray = new Tray(icon);
  tray.setToolTip(appName);
  tray.setContextMenu(buildMenu());
  // 单击托盘图标显示窗口
  tray.on("click", () => focusMainWindow());
  // 系统主题变化时刷新菜单图标
  nativeTheme.on("updated", refreshTray);
  trayLog.info("初始化系统托盘");
};

/**
 * 更新托盘歌曲名称
 * @param name - 歌曲显示名称
 */
export const setTraySongName = (name: string): void => {
  // 限制显示长度，避免菜单过宽
  songName = name.length > 20 ? name.slice(0, 20) + "..." : name;
  refreshTray();
};

/**
 * 更新托盘播放状态
 * @param state - 播放状态
 */
export const setTrayPlayState = (state: PlayState): void => {
  playState = state;
  refreshTray();
};

/**
 * 同步播放模式到托盘（由渲染进程调用）
 * @param repeat - 循环模式
 * @param shuffle - 随机模式
 */
export const setTrayPlayMode = (repeat: RepeatMode, shuffle: ShuffleMode): void => {
  repeatMode = repeat;
  shuffleMode = shuffle;
  refreshTray();
};

/** 获取当前播放模式 */
export const getTrayPlayMode = (): { repeat: RepeatMode; shuffle: ShuffleMode } => ({
  repeat: repeatMode,
  shuffle: shuffleMode,
});

/**
 * 同步当前歌曲喜欢状态到托盘（由渲染进程调用）
 * @param value - 是否已喜欢
 */
export const setTrayLikeState = (value: boolean): void => {
  if (liked === value) return;
  liked = value;
  refreshTray();
};

/** 销毁托盘 */
export const destroyTray = (): void => {
  tray?.destroy();
  tray = null;
};
