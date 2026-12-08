import { useSettingsStore } from "@/stores/settings";
import { useThemeStore } from "@/stores/theme";
import { getByPath, setByPath } from "@shared/utils/path";
import { virtualBindings } from "./virtualBindings";
import type { SettingItem } from "@/types/settings-schema";

/**
 * Bind a settings control to its reactive store or IPC-backed configuration.
 * @param binding - Store and property path displayed by the control.
 * @returns Reactive value accessor and persistence-aware setter.
 */
export const useSettingModel = (binding: SettingItem["binding"]) => {
  if (!binding) {
    const model = ref<any>();
    return {
      model,
      setValue: (value: unknown) => {
        model.value = value;
        return true;
      },
    };
  }

  if (binding.store === "theme") {
    const store = useThemeStore();
    return {
      model: computed<any>(() => getByPath(store, binding.path)),
      setValue: (value: unknown) => {
        setByPath(store, binding.path, value);
        return true;
      },
    };
  }
  // 虚拟 binding
  const virtual = virtualBindings[binding.path];
  if (virtual) {
    return {
      model: computed<any>(virtual.get),
      setValue: (value: unknown) => {
        virtual.set(value);
        return true;
      },
    };
  }

  const store = useSettingsStore();

  // system.* 路径需要走 IPC 持久化
  if (binding.path.startsWith("system.")) {
    const ipcPath = binding.path.slice(7);
    return {
      model: computed<any>(() => getByPath(store.system, ipcPath)),
      setValue: (value: unknown) => store.setSystem(ipcPath, value),
    };
  }

  return {
    model: computed<any>(() => getByPath(store, binding.path)),
    setValue: (value: unknown) => {
      setByPath(store, binding.path, value);
      return true;
    },
  };
};
