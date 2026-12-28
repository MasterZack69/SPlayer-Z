import { dialog, ipcMain } from "electron";
import path from "node:path";
import fs from "node:fs/promises";
import { existsSync, type Dirent } from "node:fs";
import { store } from "@main/store";
import {
  getAnalysisCacheDir,
  getAppCacheDir,
  getCoverCacheDir,
  getBackgroundsDir,
} from "@main/utils/config";
import { syncCoverCacheDir } from "@main/services/engine";
import { t } from "@main/utils/i18n";
import { systemLog } from "@main/utils/logger";
import { defaultCacheDir } from "@main/utils/paths";
import type { CacheStat } from "@shared/types/settings";
import type { AnalysisCache } from "./analysis";

type CacheCategory = CacheStat["id"];
type CacheKind = CacheStat["kind"];

/**
 * 递归累计目录占用
 * @param dir - 目录路径
 * @returns 占用字节数
 */
const dirSize = async (dir: string): Promise<number> => {
  let entries: Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  const sizes = await Promise.all(
    entries.map(async (entry) => {
      const full = path.join(dir, entry.name);
      try {
        if (entry.isDirectory()) return await dirSize(full);
        if (entry.isFile()) return (await fs.stat(full)).size;
      } catch {}
      return 0;
    }),
  );
  return sizes.reduce((sum, item) => sum + item, 0);
};

/**
 * 清空目录但保留目录本身
 * @param dir - 目录路径
 */
const clearDir = async (dir: string): Promise<void> => {
  if (!existsSync(dir)) return;
  const entries = await fs.readdir(dir);
  await Promise.all(
    entries.map((name) => fs.rm(path.join(dir, name), { recursive: true, force: true })),
  );
};

/**
 * 目录是否为空（不存在视为空）
 * @param dir - 目录路径
 * @returns 是否为空
 */
const isDirEmpty = async (dir: string): Promise<boolean> => {
  if (!existsSync(dir)) return true;
  const entries = await fs.readdir(dir);
  return entries.length === 0;
};

/**
 * 类别 → 介质 / 占用统计 / 路径展示 / 清空动作
 * @param category - 类别
 * @returns 介质 / 占用统计 / 路径展示 / 清空动作
 */
const categoryHandlers: Record<
  CacheCategory,
  {
    kind: CacheKind;
    path: () => string;
    size: () => number | Promise<number>;
    clear: () => void | Promise<void>;
  }
> = {
  covers: {
    kind: "file",
    path: getCoverCacheDir,
    size: () => dirSize(getCoverCacheDir()),
    clear: () => clearDir(getCoverCacheDir()),
  },
  backgrounds: {
    kind: "file",
    path: getBackgroundsDir,
    size: () => dirSize(getBackgroundsDir()),
    clear: () => clearDir(getBackgroundsDir()),
  },
  analysis: {
    kind: "file",
    path: getAnalysisCacheDir,
    size: () => dirSize(getAnalysisCacheDir()),
    clear: () => clearDir(getAnalysisCacheDir()),
  },
};

/**
 * 按介质类型获取类别列表
 * @param kind - 介质类型
 * @returns 类别列表
 */
const idsByKind = (kind: CacheKind): CacheCategory[] =>
  (Object.keys(categoryHandlers) as CacheCategory[]).filter(
    (id) => categoryHandlers[id].kind === kind,
  );

/**
 * Register file cache management endpoints.
 * @param analysis - Shared analysis state to reset on explicit clears only.
 */
export const registerCacheIpc = (analysis: AnalysisCache): void => {
  ipcMain.handle("cache:getStats", async (): Promise<CacheStat[]> => {
    const ids = Object.keys(categoryHandlers) as CacheCategory[];
    return Promise.all(
      ids.map(async (id) => ({
        id,
        kind: categoryHandlers[id].kind,
        path: categoryHandlers[id].path(),
        size: await categoryHandlers[id].size(),
        ...(id === "analysis" && { hasResults: analysis.hasResults() }),
      })),
    );
  });

  ipcMain.handle("cache:clear", async (_event, id: CacheCategory): Promise<void> => {
    const handler = categoryHandlers[id];
    if (!handler) return;
    try {
      if (id === "analysis") await analysis.clear();
      else await handler.clear();
      systemLog.info(`[cache] cleared ${id}`);
    } catch (err) {
      systemLog.error(`[cache] clear ${id} failed`, err);
      throw err;
    }
  });

  // Clear verdicts last so a file removal error leaves the renderer and database in sync.
  ipcMain.handle("cache:clearAllByKind", async (_event, kind: CacheKind): Promise<void> => {
    const ids = idsByKind(kind);
    await Promise.all(
      ids.filter((id) => id !== "analysis").map((id) => categoryHandlers[id].clear()),
    );
    if (ids.includes("analysis")) await analysis.clear();
    systemLog.info(`[cache] cleared all (${kind})`);
  });

  ipcMain.handle("cache:getDir", (): string => getAppCacheDir());

  /**
   * 切换缓存目录
   * - 用户必须选择空目录才允许切换
   * - 切换前清空旧目录下的文件类缓存
   */
  ipcMain.handle(
    "cache:pickDir",
    async (): Promise<{ ok: boolean; dir: string; reason?: "canceled" | "notEmpty" }> => {
      const current = getAppCacheDir();
      const result = await dialog.showOpenDialog({
        title: t("selectCacheFolder"),
        properties: ["openDirectory", "createDirectory"],
      });
      if (result.canceled || result.filePaths.length === 0) {
        return { ok: false, dir: current, reason: "canceled" };
      }
      const next = result.filePaths[0];
      if (!(await isDirEmpty(next))) {
        return { ok: false, dir: current, reason: "notEmpty" };
      }
      await Promise.all(idsByKind("file").map((id) => categoryHandlers[id].clear()));
      store.set("cache.dir", next);
      syncCoverCacheDir();
      systemLog.info(`[cache] dir switched to ${next}`);
      return { ok: true, dir: next };
    },
  );

  /** 还原默认缓存目录 */
  ipcMain.handle("cache:resetDir", async (): Promise<string> => {
    await Promise.all(idsByKind("file").map((id) => categoryHandlers[id].clear()));
    store.set("cache.dir", null);
    syncCoverCacheDir();
    return defaultCacheDir;
  });
};
