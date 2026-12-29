// @vitest-environment node
import { Duplex } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { defaultSystemConfig } from "@shared/defaults/settings";
import { discordPresence as presence } from "./presence";

const mocks = vi.hoisted(() => ({ connect: vi.fn(), stat: vi.fn() }));
vi.mock("node:net", () => ({ createConnection: mocks.connect }));
vi.mock("node:fs/promises", () => ({ stat: mocks.stat }));

const config = {
  ...defaultSystemConfig.media,
  discordRichPresence: true,
};
const writes: Buffer[] = [];
let peer: Duplex;

/**
 * Construct a reply from the local desktop client.
 * @param opcode - Discord IPC frame type.
 * @param data - JSON payload.
 * @returns Header and UTF-8 payload.
 */
function reply(opcode: number, data: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(data));
  const header = Buffer.alloc(8);
  header.writeUInt32LE(opcode);
  header.writeUInt32LE(body.length, 4);
  return Buffer.concat([header, body]);
}

/**
 * Verify the wire length before reading a request.
 * @param index - Packet index in the capture.
 * @returns Decoded JSON body.
 */
function request(index: number) {
  const message = writes[index];
  expect(message.readUInt32LE(4)).toBe(message.length - 8);
  return JSON.parse(message.subarray(8).toString());
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1700000000000);
  vi.stubEnv("XDG_RUNTIME_DIR", "/run/fixture");
  writes.length = 0;
  mocks.stat.mockImplementation(async (path: string) => ({
    uid: process.getuid?.(),
    isSocket: () => path === "/run/fixture/discord-ipc-1",
  }));
  mocks.connect.mockImplementation(() => {
    peer = new Duplex({
      read: vi.fn(),
      write(chunk, _, done) {
        writes.push(chunk);
        done();
      },
    });
    Object.assign(peer, { unref: () => peer, destroySoon: () => peer.destroy() });
    process.nextTick(() => peer.emit("connect"));
    return peer;
  });
});

afterEach(() => {
  presence.clear();
  presence.configure(defaultSystemConfig.media);
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

it("does no socket discovery without explicit opt-in and actual playback", async () => {
  presence.setTrack("Song", "Artist");
  presence.sync(true, 0, 100000, 1);
  presence.configure(defaultSystemConfig.media);
  presence.configure(JSON.parse('{"discordRichPresence":"true"}'));
  presence.sync(false, 0, 100000, 1);
  presence.configure(config);
  presence.sync(undefined, 500, 100000, 1);
  await vi.advanceTimersByTimeAsync(30000);
  expect(mocks.stat).not.toHaveBeenCalled();
  expect(mocks.connect).not.toHaveBeenCalled();
});

it("waits for READY, handles split and combined frames and publishes only listening fields", async () => {
  presence.configure(config);
  presence.setTrack("夏の歌 🎵", "A / B");
  presence.sync(true, 10000, 120000, 2);
  await vi.advanceTimersByTimeAsync(0);
  expect(mocks.connect).toHaveBeenCalledExactlyOnceWith({ path: "/run/fixture/discord-ipc-1" });
  expect(writes).toEqual([reply(0, { v: 1, client_id: "1560888585320927342" })]);
  const ready = reply(1, { evt: "READY" });
  peer.push(ready.subarray(0, 3));
  await vi.advanceTimersByTimeAsync(0);
  peer.push(ready.subarray(3, 10));
  await vi.advanceTimersByTimeAsync(0);
  expect(writes).toHaveLength(1);
  peer.push(Buffer.concat([ready.subarray(10), reply(3, { value: 42 })]));
  await vi.advanceTimersByTimeAsync(0);
  expect(writes[1].readUInt32LE()).toBe(1);
  expect(request(1)).toEqual({
    cmd: "SET_ACTIVITY",
    nonce: "1",
    args: {
      pid: process.pid,
      activity: {
        type: 2,
        details: "夏の歌 🎵",
        state: "A / B",
        timestamps: { start: 1699999995, end: 1700000055 },
      },
    },
  });
  expect(writes[2]).toEqual(reply(4, { value: 42 }));
  for (let i = 1; i <= 5; i++) {
    await vi.advanceTimersByTimeAsync(200);
    presence.sync(undefined, 10000 + i * 400, 120000, 2);
  }
  presence.sync(undefined, 42000, 120000, 2, true);
  presence.setTrack("New song", "streaming-cover://private/cover");
  presence.sync(true, 0, 60000, 1);
  expect(writes).toHaveLength(3);
  await vi.advanceTimersByTimeAsync(2000);
  expect(request(3).args.activity).toEqual({
    type: 2,
    details: "New song",
    timestamps: { start: 1700000001, end: 1700000061 },
  });
  presence.sync(false, 2000, 60000, 1);
  expect(request(4).args.activity).toBeNull();
  expect(peer.destroyed).toBe(true);
  await vi.advanceTimersByTimeAsync(30000);
  expect(mocks.connect).toHaveBeenCalledTimes(1);
});

it("keeps the SPlayer-Z ID across restarts and cancels a pending seek on disable", async () => {
  presence.setTrack("Song", "Artist");
  presence.sync(true, 0, 90000, 1);
  const restored = { ...config, discordApplicationId: "1234567890123456789" };
  presence.configure(restored);
  await vi.advanceTimersByTimeAsync(0);
  expect(request(0)).toEqual({ v: 1, client_id: "1560888585320927342" });
  peer.push(reply(1, { evt: "READY" }));
  await vi.advanceTimersByTimeAsync(0);
  peer.destroy();
  await vi.advanceTimersByTimeAsync(1);
  await vi.advanceTimersByTimeAsync(15000);
  expect(mocks.connect).toHaveBeenCalledTimes(2);
  expect(request(2)).toEqual(request(0));
  peer.push(reply(1, { evt: "READY" }));
  await vi.advanceTimersByTimeAsync(0);
  expect(request(3).args.activity.details).toBe("Song");
  presence.sync(undefined, 35000, 90000, 1, true);
  presence.configure(defaultSystemConfig.media);
  await vi.advanceTimersByTimeAsync(30000);
  expect(request(4).args.activity).toBeNull();
  expect(writes).toHaveLength(5);
  expect(mocks.connect).toHaveBeenCalledTimes(2);
});

it("rejects private source locations and sockets belonging to other users", async () => {
  presence.configure(config);
  for (const name of ["/music/song.flac", "https://example.invalid/a?token=secret"]) {
    presence.setTrack(name, "Artist");
    presence.sync(true, 0, 60000, 1);
  }
  expect(mocks.stat).not.toHaveBeenCalled();
  mocks.stat.mockResolvedValue({ uid: -1, isSocket: () => true });
  presence.setTrack("Song", "Artist");
  presence.sync(true, 0, 60000, 1);
  await vi.advanceTimersByTimeAsync(1);
  expect(mocks.stat).toHaveBeenCalled();
  expect(mocks.connect).not.toHaveBeenCalled();
});

it("rejects oversized frames before reading a body and cancels retries on stop", async () => {
  presence.configure(config);
  presence.setTrack("Song", "Artist");
  presence.sync(true, 0, 90000, 1);
  await vi.advanceTimersByTimeAsync(0);
  const header = Buffer.alloc(8);
  header.writeUInt32LE(1);
  header.writeUInt32LE(0xffffffff, 4);
  peer.push(header);
  await vi.advanceTimersByTimeAsync(1);
  expect(peer.destroyed).toBe(true);
  presence.clear();
  await vi.advanceTimersByTimeAsync(30000);
  expect(writes).toHaveLength(1);
  expect(mocks.connect).toHaveBeenCalledTimes(1);
});
