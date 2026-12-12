const collectionScrollTops = new Map<string, number>();

/**
 * Store per-route scroll positions up to the most recent 10 entries.
 * @param scope - Layout uses an instance-local map; collection shares entries across remounts.
 * @returns Scroll getter and setter helpers keyed by route.
 */
export const useRouteScrollMemory = (scope: "layout" | "collection") => {
  const scrollTops = scope === "collection" ? collectionScrollTops : new Map<string, number>();

  /**
   * Read the previously saved scroll offset for a route key.
   * @param key - Route key.
   * @returns Saved scroll offset in pixels, or 0 when absent.
   */
  const getSavedScrollTop = (key: string): number => scrollTops.get(key) ?? 0;

  /**
   * Save up to the 10 most recent non-zero scroll positions.
   * @param key - Route key.
   * @param top - Vertical scroll offset in pixels.
   */
  const saveScrollTop = (key: string, top: number): void => {
    scrollTops.delete(key);
    if (top <= 0) return;
    scrollTops.set(key, top);
    if (scrollTops.size > 10) {
      scrollTops.delete(scrollTops.keys().next().value!);
    }
  };

  return { getSavedScrollTop, saveScrollTop };
};
