import { describe, expect, it } from "vitest";
import { useRouteScrollMemory } from "./useRouteScrollMemory";

describe("useRouteScrollMemory", () => {
  it("isolates layout scroll state per instance", () => {
    const first = useRouteScrollMemory("layout");
    const second = useRouteScrollMemory("layout");
    first.saveScrollTop("/library", 240);
    expect(first.getSavedScrollTop("/library")).toBe(240);
    expect(second.getSavedScrollTop("/library")).toBe(0);
  });

  it("shares collection scroll offsets across calls, drops zero values, and bounds to 10 entries", () => {
    const writer = useRouteScrollMemory("collection");
    for (let i = 1; i <= 11; i++) {
      writer.saveScrollTop(`/collection/local/album/${i}:`, i * 100);
    }
    const reader = useRouteScrollMemory("collection");
    expect(reader.getSavedScrollTop("/collection/local/album/1:")).toBe(0);
    expect(reader.getSavedScrollTop("/collection/local/album/2:")).toBe(200);
    expect(reader.getSavedScrollTop("/collection/local/album/11:")).toBe(1100);

    writer.saveScrollTop("/collection/local/album/2:", 0);
    expect(reader.getSavedScrollTop("/collection/local/album/2:")).toBe(0);
  });
});
