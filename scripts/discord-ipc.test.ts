import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";

/**
 * Read a source relative to this test, independent of the working directory.
 * @param path - Repository-relative source path.
 * @returns File contents.
 */
const source = (path: string): string =>
  readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("Discord RPC uses local IPC and stays independent of native media controls", () => {
  assert.equal(existsSync(new URL("../native/media-ctrl/src/discord.rs", import.meta.url)), false);
  for (const path of [
    "native/media-ctrl/Cargo.toml",
    "native/media-ctrl/src/lib.rs",
    "native/media-ctrl/src/model.rs",
    "native/media-ctrl/index.d.ts",
    "electron/main/services/media.ts",
  ])
    assert.doesNotMatch(source(path), /discord|rich.presence/i, path);
  assert.match(source("electron/main/services/discord/ipc.ts"), /createConnection\(\{ path \}\)/);
  for (const file of ["ipc", "presence"]) {
    assert.doesNotMatch(
      source(`electron/main/services/discord/${file}.ts`),
      /node:(https?|tls|dns|dgram)|WebSocket|\bfetch\(|coverUrl|coverData|accessToken/,
    );
  }
  assert.doesNotMatch(source("Cargo.lock"), /name = "discord-rich-presence"/);
});

test("MPRIS controls, metadata, and artwork remain supported", () => {
  const native = source("native/media-ctrl/src/lib.rs");
  for (const api of [
    "initialize",
    "enable",
    "disable",
    "on_event",
    "set_metadata",
    "set_play_state",
    "set_timeline",
    "shutdown",
  ])
    assert.ok(native.includes(`pub fn ${api}(`), api);
  const linux = source("native/media-ctrl/src/sys_media/linux.rs");
  assert.match(linux, /payload\.cover_data/);
  assert.match(linux, /payload\.cover_url/);
  assert.match(linux, /\.artist\(payload\.artists\)/);
  assert.match(source("src/settings/categories/services.ts"), /systemMediaControls/);
  assert.match(source("src/settings/categories/services.ts"), /system\.media\.systemMediaControls/);
});
