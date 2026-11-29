<script setup lang="ts">
import {
  type BaseRenderer,
  type TitaniumRendererOptions,
  BackgroundRender as CoreBackgroundRender,
  MeshGradientRenderer,
  IsolationRenderer,
  TitaniumRenderer,
} from "@applemusic-like-lyrics/core";
import type { PlayerBgRenderer } from "@/types/settings";

const RENDERER_MAP: Record<PlayerBgRenderer, new (canvas: HTMLCanvasElement) => BaseRenderer> = {
  mesh: MeshGradientRenderer,
  isolation: IsolationRenderer,
  titanium: TitaniumRenderer,
};

export interface BackgroundRenderProps {
  /** 专辑封面资源 URL */
  album?: string;
  /** 是否处于播放状态，默认为 true */
  playing?: boolean;
  /** 动画流动速度，默认为 2 */
  flowSpeed?: number;
  /** 是否有歌词，默认为 true */
  hasLyric?: boolean;
  /** 帧率，默认为 30 */
  fps?: number;
  /** 渲染缩放比例，默认为 0.5 */
  renderScale?: number;
  /** 渲染引擎标识，默认为 'mesh' */
  renderEngine?: PlayerBgRenderer;
  /** 自定义渲染器类（若指定则优先于 renderEngine） */
  renderer?: new (...args: ConstructorParameters<typeof BaseRenderer>) => BaseRenderer;
  /** Titanium renderer options, only applied when the titanium engine is active */
  titaniumOptions?: Partial<TitaniumRendererOptions>;
}

const props = withDefaults(defineProps<BackgroundRenderProps>(), {
  playing: true,
  flowSpeed: 2,
  hasLyric: true,
  fps: 30,
  renderScale: 0.5,
  renderEngine: "mesh",
});

const emit = defineEmits<{ ready: [] }>();

const wrapperRef = ref<HTMLDivElement | null>(null);
const visibility = useDocumentVisibility();

// 外部渲染器实例引用
const bgRenderRef = shallowRef<CoreBackgroundRender<BaseRenderer>>();

/** Synchronize Titanium-only options to the underlying renderer. */
const applyRendererOptions = () => {
  const inner = bgRenderRef.value?.getRenderer();
  if (inner instanceof TitaniumRenderer && props.titaniumOptions) {
    inner.setOptions(props.titaniumOptions);
  }
};

let albumRequest = 0;
let readyFrame = 0;

/** Cancel a pending first-frame notification when the cover or renderer changes. */
const cancelAlbumReady = (): void => {
  albumRequest++;
  cancelAnimationFrame(readyFrame);
  readyFrame = 0;
};

/**
 * Load the current cover and notify readiness only after its first painted frame.
 * @param album - Cover thumbnail URL for the active track.
 */
const loadAlbum = async (album: string): Promise<void> => {
  cancelAlbumReady();
  const renderer = bgRenderRef.value;
  if (!renderer) return;
  const request = albumRequest;
  try {
    await renderer.setAlbum(album, false);
    if (request !== albumRequest || bgRenderRef.value !== renderer) return;
    syncRendererMotion();
    readyFrame = requestAnimationFrame(() => {
      readyFrame = requestAnimationFrame(() => {
        readyFrame = 0;
        if (request === albumRequest && bgRenderRef.value === renderer) emit("ready");
      });
    });
  } catch (error) {
    if (request === albumRequest && bgRenderRef.value === renderer)
      console.warn("[background] Failed to load cover", error);
  }
};

/** Apply the current settings and cover to the underlying renderer. */
const updateRendererState = () => {
  const renderer = bgRenderRef.value;
  if (!renderer) return;

  if (props.album) void loadAlbum(props.album);
  renderer.setFPS(props.fps);
  renderer.setRenderScale(props.renderScale);
  renderer.setHasLyric(props.hasLyric);
  applyRendererOptions();
  syncRendererMotion();
};

/** Synchronize fluid rendering with playback and window visibility. */
const syncRendererMotion = () => {
  const renderer = bgRenderRef.value;
  if (!renderer) return;

  if (visibility.value !== "visible") {
    renderer.pause();
    return;
  }
  if (props.playing) {
    renderer.setStaticMode(false);
    renderer.setFlowSpeed(props.flowSpeed);
    renderer.resume();
  } else {
    renderer.setFlowSpeed(0);
    renderer.resume();
  }
};

const getRendererClass = () => {
  if (props.renderer) return props.renderer;
  return RENDERER_MAP[props.renderEngine ?? "mesh"] ?? MeshGradientRenderer;
};

/** Mount the fluid renderer with a fixed, non-beat-driven intensity. */
const initRenderer = () => {
  if (!wrapperRef.value) return;

  const RendererClass = getRendererClass();
  bgRenderRef.value = CoreBackgroundRender.new(RendererClass);

  const el = bgRenderRef.value.getElement();
  el.style.width = "100%";
  el.style.height = "100%";
  el.style.display = "block";
  wrapperRef.value.appendChild(el);

  updateRendererState();
  bgRenderRef.value?.setLowFreqVolume(1.0);
};

/** Dispose the renderer and cancel pending readiness frames. */
const destroyRenderer = () => {
  cancelAlbumReady();

  const renderer = bgRenderRef.value;
  if (renderer) {
    renderer.pause();
    const el = renderer.getElement();
    el?.remove();
    renderer.dispose();
    bgRenderRef.value = undefined;
  }
};

onMounted(() => {
  initRenderer();
});

onBeforeUnmount(() => {
  destroyRenderer();
});

// 监听渲染器引擎切换，平滑重建实例
watch(
  () => [props.renderEngine, props.renderer],
  () => {
    destroyRenderer();
    initRenderer();
  },
);

// 属性变化监听
watch(
  () => props.album,
  (val) => {
    if (val && bgRenderRef.value) {
      void loadAlbum(val);
    }
  },
);

watch([() => props.playing, visibility], syncRendererMotion);

watch(
  () => props.fps,
  (val) => {
    bgRenderRef.value?.setFPS(val);
  },
);

watch(
  () => props.flowSpeed,
  (val) => {
    if (props.playing) bgRenderRef.value?.setFlowSpeed(val);
  },
);

watch(
  () => props.renderScale,
  (val) => {
    bgRenderRef.value?.setRenderScale(val);
  },
);

watch(
  () => props.hasLyric,
  (val) => {
    bgRenderRef.value?.setHasLyric(val);
  },
);

watch(
  () => props.titaniumOptions,
  () => applyRendererOptions(),
);

defineExpose({
  bgRender: bgRenderRef,
  wrapperEl: wrapperRef,
});
</script>

<template>
  <div ref="wrapperRef" class="background-render-wrapper" aria-hidden="true" />
</template>

<style scoped>
.background-render-wrapper {
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  overflow: hidden;
  z-index: 0;
  pointer-events: none;
}
</style>
