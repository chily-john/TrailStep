import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ARCH_MANIFEST_FILE,
  archManifestPath,
  loadArchRegistry,
  MOUNTAIN_CONFIG_DIRECTORY,
} from "../index.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function tempProject(manifest: unknown): string {
  const root = mkdtempSync(join(tmpdir(), "arch-policy-loader-"));
  roots.push(root);
  const dir = join(root, MOUNTAIN_CONFIG_DIRECTORY);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, ARCH_MANIFEST_FILE), JSON.stringify(manifest), "utf8");
  return root;
}

describe("consumer manifest loader", () => {
  it("reads .mountain/arch.manifest.json from any project root", () => {
    const root = tempProject({ trees: [], marker: "consumer-data" });
    expect(archManifestPath(root)).toBe(join(root, ".mountain", "arch.manifest.json"));
    const loaded = loadArchRegistry(root);
    expect((loaded as unknown as { marker: string }).marker).toBe("consumer-data");
    expect(Object.isFrozen(loaded)).toBe(true);
  });

  it("supports a custom config directory and manifest filename", () => {
    const root = mkdtempSync(join(tmpdir(), "arch-policy-custom-"));
    roots.push(root);
    mkdirSync(join(root, "config"), { recursive: true });
    writeFileSync(join(root, "config", "custom.json"), JSON.stringify({ ok: true }), "utf8");
    const loaded = loadArchRegistry(root, {
      configDirectory: "config",
      fileName: "custom.json",
    });
    expect((loaded as unknown as { ok: boolean }).ok).toBe(true);
    expect(archManifestPath(root, { configDirectory: "config", fileName: "custom.json" })).toBe(
      join(root, "config", "custom.json"),
    );
  });

  it("fails loudly when the manifest is missing or malformed", () => {
    const empty = mkdtempSync(join(tmpdir(), "arch-policy-empty-"));
    roots.push(empty);
    expect(() => loadArchRegistry(empty)).toThrow(/architecture manifest not found/);

    const bad = tempProject(null);
    writeFileSync(join(bad, ".mountain", "arch.manifest.json"), "{not-json", "utf8");
    expect(() => loadArchRegistry(bad)).toThrow(/not valid JSON/);
  });
});
