import type { SystemConfig } from "@shared/types/settings";

export interface Migration {
  /** 版本号，递增整数 */
  version: number;
  /** 迁移函数，直接修改 data 对象 */
  migrate: (data: SystemConfig) => void;
}

interface LegacyLocalLyricConfig {
  repoDir?: string;
  repoDirs?: string[];
  enableLocalTTMLOverride?: boolean;
  enableLocalLyricOverride?: boolean;
}

/**
 * 迁移列表，按 version 递增排列
 * 新增字段已由 deepMerge 自动补全，此处仅用于字段重命名、数据转换等
 */
export const migrations: Migration[] = [
  {
    version: 1,
    migrate: (data) => {
      const legacy = data.localLyric as LegacyLocalLyricConfig | undefined;
      if (!legacy) return;
      if ("repoDir" in legacy) {
        if (
          typeof legacy.repoDir === "string" &&
          legacy.repoDir.trim() &&
          !legacy.repoDirs?.length
        ) {
          legacy.repoDirs = [legacy.repoDir];
        }
        delete legacy.repoDir;
      }
      if ("enableLocalTTMLOverride" in legacy) {
        if (typeof legacy.enableLocalTTMLOverride === "boolean") {
          legacy.enableLocalLyricOverride =
            legacy.enableLocalLyricOverride || legacy.enableLocalTTMLOverride;
        }
        delete legacy.enableLocalTTMLOverride;
      }
    },
  },
  {
    version: 2,
    migrate: (data) => {
      if ("registerOrpheusProtocol" in data.system) delete data.system.registerOrpheusProtocol;
    },
  },
];
