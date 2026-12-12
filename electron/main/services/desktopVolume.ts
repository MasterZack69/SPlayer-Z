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

/** Follow the desktop's default sink while the PCM itself is owned directly by ALSA. */
export class DesktopVolume {
  private closed = false;
  private tail: Promise<void> = Promise.resolve();
  private pendingRead = false;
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

  private async read(external = false) {
    const name = await pactl("get-default-sink");
    const sinks: Sink[] = JSON.parse(await pactl("--format=json", "list", "sinks"));
    const sink = sinks.find((entry) => entry.name === name);
    if (!sink) throw new Error("Desktop output disappeared");
    const channels = Object.values(sink.volume);
    const position = Math.max(...channels.map((v) => v.value)) / 65536;
    if (!Number.isFinite(position) || position < 0) throw new Error("Invalid desktop volume");
    const card = sink.properties["alsa.card"];
    const pcm = sink.properties["alsa.device"];
    let hardware = false;
    if (sink.flags.includes("HW_VOLUME_CTRL") && /^\d+$/.test(card) && /^\d+$/.test(pcm)) {
      const id = await readFile(`/proc/asound/card${card}/id`, "utf8").catch(() => "");
      hardware = [card, id.trim()].some(
        (key) => this.device === `exclusive:alsa:hw:CARD=${key},DEV=${pcm}`,
      );
    }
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

  refresh() {
    if (this.closed || this.pendingRead) return;
    this.pendingRead = true;
    void this.queue(async () => {
      this.pendingRead = false;
      await this.read(true);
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

  set(gain: number, remember = false) {
    return this.queue(async () => {
      const percent = Math.round(volumeGainToPosition(gain) * 100);
      await pactl("set-sink-volume", "@DEFAULT_SINK@", `${percent}%`);
      await this.read(remember);
      if (!this.closed && this.gain !== volumePositionToGain(percent / 100)) {
        throw new Error("The desktop output did not apply the requested volume");
      }
    });
  }

  stop() {
    this.closed = true;
    clearTimeout(this.retry);
    this.subscriber?.kill();
  }
}
