import { describe, expect, it } from "vitest";
import { defaultSystemConfig } from "@shared/defaults/settings";
import type { SystemConfig } from "@shared/types/settings";
import { migrations } from "./migrations";

/**
 * Run all store migrations in order against a cloned config fixture.
 * @param raw - Input config snapshot with potential legacy keys.
 * @returns Migrated config object.
 */
const runMigrations = (raw: Record<string, unknown>): SystemConfig => {
  const config = structuredClone(defaultSystemConfig) as SystemConfig & {
    localLyric: Record<string, unknown>;
  };
  Object.assign(config.localLyric, raw);
  for (const migration of migrations) {
    migration.migrate(config);
  }
  return config;
};

describe("store migrations", () => {
  it("migrates legacy repoDir and enableLocalTTMLOverride to localLyric v1 fields", () => {
    const migrated = runMigrations({
      repoDir: "/music/ttml",
      enableLocalTTMLOverride: true,
    });
    expect(migrated.localLyric).toEqual({
      enableLocalLyricOverride: true,
      repoDirs: ["/music/ttml"],
    });
  });

  it("preserves non-empty repoDirs when cleaning up legacy keys", () => {
    const migrated = runMigrations({
      repoDir: "/old",
      repoDirs: ["/new"],
      enableLocalTTMLOverride: false,
      enableLocalLyricOverride: true,
    });
    expect(migrated.localLyric).toEqual({
      enableLocalLyricOverride: true,
      repoDirs: ["/new"],
    });
  });
});
