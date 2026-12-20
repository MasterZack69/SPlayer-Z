<script setup lang="ts">
const props = withDefaults(
  defineProps<{
    /** Split pane orientation. */
    direction?: "horizontal" | "vertical";
    /** Default start pane size (px) when unbound or reset via double-click. */
    defaultSize?: number;
    /** Minimum start pane size (px). */
    minSize?: number;
    /** Maximum start pane size (px). */
    maxSize?: number;
    /** Minimum percentage reserved for the end pane (0-100). */
    endMinPercent?: number;
    /** Keyboard arrow adjustment step (px). */
    step?: number;
    /** Accessible label for the splitter handle. */
    handleLabel?: string;
    /** Disable pointer and keyboard resizing. */
    disabled?: boolean;
  }>(),
  {
    direction: "horizontal",
    defaultSize: 256,
    minSize: 0,
    maxSize: Number.POSITIVE_INFINITY,
    endMinPercent: 0,
    step: 16,
    handleLabel: "",
    disabled: false,
  },
);

defineSlots<{
  /** Start pane (left or top). */
  start(): unknown;
  /** End pane (right or bottom). */
  end(): unknown;
}>();

/** Start pane size (px), committed after drag/keyboard interaction ends. */
const size = defineModel<number | null>({ default: null });

const rootRef = useTemplateRef<HTMLElement>("rootRef");
const startPaneRef = useTemplateRef<HTMLElement>("startPaneRef");

const isHorizontal = computed(() => props.direction === "horizontal");
const safeMinSize = computed(() => Math.max(0, props.minSize));
const safeEndMin = computed(() => Math.min(100, Math.max(0, props.endMinPercent)));

/** Normalized start pane size. */
const resolvedSize = computed(() =>
  typeof size.value === "number" && Number.isFinite(size.value) ? size.value : props.defaultSize,
);

/** Expose size and container constraints via CSS custom properties. */
const containerStyle = computed(() => ({
  "--s-splitter-size": `${resolvedSize.value}px`,
  "--s-splitter-min": `${safeMinSize.value}px`,
  "--s-splitter-max": Number.isFinite(props.maxSize) ? `${props.maxSize}px` : "100%",
  "--s-splitter-end-min": `${safeEndMin.value}%`,
}));

interface DragState {
  pointerId: number;
  handle: HTMLElement;
  startPos: number;
  initialSize: number;
  min: number;
  max: number;
  sign: number;
  pendingSize: number;
  appliedSize: number;
}

let drag: DragState | null = null;
let rafId = 0;

/**
 * Clamp a numeric value to the inclusive `[min, max]` range.
 * @param value - Input value.
 * @param min - Lower bound.
 * @param max - Upper bound.
 * @returns Clamped value.
 */
const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

/**
 * Compute valid start pane bounds for the current container dimensions.
 * @returns Allowed minimum and maximum start pane sizes in pixels.
 */
const getBounds = (): { min: number; max: number } => {
  const rect = rootRef.value?.getBoundingClientRect();
  const total = rect ? (isHorizontal.value ? rect.width : rect.height) : 0;
  const maxByEnd = total > 0 ? total * (1 - safeEndMin.value / 100) : props.maxSize;
  const max = Math.min(props.maxSize, maxByEnd);
  return { min: Math.min(safeMinSize.value, max), max };
};

/**
 * Resolve axis polarity so RTL horizontal layouts expand in the visual start direction.
 * @param el - Splitter container element.
 * @returns `1` or `-1`.
 */
const getDeltaSign = (el: HTMLElement): number =>
  isHorizontal.value && getComputedStyle(el).direction === "rtl" ? -1 : 1;

/**
 * Read the actual rendered size of the start pane before starting an adjustment.
 * @returns Rendered size in pixels, falling back to `resolvedSize`.
 */
const getRenderedSize = (): number => {
  const rect = startPaneRef.value?.getBoundingClientRect();
  const measured = rect ? (isHorizontal.value ? rect.width : rect.height) : 0;
  return measured > 0 ? measured : resolvedSize.value;
};

/** Apply the pending size CSS variable at frame rate without triggering Vue reactivity. */
const flushDragSize = (): void => {
  rafId = 0;
  if (!drag || !rootRef.value) return;
  const next = Math.round(drag.pendingSize);
  if (next === drag.appliedSize) return;
  drag.appliedSize = next;
  rootRef.value.style.setProperty("--s-splitter-size", `${next}px`);
};

/**
 * Start pointer dragging and capture the active pointer on the handle.
 * @param event - Primary pointerdown event on the handle.
 */
const onPointerDown = (event: PointerEvent): void => {
  if (props.disabled || !event.isPrimary || event.button !== 0 || drag || !rootRef.value) return;
  const handle = event.currentTarget as HTMLElement;
  handle.setPointerCapture(event.pointerId);
  event.preventDefault();

  const initialSize = getRenderedSize();
  const { min, max } = getBounds();
  drag = {
    pointerId: event.pointerId,
    handle,
    startPos: isHorizontal.value ? event.clientX : event.clientY,
    initialSize,
    min,
    max,
    sign: getDeltaSign(rootRef.value),
    pendingSize: initialSize,
    appliedSize: Math.round(initialSize),
  };
  rootRef.value.dataset.dragging = "";
};

/**
 * Batch pointer movement updates into the next animation frame.
 * @param event - Pointer move event on the captured handle.
 */
const onPointerMove = (event: PointerEvent): void => {
  if (!drag || event.pointerId !== drag.pointerId) return;
  if ((event.buttons & 1) === 0) {
    finishDrag(event);
    return;
  }

  const pos = isHorizontal.value ? event.clientX : event.clientY;
  drag.pendingSize = clamp(
    drag.initialSize + (pos - drag.startPos) * drag.sign,
    drag.min,
    drag.max,
  );
  if (!rafId) rafId = requestAnimationFrame(flushDragSize);
};

/**
 * Finish an active drag session and persist the final rounded width.
 * @param event - Optional pointer event ending the drag.
 */
const finishDrag = (event?: PointerEvent): void => {
  if (!drag || (event && event.pointerId !== drag.pointerId)) return;
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = 0;
  }

  const { handle, pointerId, initialSize, pendingSize } = drag;
  drag = null;
  if (handle.hasPointerCapture(pointerId)) handle.releasePointerCapture(pointerId);
  if (rootRef.value) delete rootRef.value.dataset.dragging;

  const finalSize = Math.round(pendingSize);
  const changed = finalSize !== Math.round(initialSize);
  rootRef.value?.style.setProperty(
    "--s-splitter-size",
    `${changed ? finalSize : resolvedSize.value}px`,
  );
  if (changed) size.value = finalSize;
};

/**
 * Resize the start pane with keyboard arrow keys, Home, or End.
 * @param event - Keyboard event on the separator handle.
 */
const onKeyDown = (event: KeyboardEvent): void => {
  if (event.defaultPrevented || props.disabled || !rootRef.value) return;
  const increaseKey = isHorizontal.value ? "ArrowRight" : "ArrowDown";
  const decreaseKey = isHorizontal.value ? "ArrowLeft" : "ArrowUp";
  const { min, max } = getBounds();

  let target: number;
  if (event.key === "Home") target = min;
  else if (event.key === "End") target = max;
  else if (event.key === increaseKey || event.key === decreaseKey) {
    const delta =
      (event.key === increaseKey ? props.step : -props.step) * getDeltaSign(rootRef.value);
    target = clamp(getRenderedSize() + delta, min, max);
  } else return;

  event.preventDefault();
  const next = Math.round(target);
  if (next !== resolvedSize.value) size.value = next;
};

/** Reset the start pane size to its clamped default on double-click. */
const onDoubleClick = (): void => {
  if (props.disabled) return;
  const { min, max } = getBounds();
  size.value = Math.round(clamp(props.defaultSize, min, max));
};

useEventListener("blur", () => finishDrag());
onDeactivated(() => finishDrag());
onBeforeUnmount(() => finishDrag());
</script>

<template>
  <div
    ref="rootRef"
    class="s-splitter flex size-full overflow-hidden"
    :class="isHorizontal ? 'flex-row' : 'flex-col'"
    :data-orientation="direction"
    :style="containerStyle"
  >
    <div ref="startPaneRef" class="s-splitter-pane s-splitter-start flex-none overflow-hidden">
      <slot name="start" />
    </div>
    <div
      role="separator"
      class="s-splitter-handle relative z-1 flex-none flex items-center justify-center outline-none touch-none select-none"
      :tabindex="disabled ? -1 : 0"
      :aria-orientation="isHorizontal ? 'vertical' : 'horizontal'"
      :aria-label="handleLabel || undefined"
      :aria-disabled="disabled || undefined"
      :aria-valuemin="minSize"
      :aria-valuemax="Number.isFinite(maxSize) ? maxSize : undefined"
      :aria-valuenow="resolvedSize"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="finishDrag"
      @pointercancel="finishDrag"
      @lostpointercapture="finishDrag"
      @keydown="onKeyDown"
      @dblclick="onDoubleClick"
    />
    <div class="s-splitter-pane flex-1 min-w-0 min-h-0 overflow-hidden">
      <slot name="end" />
    </div>
  </div>
</template>

<style scoped>
.s-splitter-start {
  --s-splitter-bound: min(var(--s-splitter-max), calc(100% - var(--s-splitter-end-min)));
  --s-splitter-clamped: clamp(
    min(var(--s-splitter-min), var(--s-splitter-bound)),
    var(--s-splitter-size),
    var(--s-splitter-bound)
  );
}

.s-splitter-handle {
  &::after {
    content: "";
    border-radius: 9999px;
    background-color: rgb(var(--s-primary) / 0);
    transition: background-color 150ms ease;
  }

  &:not([aria-disabled="true"]):hover::after {
    background-color: rgb(var(--s-primary) / 0.4);
  }

  &:focus-visible::after {
    background-color: rgb(var(--s-primary));
  }

  &[aria-disabled="true"] {
    pointer-events: none;
  }
}

.s-splitter[data-orientation="horizontal"] {
  > .s-splitter-start {
    width: var(--s-splitter-clamped);
  }

  /* Overlay the handle hit target onto the end pane edge without consuming extra layout width. */
  > .s-splitter-handle {
    width: 12px;
    margin-inline-end: -12px;
    cursor: col-resize;

    &::after {
      width: 3px;
      height: 32px;
    }
  }
}

.s-splitter[data-orientation="vertical"] {
  > .s-splitter-start {
    height: var(--s-splitter-clamped);
  }

  > .s-splitter-handle {
    height: 12px;
    margin-block-end: -12px;
    cursor: row-resize;

    &::after {
      width: 32px;
      height: 3px;
    }
  }
}

.s-splitter[data-dragging] {
  user-select: none;
  cursor: col-resize;

  &[data-orientation="vertical"] {
    cursor: row-resize;
  }

  > .s-splitter-pane {
    pointer-events: none;
  }

  > .s-splitter-handle::after {
    background-color: rgb(var(--s-primary));
  }
}
</style>
