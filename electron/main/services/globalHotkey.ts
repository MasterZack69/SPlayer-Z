/**
 * 全局快捷键服务
 *
 * 职责：
 * - 启动时读 settings.json 的 hotkeys 字段，注册 globalShortcut
 * - 设置变更时 unregisterAll 后整体重注册
 * - globalEnabled = false 时不注册任何全局键
 * - 注册失败/系统占用记入 conflicts 表，broadcast 给渲染端
 * - 触发时不直接执行业务，broadcast `hotkey:trigger` 让渲染端 dispatch
 */

import { app, globalShortcut } from "electron";
import { store } from "@main/store";
import { broadcast } from "@main/utils/broadcast";
import { coreLog } from "@main/utils/logger";
import type {
  HotkeyActionId,
  HotkeyBinding,
  HotkeyBindingsMap,
  HotkeyConfig,
  HotkeyConflict,
  HotkeyProbeResult,
} from "@shared/types/hotkey";
import { defaultHotkeyConfig, HOTKEY_ACTIONS } from "@shared/defaults/hotkeys";
import { isSupportedAccelerator, normalizeAccelerator } from "@shared/utils/accelerator";

let conflicts: HotkeyConflict[] = [];
/** Release registered shortcuts while recording so the renderer receives the keys */
let suspended = false;
let exclusivePlayback = false;

/**
 * Read the complete shortcut configuration, filling missing fields from defaults
 * while preserving explicit `null` unbindings.
 * @returns Normalized hotkey configuration.
 */
const readConfig = (): HotkeyConfig => {
  const stored = store.get("hotkeys");
  const storedBindings = stored?.bindings ?? {};
  const bindings = {} as HotkeyBindingsMap;
  for (const { id, defaultBinding, allowGlobal } of HOTKEY_ACTIONS) {
    const entry = storedBindings[id];
    bindings[id] = {
      inApp: entry?.inApp === undefined ? defaultBinding.inApp : entry.inApp,
      global: !allowGlobal
        ? null
        : entry?.global === undefined
          ? defaultBinding.global
          : entry.global,
    };
  }
  return {
    globalEnabled: stored?.globalEnabled ?? defaultHotkeyConfig.globalEnabled,
    bindings,
  };
};

/**
 * Persist shortcut configuration atomically and re-register global shortcuts.
 * @param next - Complete hotkey configuration to persist.
 * @returns Normalized configuration read back from the store.
 */
const writeConfig = (next: HotkeyConfig): HotkeyConfig => {
  store.setAndFlush("hotkeys", next);
  applyAll();
  return readConfig();
};

/** 卸载所有 globalShortcut + 清空冲突 */
const unregisterAll = (): void => {
  globalShortcut.unregisterAll();
  conflicts = [];
};

/**
 * 注册全部 global accelerators
 * 同 accelerator 重复 / OS 占用 / 解析异常 都计入 conflicts
 * globalEnabled = false 时只 unregisterAll 不注册新的
 */
const applyAll = (): void => {
  if (suspended) return;
  unregisterAll();
  const config = readConfig();
  if (exclusivePlayback) {
    for (const [key, id] of [
      ["VolumeUp", "player.volumeUp"],
      ["VolumeDown", "player.volumeDown"],
    ] as const) {
      try {
        if (globalShortcut.register(key, () => broadcast("hotkey:trigger", id))) continue;
      } catch (error) {
        coreLog.warn("Exclusive volume key unavailable", key, error);
      }
      conflicts.push({ id, scope: "global", reason: "os-occupied" });
    }
  }
  if (!config.globalEnabled) {
    broadcast("hotkey:conflicts", conflicts);
    return;
  }
  const seenAccel = new Map<string, HotkeyActionId>();
  const ids = Object.keys(config.bindings) as HotkeyActionId[];

  for (const id of ids) {
    const accel = config.bindings[id]?.global;
    if (!accel) continue;

    const norm = normalizeAccelerator(accel);
    if (!norm || !isSupportedAccelerator(norm)) {
      conflicts.push({ id, scope: "global", reason: "invalid" });
      continue;
    }

    const occupier = seenAccel.get(norm);
    if (occupier) {
      conflicts.push({
        id,
        scope: "global",
        reason: "duplicate",
        conflictWith: occupier,
      });
      continue;
    }

    try {
      const ok = globalShortcut.register(norm, () => {
        broadcast("hotkey:trigger", id);
      });
      if (ok) {
        seenAccel.set(norm, id);
      } else {
        conflicts.push({ id, scope: "global", reason: "os-occupied" });
      }
    } catch (err) {
      coreLog.warn(`[hotkey] register ${norm} failed`, err);
      conflicts.push({ id, scope: "global", reason: "invalid" });
    }
  }

  broadcast("hotkey:conflicts", conflicts);
};

/** Claim desktop volume keys for the lifetime of active exclusive playback.
 * @param active - Whether the hardware output is currently playing.
 */
export function setExclusivePlaybackKeys(active: boolean): void {
  if (active === exclusivePlayback) return;
  exclusivePlayback = active;
  applyAll();
}

/** 启动初始化 */
export const initGlobalHotkey = (): void => {
  applyAll();
  // 退出前自动清理
  app.on("will-quit", cleanupGlobalHotkey);
};

/** 退出清理 */
export const cleanupGlobalHotkey = (): void => {
  exclusivePlayback = false;
  suspended = false;
  unregisterAll();
};

/** 当前冲突列表 */
export const getConflicts = (): HotkeyConflict[] => [...conflicts];

/** 取完整配置（IPC getAll） */
export const getHotkeyConfig = (): HotkeyConfig => readConfig();

/** 写入某动作的绑定 */
export const setBinding = (id: HotkeyActionId, binding: HotkeyBinding): HotkeyConfig => {
  const meta = HOTKEY_ACTIONS.find((m) => m.id === id);
  if (!meta) {
    coreLog.warn(`[hotkey] setBinding: unknown action id ${id}, ignored`);
    return readConfig();
  }
  const config = readConfig();
  const norm = (s: string | null): string | null => (s ? normalizeAccelerator(s) || null : null);
  // 不允许全局的动作强制清空 global 字段，防止 IPC 越权
  const global = meta.allowGlobal ? norm(binding.global) : null;
  config.bindings[id] = { inApp: norm(binding.inApp), global };
  return writeConfig(config);
};

/** 重置：传 id 重置单项；不传重置全部（含 globalEnabled） */
export const resetBindings = (id?: HotkeyActionId): HotkeyConfig => {
  if (id) {
    const config = readConfig();
    config.bindings[id] = { ...defaultHotkeyConfig.bindings[id] };
    return writeConfig(config);
  }
  return writeConfig({
    globalEnabled: defaultHotkeyConfig.globalEnabled,
    bindings: { ...defaultHotkeyConfig.bindings },
  });
};

/** 切换全局总开关 */
export const setGlobalEnabled = (enabled: boolean): HotkeyConfig => {
  const config = readConfig();
  config.globalEnabled = enabled;
  return writeConfig(config);
};

/**
 * 探测某 accelerator 是否能在系统层注册成功
 * 用于录入新 global 时给 UI 实时反馈
 * @param accelerator - Accelerator to probe
 * @returns ok if available; invalid if unsupported; occupied if another application owns it
 */
export const probeAccelerator = (accelerator: string): HotkeyProbeResult => {
  const norm = normalizeAccelerator(accelerator);
  if (!norm || !isSupportedAccelerator(norm)) return "invalid";
  const wasRegistered = globalShortcut.isRegistered(norm);
  if (wasRegistered) {
    globalShortcut.unregister(norm);
  }
  let result: HotkeyProbeResult = "invalid";
  try {
    if (globalShortcut.register(norm, () => {})) {
      globalShortcut.unregister(norm);
      result = "ok";
    } else {
      result = "occupied";
    }
  } catch {
    result = "invalid";
  }
  if (wasRegistered) {
    applyAll();
  }
  return result;
};

/**
 * Suspend or resume global shortcuts during recording
 * Release system registrations so existing bindings can also be recorded
 * @param recording - Whether a binding is being recorded
 */
export const setRecording = (recording: boolean): void => {
  if (recording === suspended) return;
  suspended = recording;
  if (suspended) {
    globalShortcut.unregisterAll();
    return;
  }
  applyAll();
};
