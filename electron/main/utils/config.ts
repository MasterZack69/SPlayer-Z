import { is } from "@electron-toolkit/utils";
import { app } from "electron";
import path from "node:path";
import { store } from "@main/store";
import { defaultCacheDir } from "./paths";

/**
 * 是否为开发环境
 * @returns boolean
 */
export const isDev = is.dev;

/**
 * 软件版本
 * @returns string
 */
export const appVersion = app.getVersion();

/** 应用名称 */
export const appName = app.getName();

/** 当前生效的缓存根目录 */
export const getAppCacheDir = (): string => store.get("cache.dir") || defaultCacheDir;

/** 当前生效的封面缩略图目录 */
export const getCoverCacheDir = (): string => path.join(getAppCacheDir(), "covers");

/** 当前生效的背景图目录 */
export const getBackgroundsDir = (): string => path.join(getAppCacheDir(), "backgrounds");

/** @returns Directory for recent local spectrogram reports. */
export const getAnalysisCacheDir = (): string => path.join(getAppCacheDir(), "analysis");
