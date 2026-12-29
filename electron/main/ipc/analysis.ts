import { isLocalAudioPath } from "@shared/utils/audioFile";
import { createHash } from "node:crypto";
import { opendir, readFile, readdir, rm, stat } from "node:fs/promises";
import { writeFile } from "atomically";
import { mkdtempSync, rmSync } from "node:fs";
import { serialize, deserialize } from "node:v8";
import { ANALYSIS_WORKERS, analysisKey, type AnalysisSource } from "@shared/types/analysis";
import { basename, dirname, extname, join } from "node:path";
import { app, ipcMain } from "electron";
import type { Track } from "@shared/types/player";
import type { AnalysisSummary, AudioAnalysis, BitDepthBasis } from "@shared/types/analysis";
import { analysisMetrics } from "@shared/utils/analysis";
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

/**
 * Decode only local files or media resolved by the configured server adapter.
 * @param track - Selected track with its library or server identity.
 * @returns Spectrum analysis for the track or CUE segment.
 */
async function measure(track: Track): Promise<AudioAnalysis> {
  try {
    let source: string;
    if (track.source === "local" && (track.cueAudioPath || track.path)) {
      source = (track.cueAudioPath ?? track.path)!;
      if (!isLocalAudioPath(source)) throw new Error("Expected a local audio path");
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
    return {
      ...native,
      bitDepthBasis: native.bitDepthBasis as BitDepthBasis,
      wrongExtension,
      spectrogram: new Uint8Array(native.spectrogram),
      spectrumAvg: new Float32Array(native.spectrumAvg),
      spectrumPeak: new Float32Array(native.spectrumPeak),
    };
  } catch (error) {
    streamingLog.warn("Audio analysis failed", error instanceof Error ? error.name : "unknown");
    throw new Error("Audio analysis failed");
  }
}

type LocalFile = { version: string; device: bigint };
type SavedAnalysis = {
  codec: string | null;
  fileKey: string | null;
  sourceKey: string | null;
  verdict: string | null;
  metrics: string | null;
};

/**
 * Check the actual audio file even when the library or CUE sheet has stale metadata.
 * @param track - Source whose current revision is needed.
 * @returns The stable file revision and the device number used by older releases.
 */
async function fileVersion(track: AnalysisSource): Promise<LocalFile | undefined> {
  const path = track.cueAudioPath ?? track.path;
  if (track.source !== "local" || !path) return;
  const info = await stat(path, { bigint: true });
  return {
    version: [info.ino, info.size, info.mtimeNs, info.ctimeNs].join(":"),
    device: info.dev,
  };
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
const REPORT_NAME = /^[\w-]{43}$/;
const SAVE_VERIFIED_KEYS = `
  UPDATE analysis_verdicts SET source_key = verified.value
  FROM json_each(?) AS verified
  WHERE file_key = verified.key AND source_key IS NULL`;
type LoadedReport = { data: AudioAnalysis; file?: string };

/**
 * Check whether a cached report includes all level, channel, stereo, and silence metrics.
 * @param report - Deserialized analysis payload from disk.
 * @returns True when the report matches the current Specty-derived schema.
 */
function hasDetailedMetrics(report: Partial<AudioAnalysis>): report is AudioAnalysis {
  return (
    typeof report.truePeakDbtp === "number" &&
    typeof report.framesPerChannel === "number" &&
    typeof report.bitDepthBasis === "string" &&
    typeof report.silence === "object" &&
    report.silence !== null &&
    Array.isArray(report.channelStats) &&
    report.channelStats.every((channel) => typeof channel?.peakAtSec === "number") &&
    Array.isArray(report.dcOffsets) &&
    report.spectrumAvg instanceof Float32Array &&
    report.spectrumAvg.length > 0 &&
    report.spectrumPeak instanceof Float32Array &&
    report.spectrumPeak.length > 0
  );
}

/**
 * Refresh a cache entry and evict the least recently used value at capacity.
 * @param cache - Session entries ordered by last use.
 * @param key - Versioned track identity.
 * @param value - Report filename or compact summary.
 * @param limit - Maximum number of entries.
 * @returns Evicted value, if the cache exceeded its limit.
 */
function remember<T>(cache: Map<string, T>, key: string, value: T, limit: number) {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size <= limit) return;
  const oldest = cache.keys().next().value!;
  const evicted = cache.get(oldest);
  cache.delete(oldest);
  return evicted;
}

/** Cache controls shared with the Settings IPC handlers. */
export interface AnalysisCache {
  hasResults: () => boolean;
  clear: () => Promise<void>;
}

/**
 * Share active measurements and restore verified local results across sessions.
 * @returns Controls for clearing the same cache used by the analysis handlers.
 */
export const registerAnalysisIpc = (): AnalysisCache => {
  let directory: string | undefined;
  let cacheRoot: string | undefined;
  let active = 0;
  const waiting: Array<() => void> = [];
  const pending = new Map<string, Promise<LoadedReport>>();
  const temporary = new Map<string, string>();
  const summaries = new Map<string, AnalysisSummary>();
  const writes = new Set<Promise<void>>();
  let session = new AbortController();
  let blockDevices: Promise<bigint[]> | undefined;

  /**
   * Reuse an indexed filename only when its source still matches the audio file.
   * @param track - Library file or CUE range being requested.
   * @param file - Current audio file revision.
   * @param codec - Scanned codec selecting the analyzer revision.
   * @param saved - Previously indexed report, if any.
   * @returns The stable source key and the corresponding on-disk report key.
   */
  const resolveReport = async (
    track: AnalysisSource,
    file: LocalFile | undefined,
    codec: string | null | undefined,
    saved?: SavedAnalysis,
  ) => {
    const sourceKey = reportKey(track, file?.version, codec);
    const current = { sourceKey, key: sourceKey };
    if (!file || !saved?.fileKey || !REPORT_NAME.test(saved.fileKey)) return current;
    const existing = { sourceKey, key: saved.fileKey };
    if (saved.sourceKey) return saved.sourceKey === sourceKey ? existing : current;

    /**
     * Check the full legacy identity with a candidate Linux device number.
     * @param device - Number the disk may have had when the report was saved.
     * @returns Whether the original key matches this file and range.
     */
    const matches = (device: bigint) =>
      reportKey(track, `${device}:${file.version}`, codec) === saved.fileKey;
    if (matches(file.device)) return existing;

    // Linux can assign a different block device number to the same disk after a reboot.
    blockDevices ??= readdir("/sys/dev/block").then(
      (entries) =>
        entries.map((entry) => {
          const [major, minor] = entry.split(":").map(BigInt);
          // Linux dev_t stores the upper minor bits above the 12-bit major number.
          return (major << 8n) | (minor & 255n) | ((minor >> 8n) << 20n);
        }),
      () => [],
    );
    return (await blockDevices).some(matches) ? existing : current;
  };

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
    if (!REPORT_NAME.test(key) || pending.has(key) || temporary.has(key) || referenced.get(key))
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
   * @param signal - Invalidated when the user clears analysis results.
   * @param version - Local file identity at dispatch.
   * @returns The report and its file when successfully cached.
   */
  const load = async (
    track: Track,
    key: string,
    signal: AbortSignal,
    version?: string,
  ): Promise<LoadedReport> => {
    if (active === ANALYSIS_WORKERS) {
      await new Promise<void>((resolve) => waiting.push(resolve));
    } else {
      active++;
    }
    try {
      signal.throwIfAborted();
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
          const data = deserialize(await readFile(cached)) as Partial<AudioAnalysis>;
          if (hasDetailedMetrics(data)) return { data, file: cached };
        } catch (error) {
          signal.throwIfAborted();
          temporary.delete(key);
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
            await rm(cached, { force: true }).catch(() => {});
          }
        }
      }
      signal.throwIfAborted();
      const data = await measure(track);
      if (version !== (await fileVersion(track))?.version) {
        throw new Error("Audio file changed during analysis");
      }
      signal.throwIfAborted();
      if (root && (root !== cacheRoot || root !== getAnalysisCacheDir())) return { data };
      const destination =
        root ?? (directory ??= mkdtempSync(join(app.getPath("temp"), "splayer-analysis-")));
      const file = join(destination, key + ".bin");
      try {
        const write = writeFile(file, serialize(data));
        writes.add(write);
        await write.finally(() => writes.delete(write));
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
   * Backfill an older verdict from its verified report without decoding the audio again.
   * @param key - Report filename key verified against the current source.
   * @param verdict - Previously saved verdict.
   * @param metrics - Compact measurements, absent for pre-migration results.
   * @param signal - Invalidated when the analysis cache is cleared.
   * @returns List data even if the cached report has been removed.
   */
  const savedSummary = async (
    key: string,
    verdict: string,
    metrics: string | null,
    signal: AbortSignal,
  ): Promise<AnalysisSummary> => {
    if (metrics !== null) return { verdict, ...JSON.parse(metrics) };
    let report: Partial<AudioAnalysis>;
    try {
      report = deserialize(await readFile(join(getAnalysisCacheDir(), key + ".bin")));
    } catch {
      return { verdict };
    }
    if (signal.aborted || !hasDetailedMetrics(report)) return { verdict };
    const measurements = analysisMetrics(report);
    getDb()
      .prepare("UPDATE analysis_verdicts SET metrics = ? WHERE file_key = ? AND metrics IS NULL")
      .run(JSON.stringify(measurements), key);
    return { verdict, ...measurements };
  };

  /**
   * Share in-flight work across the bulk scan and detail view.
   * @param track - Library entry being requested.
   * @param summary - Return compact list data for a bulk request.
   * @returns The requested summary or full report.
   */
  const lookup = async (track: Track, summary: boolean) => {
    const { signal } = session;
    const local = await fileVersion(track);
    const saved =
      local && track.id
        ? getDb()
            .prepare<[string], SavedAnalysis>(
              `SELECT t.codec, a.file_key AS fileKey, a.source_key AS sourceKey, a.verdict, a.metrics FROM tracks t
               LEFT JOIN analysis_verdicts a ON a.track_id = t.id WHERE t.id = ?`,
            )
            .get(track.id)
        : undefined;
    const { key, sourceKey } = await resolveReport(
      track,
      local,
      saved?.codec ?? track.quality?.codec,
      saved,
    );
    signal.throwIfAborted();
    if (saved?.fileKey === key && !saved.sourceKey) {
      getDb()
        .prepare(SAVE_VERIFIED_KEYS)
        .run(JSON.stringify({ [key]: sourceKey }));
    }
    const recent = summary && summaries.get(key);
    if (recent) {
      remember(summaries, key, recent, VERDICT_LIMIT);
      return recent;
    }
    if (summary && saved?.fileKey === key && saved.verdict) {
      const result = await savedSummary(key, saved.verdict, saved.metrics, signal);
      signal.throwIfAborted();
      remember(summaries, key, result, VERDICT_LIMIT);
      return result;
    }
    let report = pending.get(key);
    if (!report) {
      // Leave room for the bulk workers when several detail views open in succession.
      const queueLimit = summary ? ANALYSIS_WORKERS * 2 : ANALYSIS_WORKERS;
      if (waiting.length >= queueLimit) throw new Error("Analysis queue is full");
      report = load(track, key, signal, local?.version).finally(() => {
        if (pending.get(key) === report) pending.delete(key);
      });
      pending.set(key, report);
    }
    const { data, file } = await report;
    signal.throwIfAborted();
    const metrics = analysisMetrics(data);
    const encoded = JSON.stringify(metrics);
    if (
      local &&
      track.id &&
      (saved?.fileKey !== key || saved.verdict !== data.verdict || saved.metrics !== encoded)
    ) {
      getDb()
        .prepare(
          `INSERT INTO analysis_verdicts (track_id, file_key, source_key, verdict, metrics)
           SELECT id, ?, ?, ?, ? FROM tracks WHERE id = ?
           ON CONFLICT(track_id) DO UPDATE SET file_key = excluded.file_key,
             source_key = excluded.source_key, verdict = excluded.verdict, metrics = excluded.metrics
           WHERE file_key <> excluded.file_key OR verdict <> excluded.verdict OR metrics IS NOT excluded.metrics`,
        )
        .run(key, sourceKey, data.verdict, encoded, track.id);
      if (saved?.fileKey && saved.fileKey !== key) {
        await discardUnused(getAnalysisCacheDir(), saved.fileKey);
        signal.throwIfAborted();
      }
    }
    if (local && getDb().prepare(REPORT_REFERENCE).get(key)) {
      temporary.delete(key);
    } else if (file) {
      const evicted = remember(temporary, key, file, TEMPORARY_REPORT_LIMIT);
      if (evicted) {
        await discardUnused(dirname(evicted), basename(evicted, ".bin"));
        signal.throwIfAborted();
      }
    }
    const result = { verdict: data.verdict, ...metrics };
    remember(summaries, key, result, VERDICT_LIMIT);
    return summary ? result : data;
  };

  ipcMain.handle("analysis:restore", async (_event, trackIds: string[]) => {
    const { signal } = session;
    if (signal.aborted) return [];
    const rows = getDb()
      .prepare(
        `
      SELECT t.id, 'local' AS source, t.path, t.codec, t.cue_audio_path AS cueAudioPath,
        t.cue_start_ms AS cueStartMs, t.cue_end_ms AS cueEndMs, t.file_mtime AS mtime,
        t.file_size AS fileSize, a.file_key AS fileKey, a.source_key AS sourceKey, a.verdict, a.metrics
      FROM tracks t JOIN analysis_verdicts a ON a.track_id = t.id
      WHERE t.id IN (SELECT value FROM json_each(?))
    `,
      )
      .all(JSON.stringify(trackIds)) as (AnalysisSource & SavedAnalysis)[];
    const restored: [string, AnalysisSummary][] = [];
    const recovered: Record<string, string> = {};
    const verified = await Promise.all(
      rows.map(async (track) => {
        const file = await fileVersion(track).catch(() => undefined);
        if (!file || !track.verdict) return;
        const { key, sourceKey } = await resolveReport(track, file, track.codec, track);
        if (key !== track.fileKey) return;
        if (!track.sourceKey) recovered[key] = sourceKey;
        return { key, track, verdict: track.verdict };
      }),
    );
    // Read legacy reports one at a time to bound spectrogram memory during migration.
    for (const entry of verified) {
      if (signal.aborted) return [];
      if (!entry) continue;
      const { key, track, verdict } = entry;
      const result = await savedSummary(key, verdict, track.metrics, signal);
      restored.push([analysisKey(track), result]);
    }
    if (signal.aborted) return [];
    if (Object.keys(recovered).length) {
      getDb().prepare(SAVE_VERIFIED_KEYS).run(JSON.stringify(recovered));
    }
    return restored;
  });
  ipcMain.handle("analysis:analyze", (_event, track: Track) => lookup(track, false));
  ipcMain.handle("analysis:verdict", (_event, track: Track) => lookup(track, true));
  app.once("will-quit", () => {
    cacheRoot = undefined;
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

  return {
    /** @returns Whether there are results even if the report directory is empty. */
    hasResults: () =>
      summaries.size > 0 || !!getDb().prepare("SELECT 1 FROM analysis_verdicts LIMIT 1").get(),

    /** Invalidate old requests and finish outstanding writes before removing reports and verdicts. */
    async clear() {
      session.abort(new Error("Analysis cache cleared"));
      pending.clear();
      cacheRoot = undefined;
      try {
        await Promise.allSettled(writes);
        await rm(getAnalysisCacheDir(), { recursive: true, force: true });
        if (directory) {
          await rm(directory, { recursive: true, force: true });
          directory = undefined;
        }
        getDb().exec("DELETE FROM analysis_verdicts");
        temporary.clear();
        summaries.clear();
      } finally {
        session = new AbortController();
      }
    },
  };
};
