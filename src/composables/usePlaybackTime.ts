import { getCurrentTime, getDuration, getSeekEpoch, isPlaying } from "@/services/playback";

/**
 * Poll non-reactive playback time on animation frames without triggering Vue reactivity.
 * @param onTick - Frame callback receiving position (ms), duration (ms), play state, and jump flag.
 * @returns Controls to manually start and stop the RAF loop.
 */
export const usePlaybackTime = (
  onTick: (currentMs: number, durationMs: number, playing: boolean, jumped: boolean) => void,
): { start: () => void; stop: () => void } => {
  let rafId: number | null = null;
  let lastSeekEpoch = getSeekEpoch();

  const tick = (): void => {
    const seekEpoch = getSeekEpoch();
    const jumped = seekEpoch !== lastSeekEpoch;
    lastSeekEpoch = seekEpoch;
    onTick(Math.round(getCurrentTime()), Math.round(getDuration()), isPlaying(), jumped);
    rafId = requestAnimationFrame(tick);
  };

  const start = (): void => {
    if (rafId !== null) return;
    rafId = requestAnimationFrame(tick);
  };

  const stop = (): void => {
    if (rafId !== null) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  onUnmounted(stop);

  return { start, stop };
};
