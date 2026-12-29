import { net } from "electron";

const MAX_BYTES = 5 * 1024 * 1024;

/**
 * Read MPRIS artwork through the authenticated media-server cover protocol.
 * @param url - Internal cover address from the synchronized library.
 * @returns Up to 5 MiB of image data, or null for unavailable or oversized covers.
 */
export const readServerArtwork = async (url: string): Promise<Buffer | null> => {
  if (!url.startsWith("streaming-cover://")) return null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const res = await net.fetch(url, { signal: controller.signal });
    if (!res.ok || !res.body) return null;
    const type = res.headers.get("content-type")?.toLowerCase();
    if (type && !type.startsWith("image/") && !type.startsWith("application/octet-stream")) {
      controller.abort();
      return null;
    }
    const contentLength = Number(res.headers.get("content-length") ?? "");
    if (contentLength > MAX_BYTES) {
      controller.abort();
      return null;
    }

    // Count actual bytes as the server can omit Content-Length.
    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = res.body.getReader();
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > MAX_BYTES) {
        controller.abort();
        return null;
      }
      chunks.push(value);
    }
    if (total === 0) return null;
    return Buffer.concat(chunks, total);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
};
