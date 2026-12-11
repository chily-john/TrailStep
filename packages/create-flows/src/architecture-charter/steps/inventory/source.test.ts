import { existsSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { fixtureInventory } from "./fixtures.js";
import { INVENTORY_CACHE_PATH, loadInventory } from "./source.js";

const repoRoot = fileURLToPath(new URL("../../../../../..", import.meta.url));

async function projectWith(content: unknown): Promise<string> {
  const cwd = await mkdtemp(join(tmpdir(), "trailstep-inventory-source-"));
  const path = join(cwd, INVENTORY_CACHE_PATH);
  await mkdir(join(cwd, ".trailstep", "arch"), { recursive: true });
  await writeFile(path, typeof content === "string" ? content : JSON.stringify(content), "utf8");
  return cwd;
}

describe("inventory source", () => {
  it("reads a cached inventory and cites it", async () => {
    const cwd = await projectWith(fixtureInventory());
    const loaded = await loadInventory(cwd);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) {
      throw new Error(loaded.diagnostics.join("\n"));
    }
    expect(loaded.loaded.source).toBe("cache");
    expect(loaded.loaded.ref).toBe(INVENTORY_CACHE_PATH);
    expect(loaded.loaded.inventory.analyzedRoots).toEqual(["packages/core/src"]);
  });

  it.skipIf(!existsSync(join(repoRoot, "scripts", "arch-inventory.ts")))(
    "runs the repo-local script from the target project",
    async () => {
      const loaded = await loadInventory(repoRoot);
      expect(loaded.ok).toBe(true);
      if (!loaded.ok) {
        throw new Error(loaded.diagnostics.join("\n"));
      }
      expect(loaded.loaded.source).toBe("script");
      expect(loaded.loaded.ref).toBe("scripts/arch-inventory.ts");
      expect(loaded.loaded.inventory.analyzedRoots).toContain("packages/core/src");
      expect(loaded.loaded.inventory.rules.find((rule) => rule.id === "G7")).toMatchObject({
        owner: "knip",
      });
    },
  );

  it("falls back to discovered roots when neither the script nor the cache exists", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-inventory-fallback-"));
    await writeFile(
      join(cwd, "package.json"),
      `${JSON.stringify({ name: "fixture-single-package", version: "0.0.0" })}\n`,
      "utf8",
    );

    const loaded = await loadInventory(cwd);
    expect(loaded.ok).toBe(true);
    if (!loaded.ok) {
      throw new Error(loaded.diagnostics.join("\n"));
    }
    expect(loaded.loaded.source).toBe("fallback");
    expect(loaded.loaded.inventory.manifest.available).toBe(false);
    expect(loaded.loaded.inventory.packages.map((pkg) => pkg.name)).toEqual([
      "fixture-single-package",
    ]);
  });

  it("rejects a cache without analyzed roots", async () => {
    const cwd = await projectWith({ ...fixtureInventory(), analyzedRoots: [] });
    const loaded = await loadInventory(cwd);
    expect(loaded.ok).toBe(false);
    if (loaded.ok) {
      throw new Error("expected an empty analyzedRoots list to fail closed");
    }
    expect(loaded.diagnostics.join("\n")).toContain("analyzedRoots");
  });

  it("rejects invalid JSON instead of degrading to no coverage", async () => {
    const cwd = await projectWith("{ not json");
    const loaded = await loadInventory(cwd);
    expect(loaded.ok).toBe(false);
    if (loaded.ok) {
      throw new Error("expected invalid JSON to fail closed");
    }
    expect(loaded.diagnostics.join("\n")).toContain("not valid JSON");
  });
});
