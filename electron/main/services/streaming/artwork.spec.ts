// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from "vitest";
import { readServerArtwork } from "./artwork";

const fetchCover = vi.hoisted(() => vi.fn<typeof fetch>());
vi.mock("electron", () => ({ net: { fetch: fetchCover } }));

const cover = "streaming-cover://image/?serverId=library&coverId=album";

describe("media server artwork for MPRIS", () => {
  beforeEach(() => {
    fetchCover.mockReset();
  });

  it.each(["http://example.invalid", "https://example.invalid", "file:///music/art.jpg"])(
    "rejects %s before fetching any bytes",
    async (url) => {
      expect(await readServerArtwork(url)).toBeNull();
      expect(fetchCover).not.toHaveBeenCalled();
    },
  );

  it("loads a cover using the authenticated internal protocol", async () => {
    const bytes = Uint8Array.of(0xff, 0xd8, 0xff, 0xd9);
    fetchCover.mockResolvedValue(
      new Response(bytes, { headers: { "Content-Type": "image/jpeg" } }),
    );
    expect(await readServerArtwork(cover)).toEqual(Buffer.from(bytes));
    expect(fetchCover).toHaveBeenCalledWith(cover, { signal: expect.any(AbortSignal) });
  });

  it("rejects non-images and enforces the limit even without a declared size", async () => {
    for (const response of [
      new Response("<html>Sign in</html>", { headers: { "Content-Type": "text/html" } }),
      new Response(Uint8Array.of(1), { headers: { "Content-Length": "6000000" } }),
      new Response(new Uint8Array(5 * 1024 * 1024 + 1)),
    ]) {
      fetchCover.mockResolvedValueOnce(response);
      expect(await readServerArtwork(cover)).toBeNull();
      expect(fetchCover.mock.lastCall?.[1]?.signal?.aborted).toBe(true);
    }
  });
});
