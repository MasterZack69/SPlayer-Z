"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const test = require("node:test");
const { prepareReleaseAssets } = require("./prepare-release-assets.cjs");

/**
 * Create the package files as downloaded from the two Linux build jobs.
 * @param {import("node:test").TestContext} t - Test that owns the temporary directory.
 * @param {string} version - Version embedded in the package names.
 * @returns Paths and expected filenames for the release.
 */
const createFixture = (t, version) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "splayer-release-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const src = path.join(root, "artifacts");
  const out = path.join(root, "release-assets");
  const names = [];
  for (const [arch, suffixes] of Object.entries({
    x64: ["x86_64.AppImage", "amd64.deb", "x86_64.rpm", "x64.pacman", "x64.tar.gz"],
    arm64: ["arm64.AppImage", "arm64.deb", "aarch64.rpm", "aarch64.pacman", "arm64.tar.gz"],
  })) {
    const dir = path.join(src, `SPlayer-Z-Linux ${arch}`);
    fs.mkdirSync(dir, { recursive: true });
    for (const suffix of suffixes) {
      const name = `splayer-z-${version}-${suffix}`;
      fs.writeFileSync(path.join(dir, name), name);
      names.push(name);
    }
  }
  return { src, out, names };
};

for (const version of ["1.2.0", "1.3.0-beta.1", "1.4.0-alpha.1"]) {
  test(`stages both Linux builds for ${version} without update manifests`, (t) => {
    const { src, out, names } = createFixture(t, version);
    prepareReleaseAssets(src, out, version);
    assert.deepEqual(fs.readdirSync(out).sort(), names.sort());
  });
}

test("ignores all channel manifests and builder metadata while retaining package blockmaps", (t) => {
  const { src, out, names } = createFixture(t, "1.2.0");
  for (const [arch, suffix] of [
    ["x64", "linux"],
    ["arm64", "linux-arm64"],
  ]) {
    const dir = path.join(src, `SPlayer-Z-Linux ${arch}`);
    for (const channel of ["latest", "beta", "alpha", "nightly"]) {
      fs.writeFileSync(path.join(dir, `${channel}-${suffix}.yml`), "unused");
    }
    fs.writeFileSync(path.join(dir, "builder-debug.yml"), "unused");
    fs.writeFileSync(path.join(dir, "builder-effective-config.yaml"), "unused");
  }
  const blockmap = `${names[0]}.blockmap`;
  fs.writeFileSync(path.join(src, "SPlayer-Z-Linux x64", blockmap), "map");
  prepareReleaseAssets(src, out, "1.2.0");
  assert.deepEqual(fs.readdirSync(out).sort(), [...names, blockmap].sort());
});

test("rejects a missing package or a package from another version", (t) => {
  const { src, out } = createFixture(t, "1.2.0");
  const dir = path.join(src, "SPlayer-Z-Linux arm64");
  fs.renameSync(
    path.join(dir, "splayer-z-1.2.0-arm64.deb"),
    path.join(dir, "splayer-z-1.1.0-arm64.deb"),
  );
  assert.throws(() => prepareReleaseAssets(src, out, "1.2.0"), /Missing arm64 deb/);
});

test("rejects duplicate packages across build jobs", (t) => {
  const { src, out, names } = createFixture(t, "1.2.0");
  fs.writeFileSync(path.join(src, "SPlayer-Z-Linux arm64", names[0]), "duplicate");
  assert.throws(() => prepareReleaseAssets(src, out, "1.2.0"), /Duplicate release asset/);
});
