import { stat } from "node:fs/promises";
import { createConnection, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

const APPLICATION_ID = "1560888585320927342";
const HANDSHAKE = 0;
const FRAME = 1;
const CLOSE = 2;
const PING = 3;
const PONG = 4;
const MAX_FRAME_BYTES = 64 * 1024;

export interface ListeningActivity {
  type: 2;
  details: string;
  state?: string;
  timestamps: { start: number; end?: number };
}

/**
 * Encode a Discord IPC packet with an eight-byte little-endian header.
 * @param opcode - IPC operation.
 * @param payload - JSON message or the original ping bytes.
 * @returns One complete packet for the local socket.
 */
function packet(opcode: number, payload: unknown): Buffer {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(JSON.stringify(payload));
  const header = Buffer.allocUnsafe(8);
  header.writeUInt32LE(opcode);
  header.writeUInt32LE(body.length, 4);
  return Buffer.concat([header, body]);
}

/**
 * Enumerate Linux desktop and Flatpak Discord sockets without scanning directory contents.
 * @returns Candidate Unix socket paths in preference order.
 */
function* socketPaths(): Generator<string> {
  const runtime = process.env.XDG_RUNTIME_DIR;
  const roots = new Set<string>();
  if (runtime && isAbsolute(runtime)) {
    roots.add(runtime);
    roots.add(join(runtime, "app/com.discordapp.Discord"));
    roots.add(join(runtime, "app/dev.vencord.Vesktop"));
  }
  roots.add(tmpdir());
  roots.add("/tmp");
  for (const root of roots) {
    if (!isAbsolute(root)) continue;
    for (let i = 0; i < 10; i++) yield join(root, `discord-ipc-${i}`);
  }
}

/** One local Discord session. Only the latest listening activity is retained. */
export class DiscordIpc {
  private socket?: Socket;
  private ready = false;
  private closed = false;
  private retry?: NodeJS.Timeout;
  private pending?: NodeJS.Timeout;
  private nextUpdate = 0;
  private nonce = 0;

  /**
   * Start local discovery while a song is playing.
   * @param activity - Initial listening activity.
   */
  constructor(private activity: ListeningActivity) {
    void this.connect();
  }

  /**
   * Coalesce quick skips and seeks into one update using the latest metadata.
   * @param activity - Current listening activity.
   */
  update(activity: ListeningActivity): void {
    this.activity = activity;
    if (!this.ready || this.pending) return;
    const delay = this.nextUpdate - performance.now();
    if (delay <= 0) this.publish();
    else this.pending = setTimeout(() => this.publish(), delay).unref();
  }

  /** Clear the presence immediately and stop discovery, retries and scheduled writes. */
  close(): void {
    this.closed = true;
    clearTimeout(this.retry);
    clearTimeout(this.pending);
    if (this.ready) {
      this.publish(null);
      this.socket?.destroySoon();
    } else {
      this.socket?.destroy();
    }
  }

  /**
   * Send the activity or explicitly clear it before closing the socket.
   * @param activity - Latest activity, or null to remove it.
   */
  private publish(activity: ListeningActivity | null = this.activity): void {
    this.pending = undefined;
    this.nextUpdate = performance.now() + 3000;
    const message = packet(FRAME, {
      cmd: "SET_ACTIVITY",
      args: { pid: process.pid, activity },
      nonce: String(++this.nonce),
    });
    if (this.socket && !this.socket.write(message)) this.socket.destroy();
  }

  /** Try same-user sockets sequentially and retry only while playback still needs a session. */
  private async connect(): Promise<void> {
    for (const path of socketPaths()) {
      const info = await stat(path).catch(() => null);
      if (this.closed) return;
      if (!info?.isSocket() || info.uid !== process.getuid?.()) continue;
      const socket = createConnection({ path }).unref();
      this.socket = socket;
      socket.on("error", () => socket.destroy());
      const handshake = setTimeout(() => socket.destroy(), 3000).unref();
      socket.once("connect", () => {
        socket.write(packet(HANDSHAKE, { v: 1, client_id: APPLICATION_ID }));
      });
      let opcode = 0;
      let size: number | undefined;
      socket.on("readable", () => {
        while (!this.closed && !socket.destroyed) {
          if (size === undefined) {
            const header: Buffer | null = socket.read(8);
            if (!header) return;
            if (header.length !== 8) return void socket.destroy();
            opcode = header.readUInt32LE();
            size = header.readUInt32LE(4);
            if (size > MAX_FRAME_BYTES || opcode === CLOSE) return void socket.destroy();
          }
          const body: Buffer | null = size ? socket.read(size) : Buffer.alloc(0);
          if (!body) return;
          if (body.length !== size) return void socket.destroy();
          size = undefined;
          if (opcode === PING) {
            if (!socket.write(packet(PONG, body))) return void socket.destroy();
          } else if (opcode === FRAME && !this.ready) {
            try {
              if (JSON.parse(body.toString()).evt !== "READY") return void socket.destroy();
            } catch {
              return void socket.destroy();
            }
            clearTimeout(handshake);
            this.ready = true;
            this.publish();
          }
        }
      });
      await new Promise<void>((resolve) => socket.once("close", () => resolve()));
      clearTimeout(handshake);
      clearTimeout(this.pending);
      this.pending = undefined;
      this.socket = undefined;
      if (this.closed) return;
      if (this.ready) {
        this.ready = false;
        break;
      }
    }
    this.retry = setTimeout(() => void this.connect(), 15000).unref();
  }
}
