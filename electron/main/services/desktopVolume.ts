import { execFile, spawn } from "node:child_process";
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { volumeGainToPosition, volumePositionToGain } from "@shared/utils/volume";

const exec = promisify(execFile);
const env = { ...process.env, LC_ALL: "C" };
const pactl = async (...args: string[]) =>
  (await exec("pactl", args, { env, timeout: 2500, maxBuffer: 4 * 1024 * 1024 })).stdout.trim();

interface Sink {
  name: string;
  mute: boolean;
  flags: string[];
  volume: Record<string, { value: number }>;
  properties: Record<string, string>;
}

async function readDefaultSink() {
  const name = await pactl("get-default-sink");
  const sinks: Sink[] = JSON.parse(await pactl("--format=json", "list", "sinks"));
  const sink = sinks.find((entry) => entry.name === name);
  if (!sink) throw new Error("Desktop output disappeared");
  return sink;
}

/** Resolve the desktop route only when its card and playback PCM match an enumerated endpoint. */
export async function defaultExclusiveOutput(devices: { id: string }[]) {
  return matchExclusiveOutput(devices, (await readDefaultSink()).properties);
}

export async function matchExclusiveOutput(
  devices: { id: string }[],
  properties: Sink["properties"],
) {
  const card = properties["alsa.card"] ?? properties["api.alsa.pcm.card"];
  const pcm = properties["alsa.device"] ?? properties["api.alsa.pcm.device"];
  if (!/^\d+$/.test(card) || !/^\d+$/.test(pcm)) return undefined;
  const cardName = await readFile(`/proc/asound/card${card}/id`, "utf8").catch(() => "");
  return devices.find(({ id }) =>
    [card, cardName.trim()].some((key) => key && id === `exclusive:alsa:hw:CARD=${key},DEV=${pcm}`),
  )?.id;
}

/** Follow the desktop's default sink while the PCM itself is owned directly by ALSA. */
export class DesktopVolume {
  private closed = false;
  private tail: Promise<void> = Promise.resolve();
  private pendingRead?: symbol;
  private pendingWrite?: {
    percent: number;
    remember: boolean;
    result: ReturnType<typeof Promise.withResolvers<boolean>>;
  };
  private subscriber?: ReturnType<typeof spawn>;
  private retry?: NodeJS.Timeout;
  gain?: number;

  constructor(
    private readonly device: string,
    private readonly apply: (sliderGain: number, pcmGain: number, remember: boolean) => void,
  ) {}

  private queue(task: () => Promise<void>) {
    const next = this.tail.then(() => (this.closed ? undefined : task()));
    this.tail = next.catch(() => {});
    return next;
  }

  /**
   * Synchronize the player with the desktop sink, including mute and hardware gain.
   * @param external - Whether the change can update the current track's volume memory.
   */
  private async read(external = false) {
    // A write's readback also covers mixer notifications received before this snapshot.
    this.pendingRead = undefined;
    const sink = await readDefaultSink();
    const channels = Object.values(sink.volume);
    const position = Math.max(...channels.map((v) => v.value)) / 65536;
    if (!Number.isFinite(position) || position < 0) throw new Error("Invalid desktop volume");
    const hardware =
      sink.flags.includes("HW_VOLUME_CTRL") &&
      (await matchExclusiveOutput([{ id: this.device }], sink.properties)) === this.device;
    if (this.closed) return;
    const gain = volumePositionToGain(position);
    const changed = this.gain !== undefined && gain !== this.gain;
    this.gain = gain;
    this.apply(
      this.gain,
      sink.mute || position === 0 ? 0 : hardware ? 1 : Math.min(1, position) ** 3,
      external && changed,
    );
  }

  /** Queue one refresh for mixer notifications that a scheduled read has not covered. */
  refresh() {
    if (this.closed || this.pendingRead) return;
    const token = Symbol();
    this.pendingRead = token;
    void this.queue(async () => {
      if (this.pendingRead === token) await this.read(true);
    }).catch(() => {});
  }

  start() {
    if (this.closed) return;
    const child = spawn("pactl", ["subscribe"], { env, stdio: ["ignore", "pipe", "ignore"] });
    this.subscriber = child;
    createInterface({ input: child.stdout }).on("line", (line) => {
      if (/ on (sink|server) #/.test(line)) this.refresh();
    });
    child.on("error", () => {}); // close also fires after a spawn error.
    child.once("close", () => {
      if (!this.closed) {
        this.gain = undefined;
        this.retry = setTimeout(() => {
          void this.start()?.catch(() => {});
        }, 3000);
      }
    });
    return this.queue(() => this.read());
  }

  /**
   * Keep only the latest waiting volume while a mixer operation is in flight.
   * @param gain - Requested player gain.
   * @param remember - Whether to remember an adjustment from desktop media controls.
   * @returns True for a confirmed write, false for a superseded or closed request.
   */
  set(gain: number, remember = false): Promise<boolean> {
    if (this.closed) return Promise.resolve(false);
    const result = Promise.withResolvers<boolean>();
    const previous = this.pendingWrite;
    this.pendingWrite = { percent: Math.round(volumeGainToPosition(gain) * 100), remember, result };
    if (previous) {
      previous.result.resolve(false);
    } else {
      void this.queue(async () => {
        const write = this.pendingWrite!;
        this.pendingWrite = undefined;
        try {
          await pactl("set-sink-volume", "@DEFAULT_SINK@", `${write.percent}%`);
          if (!this.closed) await this.read(write.remember);
          if (!this.closed && this.gain !== volumePositionToGain(write.percent / 100)) {
            throw new Error("The desktop output did not apply the requested volume");
          }
          write.result.resolve(!this.closed);
        } catch (error) {
          write.result.reject(error);
        }
      });
    }
    return result.promise;
  }

  /** Release the mixer subscription and settle any write still waiting to start. */
  stop() {
    this.closed = true;
    this.pendingWrite?.result.resolve(false);
    this.pendingWrite = undefined;
    clearTimeout(this.retry);
    this.subscriber?.kill();
  }
}
