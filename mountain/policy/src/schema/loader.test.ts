import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  ARCH_MANIFEST_FILE,
  archManifestPath,
  assertManifestValid,
  DEFAULT_BUDGETS,
  DEFAULT_DOC_URI,
  DEFAULT_RULE_PACK,
  DEFAULT_TREE_CONVENTIONS,
  loadArchRegistry,
  MANIFEST_SCHEMA_VERSION,
  ManifestError,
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

  it("throws structured ManifestError codes and details while preserving messages", () => {
    const empty = mkdtempSync(join(tmpdir(), "arch-policy-structured-"));
    roots.push(empty);
    let missingError: unknown;
    try {
      loadArchRegistry(empty);
    } catch (error) {
      missingError = error;
    }
    expect(missingError).toBeInstanceOf(ManifestError);
    const missing = missingError as ManifestError;
    expect(missing.code).toBe("manifest-not-found");
    expect(missing.message).toContain("architecture manifest not found at");
    expect(missing.message).toContain(join(empty, ".mountain", "arch.manifest.json"));
    expect(missing.details).toMatchObject({
      manifestPath: join(empty, ".mountain", "arch.manifest.json"),
      searchedPaths: [join(empty, ".mountain", "arch.manifest.json")],
    });

    const notJson = tempProject({ schemaVersion: 1 });
    writeFileSync(join(notJson, ".mountain", "arch.manifest.json"), "{not-json", "utf8");
    let jsonError: unknown;
    try {
      loadArchRegistry(notJson);
    } catch (error) {
      jsonError = error;
    }
    expect(jsonError).toBeInstanceOf(ManifestError);
    expect((jsonError as ManifestError).code).toBe("manifest-invalid-json");
    expect((jsonError as ManifestError).message).toMatch(/not valid JSON/);
    expect((jsonError as ManifestError).details).toMatchObject({
      manifestPath: join(notJson, ".mountain", "arch.manifest.json"),
    });

    const nonObject = tempProject(null);
    let shapeError: unknown;
    try {
      loadArchRegistry(nonObject);
    } catch (error) {
      shapeError = error;
    }
    expect(shapeError).toBeInstanceOf(ManifestError);
    expect((shapeError as ManifestError).code).toBe("manifest-invalid");
    expect((shapeError as ManifestError).message).toContain("must be a JSON object");
    expect((shapeError as ManifestError).details).toMatchObject({
      manifestPath: join(nonObject, ".mountain", "arch.manifest.json"),
    });

    for (const [manifest, problemCode] of [
      [{ trees: [] }, "manifest-version-missing"],
      [{ schemaVersion: 2, trees: [] }, "manifest-version-unsupported"],
    ] as const) {
      const root = tempProject(manifest);
      let versionError: unknown;
      try {
        loadArchRegistry(root);
      } catch (error) {
        versionError = error;
      }
      expect(versionError).toBeInstanceOf(ManifestError);
      const structured = versionError as ManifestError;
      expect(structured.code).toBe("manifest-validation-failed");
      expect(structured.message).toContain("is invalid:");
      expect(structured.details).toMatchObject({
        manifestPath: join(root, ".mountain", "arch.manifest.json"),
        problems: [expect.objectContaining({ code: problemCode })],
      });
    }
  });

  it("throws structured manifest-validation-failed details from assertManifestValid", () => {
    const root = tempProject({ schemaVersion: 1, ranks: null, trees: [] });
    const loaded = loadArchRegistry(root);
    let error: unknown;
    try {
      assertManifestValid(loaded, root);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ManifestError);
    const structured = error as ManifestError;
    expect(structured.code).toBe("manifest-validation-failed");
    expect(structured.message).toContain(`Architecture manifest is invalid`);
    expect(structured.message).toContain(`against ${root}`);
    expect(structured.details).toMatchObject({
      root,
      problems: expect.arrayContaining([
        expect.objectContaining({ code: "manifest-field-invalid" }),
      ]),
    });
  });

  it("throws structured manifest-not-found details from resolveArchProjectLocation", () => {
    const empty = mkdtempSync(join(tmpdir(), "arch-policy-location-"));
    roots.push(empty);
    const nested = join(empty, "a", "b");
    mkdirSync(nested, { recursive: true });
    let error: unknown;
    try {
      resolveArchProjectLocation(nested);
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ManifestError);
    const structured = error as ManifestError;
    expect(structured.code).toBe("manifest-not-found");
    expect(structured.message).toContain("architecture manifest not found walking up");
    expect(structured.details).toMatchObject({
      origin: nested,
      searchedPaths: expect.arrayContaining([
        join(nested, ".mountain", "arch.manifest.json"),
        join(empty, ".mountain", "arch.manifest.json"),
      ]),
    });
    expect(structured.details).not.toHaveProperty("manifestPath");
  });
});

function nestedUnder(root: string): string {
  const nested = join(root, "nested", "dir");
  mkdirSync(nested, { recursive: true });
  return nested;
}
