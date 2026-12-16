import { existsSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { fixtureInventory } from "../../../../test/fixtures/architecture-charter/inventory-fixtures.js";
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

  it("runs the repo-local script from the target project", async () => {
    expect(existsSync(join(repoRoot, "scripts", "arch-inventory.ts"))).toBe(true);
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
  });

  it("fails closed when neither the script nor the cache exists", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-inventory-fallback-"));
    await writeFile(
      join(cwd, "package.json"),
      `${JSON.stringify({ name: "fixture-single-package", version: "0.0.0" })}\n`,
      "utf8",
    );

    const loaded = await loadInventory(cwd);
    expect(loaded.ok).toBe(false);
    if (loaded.ok) {
      throw new Error("expected a missing inventory artifact to fail closed");
    }
    const diagnostics = loaded.diagnostics.join("\n");
    expect(diagnostics).toContain("scripts/arch-inventory.ts");
    expect(diagnostics).toContain(".trailstep/arch/architecture-inventory.json");
    expect(diagnostics).toContain("fails closed");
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

  it("fails closed on a cached inventory whose manifest is marked unavailable", async () => {
    const base = fixtureInventory();
    const emptyManifestCache = await projectWith({
      ...base,
      manifest: { ...base.manifest, available: false, ranks: [] },
      analyzedRoots: [],
    });
    const emptyLoaded = await loadInventory(emptyManifestCache);
    expect(emptyLoaded.ok).toBe(false);
    if (emptyLoaded.ok) {
      throw new Error("expected an unavailable manifest cache to fail closed");
    }
    expect(emptyLoaded.diagnostics.join("\n")).toContain("unavailable");

    const degradedCache = await projectWith({
      ...base,
      manifest: { ...base.manifest, available: false },
    });
    const degradedLoaded = await loadInventory(degradedCache);
    expect(degradedLoaded.ok).toBe(false);
    if (degradedLoaded.ok) {
      throw new Error("expected a degraded manifest cache to fail closed");
    }
    expect(degradedLoaded.diagnostics.join("\n")).toContain("unavailable");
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
