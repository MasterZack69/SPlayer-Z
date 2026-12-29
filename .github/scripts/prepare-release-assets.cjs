#!/usr/bin/env node
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const FORMATS = ["AppImage", "deb", "rpm", "pacman", "tar.gz"];
// Electron Builder varies the architecture suffix by package format.
const ARCH_NAMES = { x64: "{x64,amd64,x86_64}", arm64: "{arm64,aarch64}" };

/**
 * Stage the Linux packages from both build jobs and their optional blockmaps.
 * @param {string} srcDir - Downloaded artifact directories.
 * @param {string} outDir - Directory for GitHub Release uploads.
 * @param {string} version - Version verified against the release tag.
 */
const prepareReleaseAssets = (srcDir, outDir, version) => {
  fs.mkdirSync(outDir, { recursive: true });
  for (const [cpu, names] of Object.entries(ARCH_NAMES)) {
    for (const format of FORMATS) {
      const pattern = `*/splayer-z-${version}-${names}.${format}`;
      const [file, duplicate] = fs.globSync(pattern, { cwd: srcDir });
      if (!file) throw new Error(`Missing ${cpu} ${format} package for ${version}`);
      if (duplicate) throw new Error(`Duplicate release asset: ${file} and ${duplicate}`);
      const source = path.join(srcDir, file);
      const target = path.join(outDir, path.basename(file));
      fs.copyFileSync(source, target);
      if (fs.existsSync(`${source}.blockmap`))
        fs.copyFileSync(`${source}.blockmap`, `${target}.blockmap`);
    }
  }
};

if (require.main === module) {
  const [srcDir, outDir, version] = process.argv.slice(2);
  if (!srcDir || !outDir || !version) {
    console.error("Usage: node prepare-release-assets.cjs <artifactsDir> <outDir> <version>");
    process.exit(1);
  }
  prepareReleaseAssets(srcDir, outDir, version);
}

module.exports = { prepareReleaseAssets };
