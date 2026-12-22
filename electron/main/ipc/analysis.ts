import { createHash } from "node:crypto";
import { opendir, readFile, rm, stat } from "node:fs/promises";
import { writeFile } from "atomically";
import { mkdtempSync, rmSync } from "node:fs";
import { serialize, deserialize } from "node:v8";
import { ANALYSIS_WORKERS, analysisKey, type AnalysisSource } from "@shared/types/analysis";
import { basename, dirname, extname, join } from "node:path";
import { app, ipcMain } from "electron";
import type { Track } from "@shared/types/player";
import type { AudioAnalysis } from "@shared/types/analysis";
import { getEngine } from "@main/services/engine";
import { getDb } from "@main/database";
import { getAnalysisCacheDir } from "@main/utils/config";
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
async function fileVersion(track: AnalysisSource): Promise<string | undefined> {
  const path = track.cueAudioPath ?? track.path;
  if (track.source !== "local" || !path) return;
  const info = await stat(path, { bigint: true });
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":");
}

/**
 * Namespace stored results by analyzer revision, source identity and CUE range.
 * @param track - Source being measured or restored.
 * @param version - Verified identity of the local audio file.
 * @param codec - Scanned codec used to retire pre-Atmos reports selectively.
 * @returns A filesystem-safe cache key.
 */
function reportKey(track: AnalysisSource, version?: string, codec?: string | null): string {
  const revision = codec === "eac3" || codec === "truehd" ? "analysis-v2:" : "analysis-v1:";
  return createHash("sha256")
    .update(revision)
    .update(analysisKey(track, version))
    .digest("base64url");
}

// Only reports outside the local library compete for temporary storage.
const TEMPORARY_REPORT_LIMIT = 256;
const VERDICT_LIMIT = 16_384;
const REPORT_REFERENCE = "SELECT 1 FROM analysis_verdicts WHERE file_key = ? LIMIT 1";
type LoadedReport = { data: AudioAnalysis; file?: string };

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

/** Share active measurements and restore verified local results across sessions. */
export const registerAnalysisIpc = (): void => {
  let directory: string | undefined;
  let cacheRoot: string | undefined;
  let active = 0;
  const waiting: Array<() => void> = [];
  const pending = new Map<string, Promise<LoadedReport>>();
  const temporary = new Map<string, string>();
  const verdicts = new Map<string, string>();

  /**
   * Delete a superseded or expired report only when no track or request still needs it.
   * @param root - Directory containing the report.
   * @param key - Versioned report identifier.
   * @param referenced - Reusable library lookup for directory cleanup.
   */
  const discardUnused = async (
    root: string,
    key: string,
    referenced = getDb().prepare<[string]>(REPORT_REFERENCE),
  ): Promise<void> => {
    if (!/^[\w-]{43}$/.test(key) || pending.has(key) || temporary.has(key) || referenced.get(key))
      return;
    await rm(join(root, key + ".bin"), { force: true }).catch(() => {
      streamingLog.warn("Could not remove an unused analysis report");
    });
  };

  /**
   * Remove orphaned reports without building a library-sized file list in memory.
   * @param root - Current analysis cache directory.
   */
  const pruneReports = async (root: string): Promise<void> => {
    const referenced = getDb().prepare<[string]>(REPORT_REFERENCE);
    for await (const entry of await opendir(root)) {
      if (root !== cacheRoot) return;
      if (entry.isFile() && entry.name.endsWith(".bin")) {
        await discardUnused(root, entry.name.slice(0, -4), referenced);
      }
    }
  };

  /**
   * Read a versioned report directly or measure the source within the worker limit.
   * @param track - Track or CUE range to measure.
   * @param key - Cache key for the requested version.
   * @param version - Local file identity at dispatch.
   * @returns The report and its file when successfully cached.
   */
  const load = async (track: Track, key: string, version?: string): Promise<LoadedReport> => {
    if (active === ANALYSIS_WORKERS) {
      await new Promise<void>((resolve) => waiting.push(resolve));
    } else {
      active++;
    }
    try {
      const root = version ? getAnalysisCacheDir() : undefined;
      if (root && root !== cacheRoot) {
        if (cacheRoot) {
          for (const [id, path] of temporary) {
            if (path.startsWith(cacheRoot + "/")) temporary.delete(id);
          }
        }
        cacheRoot = root;
        void pruneReports(root).catch((error: NodeJS.ErrnoException) => {
          if (error.code !== "ENOENT")
            streamingLog.warn("Could not clean up the analysis report cache");
        });
      }
      const cached = root ? join(root, key + ".bin") : temporary.get(key);
      if (cached) {
        try {
          const data = deserialize(await readFile(cached)) as AudioAnalysis;
          return { data, file: cached };
        } catch (error) {
          temporary.delete(key);
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
            await rm(cached, { force: true }).catch(() => {});
          }
        }
      }
      const data = await measure(track);
      if (version !== (await fileVersion(track))) {
        throw new Error("Audio file changed during analysis");
      }
      if (root && (root !== cacheRoot || root !== getAnalysisCacheDir())) return { data };
      const destination =
        root ?? (directory ??= mkdtempSync(join(app.getPath("temp"), "splayer-analysis-")));
      const file = join(destination, key + ".bin");
      try {
        await writeFile(file, serialize(data));
        return { data, file };
      } catch {
        streamingLog.warn("Could not cache the analysis report");
        return { data };
      }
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
    const saved =
      version && track.id
        ? getDb()
            .prepare<
              [string],
              { codec: string | null; fileKey: string | null; verdict: string | null }
            >(
              `SELECT t.codec, a.file_key AS fileKey, a.verdict FROM tracks t
               LEFT JOIN analysis_verdicts a ON a.track_id = t.id WHERE t.id = ?`,
            )
            .get(track.id)
        : undefined;
    const key = reportKey(track, version, saved?.codec ?? track.quality?.codec);
    const recent = summary && verdicts.get(key);
    if (recent) {
      remember(verdicts, key, recent, VERDICT_LIMIT);
      return recent;
    }
    if (summary && saved?.fileKey === key && saved.verdict) {
      remember(verdicts, key, saved.verdict, VERDICT_LIMIT);
      return saved.verdict;
    }
    let report = pending.get(key);
    if (!report) {
      // Leave room for the bulk workers when several detail views open in succession.
      const queueLimit = summary ? ANALYSIS_WORKERS * 2 : ANALYSIS_WORKERS;
      if (waiting.length >= queueLimit) throw new Error("Analysis queue is full");
      report = load(track, key, version).finally(() => pending.delete(key));
      pending.set(key, report);
    }
    const { data, file } = await report;
    if (version && track.id && (saved?.fileKey !== key || saved.verdict !== data.verdict)) {
      getDb()
        .prepare(
          `INSERT INTO analysis_verdicts (track_id, file_key, verdict)
           SELECT id, ?, ? FROM tracks WHERE id = ?
           ON CONFLICT(track_id) DO UPDATE SET file_key = excluded.file_key, verdict = excluded.verdict
           WHERE file_key <> excluded.file_key OR verdict <> excluded.verdict`,
        )
        .run(key, data.verdict, track.id);
      if (saved?.fileKey && saved.fileKey !== key) {
        await discardUnused(getAnalysisCacheDir(), saved.fileKey);
      }
    }
    if (version && getDb().prepare(REPORT_REFERENCE).get(key)) {
      temporary.delete(key);
    } else if (file) {
      const evicted = remember(temporary, key, file, TEMPORARY_REPORT_LIMIT);
      if (evicted) await discardUnused(dirname(evicted), basename(evicted, ".bin"));
    }
    remember(verdicts, key, data.verdict, VERDICT_LIMIT);
    return summary ? data.verdict : data;
  };

  ipcMain.handle("analysis:restore", async (_event, trackIds: string[]) => {
    const rows = getDb()
      .prepare(
        `
      SELECT t.id, 'local' AS source, t.path, t.codec, t.cue_audio_path AS cueAudioPath,
        t.cue_start_ms AS cueStartMs, t.cue_end_ms AS cueEndMs, t.file_mtime AS mtime,
        t.file_size AS fileSize, a.file_key AS fileKey, a.verdict
      FROM tracks t JOIN analysis_verdicts a ON a.track_id = t.id
      WHERE t.id IN (SELECT value FROM json_each(?))
    `,
      )
      .all(JSON.stringify(trackIds)) as (AnalysisSource & {
      codec: string | null;
      fileKey: string;
      verdict: string;
    })[];
    const restored: [string, string][] = [];
    await Promise.all(
      rows.map(async (track) => {
        const version = await fileVersion(track).catch(() => undefined);
        if (version && reportKey(track, version, track.codec) === track.fileKey) {
          restored.push([analysisKey(track), track.verdict]);
        }
      }),
    );
    return restored;
  });
  ipcMain.handle("analysis:analyze", (_event, track: Track) => lookup(track, false));
  ipcMain.handle("analysis:verdict", (_event, track: Track) => lookup(track, true));
  app.once("will-quit", () => {
    cacheRoot = undefined;
    if (directory) rmSync(directory, { recursive: true, force: true });
  });
};
