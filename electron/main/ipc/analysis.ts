import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { rmSync } from "node:fs";
import { serialize, deserialize } from "node:v8";
import { analysisKey } from "@shared/types/analysis";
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

/** Cache full reports on disk for this app session; only verdicts stay resident. */
export const registerAnalysisIpc = (): void => {
  let directory: string | undefined;
  let queue = Promise.resolve();
  const reports = new Map<string, Promise<{ file: string; verdict: string }>>();
  const lookup = (track: Track) => {
    const key = analysisKey(track);
    const existing = reports.get(key);
    if (existing) return existing;
    const report = queue.then(async () => {
      directory ??= await mkdtemp(join(app.getPath("temp"), "splayer-analysis-"));
      const data = await measure(track);
      const file = join(directory, crypto.randomUUID());
      await writeFile(file, serialize(data));
      return { file, verdict: data.verdict };
    });
    reports.set(key, report);
    queue = report.then(
      () => {},
      () => {
        reports.delete(key);
      },
    );
    return report;
  };
  ipcMain.handle("analysis:analyze", async (_event, track: Track) =>
    deserialize(await readFile((await lookup(track)).file)),
  );
  ipcMain.handle("analysis:verdict", async (_event, track: Track) => (await lookup(track)).verdict);
  app.once("will-quit", () => {
    if (directory) rmSync(directory, { recursive: true, force: true });
  });
};
