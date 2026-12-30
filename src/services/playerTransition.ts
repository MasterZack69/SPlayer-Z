import { useSettingsStore } from "@/stores/settings";
import { useStatusStore } from "@/stores/status";
import { coverTransitionActive } from "@/services/coverTransition";

export const fullPlayerReady = shallowRef(false);
export const playerTransition = shallowRef<ViewTransition | null>(null);
export const playerTransitionActive = computed(() => playerTransition.value !== null);
let covers: HTMLElement[] = [];
let layoutTransition: ViewTransition | null = null;
let pendingLayoutUpdate: (() => void) | null = null;

/** Cancel an in-flight layout snapshot before another transition. */
const cancelLayoutTransition = (): void => {
  const active = layoutTransition;
  layoutTransition = null;
  pendingLayoutUpdate?.();
  pendingLayoutUpdate = null;
  active?.skipTransition();
};

/**
 * Switch a player layout with an optional reduced-motion-aware snapshot.
 * @param update - Apply the selected layout.
 */
export const switchPlayerLayout = (update: () => void): void => {
  cancelLayoutTransition();
  const settings = useSettingsStore();
  if (
    !useStatusStore().isPlayerExpanded ||
    playerTransitionActive.value ||
    !settings.appearance.seamlessTransition ||
    settings.reducedMotion ||
    !document.startViewTransition ||
    document.hidden ||
    coverTransitionActive.value
  ) {
    update();
    return;
  }
  let applied = false;
  /** Apply the requested layout once, including when the snapshot is cancelled. */
  const apply = (): void => {
    if (applied) return;
    applied = true;
    update();
  };
  pendingLayoutUpdate = apply;
  const active = document.startViewTransition(async () => {
    apply();
    if (pendingLayoutUpdate === apply) pendingLayoutUpdate = null;
    await nextTick();
  });
  layoutTransition = active;
  void active.ready.catch(() => {});
  void active.finished
    .finally(() => {
      if (layoutTransition === active) {
        layoutTransition = null;
        pendingLayoutUpdate = null;
      }
    })
    .catch(() => {});
};

/** Release the player snapshot and remove transient cover markers. */
export const cancelPlayerTransition = (): void => {
  const active = playerTransition.value;
  if (!active) return;
  playerTransition.value = null;
  active.skipTransition();
  for (const cover of covers) cover.removeAttribute("data-player-shared");
  covers = [];
  const root = document.documentElement;
  root.removeAttribute("data-player-transition");
  root.removeAttribute("data-player-cover-from-radius");
  root.removeAttribute("data-player-cover-to-radius");
};

/**
 * Find a loaded image element inside a bar or full-player cover container.
 * Checking all images handles stacked crossfade layers in `CrossfadeCover`.
 * @param cover - Source cover container element.
 * @param expanded - True when expanding from the bar cover.
 * @returns First decoded image inside the container, if ready.
 */
const findReadyCoverImage = (
  cover: HTMLElement,
  expanded: boolean,
): HTMLImageElement | undefined => {
  if (expanded) {
    const image = cover.querySelector<HTMLImageElement>("img[data-cover-image]");
    return image?.complete && image.naturalWidth > 0 ? image : undefined;
  }
  return Array.from(cover.querySelectorAll<HTMLImageElement>("img")).find(
    (image) => image.complete && image.naturalWidth > 0,
  );
};

/**
 * Open Now Playing for the current queue entry or close it, optionally animating the cover.
 * @param expanded - Whether to expand Now Playing.
 * @returns Whether the requested change was accepted.
 */
export const setPlayerExpanded = (expanded: boolean): boolean => {
  const status = useStatusStore();
  if (expanded && !status.currentTrack) return false;
  cancelLayoutTransition();
  cancelPlayerTransition();
  if (status.isPlayerExpanded === expanded) return false;
  const settings = useSettingsStore();
  if (
    !status.currentTrack ||
    !settings.appearance.seamlessTransition ||
    settings.reducedMotion ||
    !document.startViewTransition ||
    document.hidden ||
    coverTransitionActive.value ||
    (expanded && settings.player.coverLayout === "lyrics")
  ) {
    status.isPlayerExpanded = expanded;
    return true;
  }

  const source = document.querySelector<HTMLElement>(
    `[data-player-cover="${expanded ? "bar" : "full"}"]`,
  );
  const image = source ? findReadyCoverImage(source, expanded) : undefined;
  if (!source || !image || !source.checkVisibility()) {
    status.isPlayerExpanded = expanded;
    return true;
  }

  const root = document.documentElement;
  const fromRadius = getComputedStyle(source).borderRadius;
  source.setAttribute("data-player-shared", "");
  covers.push(source);
  root.setAttribute("data-player-transition", expanded ? "expand" : "collapse");
  root.setAttribute("data-player-cover-from-radius", fromRadius);
  const active = document.startViewTransition(async () => {
    if (playerTransition.value !== active) return;
    source.removeAttribute("data-player-shared");
    status.isPlayerExpanded = expanded;
    // Wait for the lazy player mount, or stop waiting when cancelled.
    if (expanded) {
      await until(() => fullPlayerReady.value || playerTransition.value !== active).toBe(true);
    }
    await nextTick();
    if (playerTransition.value !== active) return;
    const target = document.querySelector<HTMLElement>(
      `[data-player-cover="${expanded ? "full" : "bar"}"]`,
    );
    const targetImage = target?.querySelector<HTMLImageElement>("img");
    // Decode loaded thumbnails without waiting for full-resolution network artwork.
    if (targetImage && (targetImage.complete || targetImage.src === image.src)) {
      await targetImage.decode().catch(() => {});
    }
    if (playerTransition.value !== active || !target) return;
    const toRadius = getComputedStyle(target).borderRadius;
    covers.push(target);
    target.setAttribute("data-player-shared", "");
    root.setAttribute("data-player-cover-to-radius", toRadius);
  });
  playerTransition.value = active;
  void active.ready.catch(() => {});
  void active.finished
    .finally(() => {
      if (playerTransition.value === active) cancelPlayerTransition();
    })
    .catch(() => {});
  return true;
};
