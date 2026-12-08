import fs from "node:fs";
import path from "node:path";
import { app } from "electron";
import { writeFileSync as atomicWriteSync } from "atomically";
import { defaultSystemConfig } from "@shared/defaults/settings";
import type { SystemConfig } from "@shared/types/settings";
import type { ConfigPath, PathValue } from "./types";
import { deepMerge, getByPath, setByPath } from "./utils";
import { migrations } from "./migrations";
import { configDir } from "@main/utils/paths";

/** 配置文件路径 */
const configPath = path.join(configDir, "settings.json");
/** 配置版本键名 */
const META_KEY = "__configVersion";

/** 读取配置文件 */
const readFile = (): Record<string, unknown> => {
  try {
    const raw = JSON.parse(fs.readFileSync(configPath, "utf-8"));
    return raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
  } catch {
    return {};
  }
};

/** 防抖窗口 */
const FLUSH_DEBOUNCE_MS = 200;
let flushTimer: NodeJS.Timeout | null = null;

/**
 * Synchronously persist configuration atomically to disk.
 * @param config - Configuration snapshot to write.
 */
const writeNow = (config: SystemConfig): void => {
  const dir = path.dirname(configPath);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  atomicWriteSync(configPath, JSON.stringify(config, null, 2));
};

/** Cancel any queued debounced disk write. */
const cancelFlush = (): void => {
  if (flushTimer !== null) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
};

/**
 * Write configuration to disk immediately and clear any superseded pending write.
 * @param config - Configuration snapshot to persist.
 */
const flushImmediate = (config: SystemConfig): void => {
  writeNow(config);
  cancelFlush();
};

/**
 * Schedule a debounced disk write for background updates.
 * @param config - Configuration snapshot awaiting persistence.
 */
const flush = (config: SystemConfig): void => {
  cancelFlush();
  flushTimer = setTimeout(() => {
    flushTimer = null;
    try {
      writeNow(config);
    } catch {}
  }, FLUSH_DEBOUNCE_MS);
};

/**
 * Merge defaults and apply pending migrations for startup and backup restore.
 * @param raw - Unnormalized configuration object.
 * @returns Normalized and migrated configuration.
 */
const loadConfig = (raw: Record<string, unknown>): SystemConfig => {
  const data = deepMerge(structuredClone(defaultSystemConfig), raw);

  let currentVersion: number = (raw[META_KEY] as number) ?? 0;
  const pending = migrations
    .filter((m) => m.version > currentVersion)
    .sort((a, b) => a.version - b.version);
  for (const m of pending) {
    m.migrate(data);
    currentVersion = m.version;
  }
  if (pending.length > 0) {
    (data as unknown as Record<string, unknown>)[META_KEY] = currentVersion;
  }

  return data;
};

/** 配置存储 */
let data: SystemConfig = loadConfig(readFile());
try {
  flushImmediate(data);
} catch {}

app.on("before-quit", () => {
  try {
    flushImmediate(data);
  } catch {}
});

/**
 * Atomically persist the candidate configuration before updating in-memory state.
 * @param next - Normalized configuration snapshot to commit.
 */
const commit = (next: SystemConfig): void => {
  flushImmediate(next);
  data = next;
};

/** 配置存储 */
export const store = {
  /**
   * 获取配置存储
   * @returns 配置存储
   */
  get store(): SystemConfig {
    return data;
  },

  /**
   * 获取配置值
   * @param keyPath 配置键路径
   * @returns 配置值
   */
  get<P extends ConfigPath>(keyPath: P): PathValue<SystemConfig, P> {
    return getByPath(data, keyPath) as PathValue<SystemConfig, P>;
  },

  /**
   * 设置配置值
   * @param keyPath 配置键路径
   * @param value 配置值
   * @returns 配置对象
   */
  set(keyPath: ConfigPath | (string & {}), value: unknown): void {
    setByPath(data, keyPath, value);
    flush(data);
  },

  /**
   * Validate and atomically persist a single UI-submitted configuration value.
   * @param keyPath - Dot-delimited configuration path.
   * @param value - Value to validate and save.
   */
  setAndFlush(keyPath: ConfigPath | (string & {}), value: unknown): void {
    const defaultValue = getByPath(defaultSystemConfig, keyPath);
    if (
      typeof defaultValue === "number" &&
      (typeof value !== "number" || !Number.isFinite(value))
    ) {
      throw new Error(`Invalid numeric setting: ${keyPath}`);
    }
    const next = structuredClone(data);
    setByPath(next, keyPath, value);
    commit(next);
  },

  /** Reset configuration to defaults while preserving onboarding and agreement records. */
  clear(): void {
    const next = loadConfig({});
    next.system.onboardingCompleted = data.system.onboardingCompleted;
    next.system.agreedAgreementVersion = data.system.agreedAgreementVersion;
    commit(next);
  },

  /**
   * Validate, migrate, and persist an imported configuration backup.
   * @param input - Main-process configuration object from a backup.
   */
  replaceAll(input: unknown): void {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new Error("Invalid configuration backup");
    }
    commit(loadConfig(input as Record<string, unknown>));
  },

  /** 立即将设置写入磁盘 */
  flushImmediate: () => flushImmediate(data),
};
