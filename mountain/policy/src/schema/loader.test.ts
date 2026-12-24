import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ARCH_MANIFEST_FILE,
  archManifestPath,
  DEFAULT_BUDGETS,
  DEFAULT_DOC_URI,
  DEFAULT_RULE_PACK,
  DEFAULT_TREE_CONVENTIONS,
  loadArchRegistry,
  MANIFEST_SCHEMA_VERSION,
  MOUNTAIN_CONFIG_DIRECTORY,
  resolveArchProjectLocation,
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
    const root = tempProject({ schemaVersion: 1, trees: [], marker: "consumer-data" });
    expect(archManifestPath(root)).toBe(join(root, ".mountain", "arch.manifest.json"));
    const loaded = loadArchRegistry(root);
    expect((loaded as unknown as { marker: string }).marker).toBe("consumer-data");
    expect(Object.isFrozen(loaded)).toBe(true);
  });

  it("requires a supported schemaVersion and fails closed on missing or unsupported values", () => {
    const missing = tempProject({ trees: [] });
    expect(() => loadArchRegistry(missing)).toThrow(/schemaVersion is required/);

    const unsupported = tempProject({ schemaVersion: 2, trees: [] });
    expect(() => loadArchRegistry(unsupported)).toThrow(
      /schemaVersion 2 is not supported; supported schemaVersion values: 1/,
    );

    const supported = tempProject({ schemaVersion: 1, trees: [] });
    expect(loadArchRegistry(supported).schemaVersion).toBe(MANIFEST_SCHEMA_VERSION);
  });

  it("applies neutral minimal-profile defaults to omitted manifest fields", () => {
    const root = tempProject({
      schemaVersion: 1,
      trees: [{ id: "site", root: "." }],
    });
    const loaded = loadArchRegistry(root);
    expect(loaded.schemaVersion).toBe(1);
    expect(loaded.treeLayers).toEqual(["default"]);
    expect(loaded.docUri).toBe(DEFAULT_DOC_URI);
    expect(loaded.conventions).toEqual(DEFAULT_TREE_CONVENTIONS);
    expect(loaded.budgets).toEqual(DEFAULT_BUDGETS);
    expect(loaded.rules).toEqual(DEFAULT_RULE_PACK);
    expect(loaded.ruleOrder).toEqual(Object.keys(DEFAULT_RULE_PACK));
    expect(loaded.ranks).toEqual([]);
    expect(loaded.unrankedGroups).toEqual([]);
    expect(loaded.concepts).toEqual([]);
    expect(loaded.facts).toEqual([]);
    expect(loaded.ruleHomes).toEqual([]);
    expect(loaded.exemptions).toEqual([]);
    expect(loaded.coverageExemptions).toEqual([]);
    expect(loaded.sourceOutOfScope).toEqual([]);
    expect(loaded.trees[0]).toMatchObject({
      id: "site",
      root: ".",
      layer: "default",
      gate: "block",
      ranks: [],
      unrankedGroups: [],
      typeOnlyFamilies: [],
      contractFamilyRoots: [],
      conventions: DEFAULT_TREE_CONVENTIONS,
    });
    expect(loaded.trees[0]?.concepts).toBeUndefined();
    expect(loaded.trees[0]?.facts).toBeUndefined();
    expect(loaded.trees[0]?.ruleHomes).toBeUndefined();
  });

  it("supports a custom config directory and manifest filename", () => {
    const root = mkdtempSync(join(tmpdir(), "arch-policy-custom-"));
    roots.push(root);
    mkdirSync(join(root, "config"), { recursive: true });
    writeFileSync(
      join(root, "config", "custom.json"),
      JSON.stringify({ schemaVersion: 1, ok: true }),
      "utf8",
    );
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

  it("discovers the project root by walking up from a nested cwd", () => {
    const root = tempProject({ marker: "nested" });
    const nested = join(root, "src", "feature", "nested");
    mkdirSync(nested, { recursive: true });
    const located = resolveArchProjectLocation(nested);
    expect(located.root).toBe(root);
    expect(located.manifestPath).toBe(join(root, ".mountain", "arch.manifest.json"));
  });

  it("fails loudly with every searched path when no manifest exists", () => {
    const empty = mkdtempSync(join(tmpdir(), "arch-policy-search-"));
    roots.push(empty);
    const nested = join(empty, "a", "b");
    mkdirSync(nested, { recursive: true });
    expect(() => resolveArchProjectLocation(nested)).toThrow(
      new RegExp(
        `searched: .*${join(nested, ".mountain", "arch.manifest.json").replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")}`,
      ),
    );
  });

  it("resolves explicit root, config-dir and manifest overrides", () => {
    const root = mkdtempSync(join(tmpdir(), "arch-policy-overrides-"));
    roots.push(root);
    const customDir = join(root, "config");
    mkdirSync(customDir, { recursive: true });
    const manifest = join(customDir, "custom.json");
    writeFileSync(manifest, JSON.stringify({ schemaVersion: 1, ok: true }), "utf8");

    expect(resolveArchProjectLocation("/", { root })).toEqual({
      root,
      manifestPath: join(root, ".mountain", "arch.manifest.json"),
    });
    expect(
      resolveArchProjectLocation(nestedUnder(root), {
        configDirectory: "config",
        fileName: "custom.json",
      }),
    ).toEqual({ root, manifestPath: manifest });
    expect(
      resolveArchProjectLocation("/", {
        configDirectory: "config",
        manifestPath: manifest,
      }),
    ).toEqual({ root, manifestPath: manifest });
    expect(
      resolveArchProjectLocation(root, {
        configDirectory: "config",
        manifestPath: join("config", "custom.json"),
      }),
    ).toEqual({ root, manifestPath: manifest });
  });

  it("resolves a relative manifest path against an explicit root, not the invocation start", () => {
    const root = mkdtempSync(join(tmpdir(), "arch-policy-relative-manifest-"));
    roots.push(root);
    mkdirSync(join(root, "config"), { recursive: true });
    const manifest = join(root, "config", "custom.json");
    writeFileSync(manifest, JSON.stringify({ schemaVersion: 1, ok: true }), "utf8");
    const outside = mkdtempSync(join(tmpdir(), "arch-policy-invocation-"));
    roots.push(outside);
    const start = nestedUnder(outside);
    expect(
      resolveArchProjectLocation(start, {
        root,
        configDirectory: "config",
        manifestPath: join("config", "custom.json"),
      }),
    ).toEqual({ root, manifestPath: manifest });
  });

  it("prefers an explicit root when it accompanies an explicit manifest", () => {
    const root = mkdtempSync(join(tmpdir(), "arch-policy-root-override-"));
    roots.push(root);
    const external = mkdtempSync(join(tmpdir(), "arch-policy-external-"));
    roots.push(external);
    const manifest = join(external, "elsewhere", "alt.json");
    mkdirSync(join(external, "elsewhere"), { recursive: true });
    writeFileSync(manifest, JSON.stringify({ schemaVersion: 1, ok: true }), "utf8");
    expect(resolveArchProjectLocation("/", { root, manifestPath: manifest })).toEqual({
      root,
      manifestPath: manifest,
    });
  });
});

function nestedUnder(root: string): string {
  const nested = join(root, "nested", "dir");
  mkdirSync(nested, { recursive: true });
  return nested;
}
