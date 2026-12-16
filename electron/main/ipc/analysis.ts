import { createHash } from "node:crypto";
import { readFile, rm, stat, writeFile } from "node:fs/promises";
import { mkdtempSync, rmSync } from "node:fs";
import { serialize, deserialize } from "node:v8";
import { ANALYSIS_WORKERS, analysisKey } from "@shared/types/analysis";
import { join, extname } from "node:path";
import { app, ipcMain } from "electron";
import type { Track } from "@shared/types/player";
import type { AudioAnalysis } from "@shared/types/analysis";
import { getEngine } from "@main/services/engine";
import { resolveStreamingMediaSource } from "@main/services/streaming/mediaSource";
import { streamingLog } from "@main/utils/logger";

const extensionCodecs = new Map(
  Object.entries({
    flac: "flac",
    alac: "alac",
    wv: "wavpack",
    ape: "ape",
    mp3: "mp3",
    opus: "opus",
  }),
);

async function measure(track: Track): Promise<AudioAnalysis> {
  try {
    let source: string;
    if (track.source === "local" && (track.cueAudioPath || track.path)) {
      source = (track.cueAudioPath ?? track.path)!;
    } else if (track.source === "streaming" && track.serverId && track.originalId) {
      const resolved = await resolveStreamingMediaSource(
        track.serverId,
        track.originalId,
        crypto.randomUUID(),
        undefined,
        track.serverRevision,
      );
      source = resolved.url;
    } else {
      throw new Error("This track cannot be analyzed");
    }
    const native = await getEngine().analyzeAudio(
      source,
      track.cueStartMs ?? 0,
      track.cueEndMs ?? 0,
    );
    const extension = track.source === "local" ? extname(source).slice(1).toLowerCase() : "";
    const expected = extensionCodecs.get(extension);
    const wrongExtension =
      expected && expected !== native.codec.toLowerCase() ? extension : undefined;
    return { ...native, wrongExtension, spectrogram: new Uint8Array(native.spectrogram) };
  } catch (error) {
    streamingLog.warn("Audio analysis failed", error instanceof Error ? error.name : "unknown");
    throw new Error("Audio analysis failed");
  }
}

/**
 * Check the actual audio file even when the library or CUE sheet has stale metadata.
 * @param track - Source whose current revision is needed.
 * @returns Local file identity and timestamps, or undefined for a server revision.
 */
async function fileVersion(track: Track): Promise<string | undefined> {
  const path = track.cueAudioPath ?? track.path;
  if (track.source !== "local" || !path) return;
  const info = await stat(path, { bigint: true });
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");
}

// Each report includes a 192 KiB spectrogram. Repeat bulk scans only need the verdict.
const REPORT_LIMIT = 256;
const VERDICT_LIMIT = 16_384;

/**
 * Refresh a cache entry and evict the least recently used value at capacity.
 * @param cache - Session entries ordered by last use.
 * @param key - Versioned track identity.
 * @param value - Report filename or verdict.
 * @param limit - Maximum number of entries.
 * @returns Evicted value, if the cache exceeded its limit.
 */
function remember(cache: Map<string, string>, key: string, value: string, limit: number) {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size <= limit) return;
  const oldest = cache.keys().next().value!;
  const evicted = cache.get(oldest);
  cache.delete(oldest);
  return evicted;
}

/** Share active measurements and keep bounded session caches for reports and verdicts. */
export const registerAnalysisIpc = (): void => {
  let directory: string | undefined;
  let active = 0;
  const waiting: Array<() => void> = [];
  const pending = new Map<string, Promise<AudioAnalysis>>();
  const files = new Map<string, string>();
  const verdicts = new Map<string, string>();

  /**
   * Load a recent report or measure the current source within the worker limit.
   * @param track - Track or CUE range to measure.
   * @param key - Cache key for the requested version.
   * @param version - Local file identity at dispatch.
   * @returns The full report for this request.
   */
  const load = async (track: Track, key: string, version?: string): Promise<AudioAnalysis> => {
    if (active === ANALYSIS_WORKERS) {
      await new Promise<void>((resolve) => waiting.push(resolve));
    } else {
      active++;
    }
    try {
      const cached = files.get(key);
      if (cached) {
        remember(files, key, cached, REPORT_LIMIT);
        try {
          return deserialize(await readFile(cached));
        } catch {
          files.delete(key);
          await rm(cached, { force: true });
        }
      }
      const data = await measure(track);
      if (version !== (await fileVersion(track))) {
        throw new Error("Audio file changed during analysis");
      }
      directory ??= mkdtempSync(join(app.getPath("temp"), "splayer-analysis-"));
      const file = join(directory, crypto.randomUUID());
      try {
        await writeFile(file, serialize(data));
      } catch (error) {
        await rm(file, { force: true });
        throw error;
      }
      const evicted = remember(files, key, file, REPORT_LIMIT);
      if (evicted) await rm(evicted, { force: true });
      return data;
    } finally {
      const next = waiting.shift();
      if (next) next();
      else active--;
    }
  };

  /**
   * Share in-flight work across the bulk scan and detail view.
   * @param track - Library entry being requested.
   * @param summary - Return only the spectrum verdict for a bulk request.
   * @returns The requested verdict or full report.
   */
  const lookup = async (track: Track, summary: boolean) => {
    const version = await fileVersion(track);
    const key = createHash("sha256").update(analysisKey(track, version)).digest("base64url");
    const verdict = verdicts.get(key);
    if (summary && verdict) {
      remember(verdicts, key, verdict, VERDICT_LIMIT);
      return verdict;
    }
    let report = pending.get(key);
    if (!report) {
      // Leave room for the bulk workers when several detail views open in succession.
      const queueLimit = summary ? ANALYSIS_WORKERS * 2 : ANALYSIS_WORKERS;
      if (waiting.length >= queueLimit) throw new Error("Analysis queue is full");
      report = load(track, key, version).finally(() => pending.delete(key));
      pending.set(key, report);
    }
    const data = await report;
    remember(verdicts, key, data.verdict, VERDICT_LIMIT);
    return summary ? data.verdict : data;
  };

  ipcMain.handle("analysis:analyze", (_event, track: Track) => lookup(track, false));
  ipcMain.handle("analysis:verdict", (_event, track: Track) => lookup(track, true));
  app.once("will-quit", () => {
    if (directory) rmSync(directory, { recursive: true, force: true });
  });
};
