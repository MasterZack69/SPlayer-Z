// @vitest-environment node
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { expect, it, vi } from "vitest";
import { DesktopVolume, matchExclusiveOutput } from "./desktopVolume";
import { volumePositionToGain } from "@shared/utils/volume";

const exec = promisify(execFile);
// Run only against an explicitly provisioned private test server.
it.skipIf(!process.env.SPLAYER_TEST_VOLUME_SOCKET)(
  "mirrors the desktop percentage, mute, and player writes on a real sink",
  async () => {
    expect(process.env.PULSE_SERVER).toBe("unix:" + process.env.SPLAYER_TEST_VOLUME_SOCKET);
    const run = (...args: string[]) => exec("pactl", args);
    const sink = (await run("get-default-sink")).stdout.trim();
    expect(sink).toBe("splayer_volume_test");
    const apply = vi.fn();
    const bridge = new DesktopVolume("exclusive:alsa:hw:CARD=test,DEV=0", apply);
    try {
      await run("set-sink-volume", sink, "23%");
      await bridge.start();
      expect(bridge.gain).toBe(volumePositionToGain(0.23));
      if (process.env.SPLAYER_TEST_WIREPLUMBER === "1")
        await exec("wpctl", ["set-volume", "@DEFAULT_AUDIO_SINK@", "0.47"]);
      else await run("set-sink-volume", sink, "47%");
      await vi.waitFor(() =>
        expect(apply).toHaveBeenCalledWith(volumePositionToGain(0.47), expect.any(Number), true),
      );
      const writes = [0.53, 0.65, 0.71].map((position) =>
        bridge.set(volumePositionToGain(position)),
      );
      expect(await Promise.all(writes)).toEqual([false, false, true]);
      expect((await run("get-sink-volume", sink)).stdout).toContain("71%");
      await run("set-sink-mute", sink, "1");
      await vi.waitFor(() =>
        expect(apply).toHaveBeenLastCalledWith(volumePositionToGain(0.71), 0, false),
      );
      await run("set-sink-mute", sink, "0");
      await vi.waitFor(() => expect(apply.mock.lastCall?.[1]).toBeCloseTo(0.71 ** 3, 4));
    } finally {
      bridge.stop();
    }
  },
);

it("matches the desktop PCM across multiple cards and devices", async () => {
  const devices = ["1,DEV=0", "2,DEV=0", "2,DEV=3"].map((pcm) => ({
    id: "exclusive:alsa:hw:CARD=" + pcm,
  }));
  expect(
    await matchExclusiveOutput(devices, { "api.alsa.pcm.card": "2", "api.alsa.pcm.device": "3" }),
  ).toBe(devices[2].id);
  expect(await matchExclusiveOutput(devices, { "alsa.card": "1", "alsa.device": "0" })).toBe(
    devices[0].id,
  );
  expect(await matchExclusiveOutput(devices, { "device.api": "bluez5" })).toBeUndefined();
  expect(
    await matchExclusiveOutput(devices, { "alsa.card": "2", "alsa.device": "1" }),
  ).toBeUndefined();
});
