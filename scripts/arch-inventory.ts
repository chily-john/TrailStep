// biome-ignore-all lint/style/noExcessiveLinesPerFile: one dependency-free pre-install entry point owns repository discovery and the full inventory.
/**
 * Deterministic repository inventory for the architecture-charter workflow
 * (V1.5 coverage contract).
 *
 * This script is repo-local on purpose: it may import the private
 * `mountains/arch` manifest, while the published `@mountains/flows`
 * package must not. The workflow runs this script when the target project
 * contains it and otherwise reads a cached copy written by:
 *
 *   node scripts/arch-inventory.ts > .trailstep/arch/architecture-inventory.json
 *
 * Output rules:
 * - Everything is sorted; no timestamps, no host paths, no git state.
 * - The same tree must produce byte-identical JSON.
 * - Missing optional sources are reported as `present: false`; they are not an
 *   error. Only the manifest and the recomputed analyzed roots are required,
 *   and the workflow fails closed when either is unavailable.
 *
 * The inventory is a denominator, not a repository audit: it enumerates the
 * workspace/package/source roots, manifest groups/ranks, rule IDs, durable
 * artifacts, doc anchors and wiring surfaces a charter must account for. It
 * never records what the code means.
 */

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

import type {
  DiscoveredProjectRoots,
  UnavailableRoot,
  WorkspacePackage,
} from "../mountains/arch/src/repo/root.js";

// The workspace reader lives in the architecture-tooling package because it is
// consumed by both the gates and the pre-install scripts. The script loads it
// through one computed URL (the documented pre-install boundary seam) instead
// of a relative import, which the pre-install guard forbids.
const workspaceModule = (await import(
  new URL("../mountains/arch/src/repo/root.ts", import.meta.url).href
)) as {
  readonly discoverProjectRoots: (root: string) => DiscoveredProjectRoots;
  readonly workspacePackagePathForName: (root: string, packageName: string) => string | undefined;
};

export type {
  DiscoveredProjectRoots,
  UnavailableRoot,
  WorkspacePackage,
} from "../mountains/arch/src/repo/root.js";

interface ManifestGroup {
  readonly name: string;
  readonly root: string;
  readonly targetGroup: string;
}

interface ManifestForbiddenPeer {
  readonly from: string;
  readonly to: string;
}

interface ManifestRank {
  readonly rank: number;
  readonly docGroups: readonly string[];
  readonly forbiddenPeers: readonly ManifestForbiddenPeer[];
  readonly groups: readonly ManifestGroup[];
}

interface ManifestUnrankedGroup {
  readonly name: string;
  readonly root: string;
  readonly targetGroup: string;
  readonly allowedImportRanks?: readonly number[];
}

interface ManifestRuleSpec {
  readonly severity: "strict" | "report" | "review";
  readonly anchor: string;
  readonly fix: string;
  readonly owner?: "biome";
  readonly notes?: string;
}

interface ManifestFact {
  readonly name: string;
  readonly artifact: string;
  readonly writers: readonly string[];
  readonly readers: readonly string[];
  readonly note?: string;
}

interface ManifestRuleHome {
  readonly rule: string;
  readonly home: string;
  readonly note?: string;
}

interface ArchManifest {
  readonly ranks: readonly ManifestRank[];
  readonly facts?: readonly ManifestFact[];
  readonly ruleHomes?: readonly ManifestRuleHome[];
  readonly unrankedGroups: readonly ManifestUnrankedGroup[];
  readonly typeOnlyFamilies: readonly string[];
  readonly ruleOrder: readonly string[];
  readonly rules: Readonly<Record<string, ManifestRuleSpec>>;
  readonly docUri: string;
  readonly budgets: Readonly<Record<string, unknown>>;
  /**
   * The multi-tree registry, when the project declares one. A pre-tree
   * manifest has only the top-level body, so it stays supported.
   */
  readonly trees?: readonly ManifestTree[];
}

/** One tree body: the groups whose roots recompute the analyzed source roots. */
interface ManifestTree {
  readonly ranks: readonly ManifestRank[];
  readonly unrankedGroups: readonly ManifestUnrankedGroup[];
}

/** One workspace package, re-exported as the inventory's package contract. */
export type InventoryPackage = WorkspacePackage;

interface InventoryManifestGroup {
  readonly name: string;
  readonly root: string;
  readonly targetGroup: string;
}

interface InventoryManifestRank {
  readonly rank: number;
  readonly docGroups: readonly string[];
  readonly forbiddenPeers: readonly ManifestForbiddenPeer[];
  readonly groups: readonly InventoryManifestGroup[];
}

export interface InventoryRule {
  readonly id: string;
  readonly severity: "strict" | "report" | "review" | "doc";
  readonly owner: string;
  readonly implemented: boolean;
  readonly source: "manifest" | "delegated" | "doc";
  readonly anchor?: string;
}

export interface InventoryDurableArtifact {
  readonly name: string;
  readonly source: string;
}

export interface InventoryFact {
  readonly name: string;
  readonly artifact: string;
  readonly writers: readonly string[];
  readonly readers: readonly string[];
  readonly note?: string;
}

export interface InventoryRuleHome {
  readonly rule: string;
  readonly home: string;
  readonly note?: string;
}

/**
 * A root that was declared or matched but could not be enumerated or read.
 * Each gap becomes an unchecked coverage cell instead of disappearing from
 * the denominator.
 */
export type InventoryUnavailableRoot = UnavailableRoot;

export interface ArchitectureInventory {
  readonly schemaVersion: 1;
  readonly packages: readonly InventoryPackage[];
  /**
   * Top-level source roots discovered in a project that is not package-shaped
   * (for example `src/`, `app/`, `cmd/`, `lib/`, `services/<name>`). They are
   * roots, not packages: each one gets its own unchecked coverage cell.
   */
  readonly sourceRoots?: readonly string[];
  /**
   * Declared or matched roots the inventory could not enumerate: an
   * unsupported deep glob, a workspace member without a package manifest, or
   * a member whose manifest cannot be parsed. They are coverage cells, never
   * silent omissions.
   */
  readonly unavailableRoots?: readonly InventoryUnavailableRoot[];
  readonly manifest: {
    readonly docUri: string;
    /** False when the generic fallback could not read a TrailStep manifest. */
    readonly available?: boolean;
    readonly ranks: readonly InventoryManifestRank[];
    readonly unrankedGroups: readonly InventoryManifestGroup[];
    readonly typeOnlyFamilies: readonly string[];
  };
  readonly rules: readonly InventoryRule[];
  readonly docRules: readonly string[];
  readonly scorecard: {
    readonly present: boolean;
    readonly path: string;
    readonly schemaVersion?: number;
    readonly files?: Readonly<Record<string, number>>;
    readonly edges?: Readonly<Record<string, unknown>>;
    readonly resolutionErrors?: number;
    readonly rules?: Readonly<Record<string, unknown>>;
    readonly metrics?: Readonly<Record<string, unknown>>;
  };
  readonly analyzedRoots: readonly string[];
  readonly analyzedPackages: readonly string[];
  /** Charter P3-D: declared durable facts (absent on pre-P3-D inventories). */
  readonly facts?: readonly InventoryFact[];
  /** Charter P3-D: declared cross-cutting rule homes (absent on pre-P3-D inventories). */
  readonly ruleHomes?: readonly InventoryRuleHome[];
  readonly durableArtifacts: readonly InventoryDurableArtifact[];
  readonly docAnchors: readonly string[];
  readonly wiring: {
    readonly ci: { readonly present: boolean; readonly path: string; readonly archCheck: boolean };
    readonly knip: {
      readonly present: boolean;
      readonly path: string;
      readonly wired: boolean;
      /** DevDependency availability; telemetry, not an execution signal. */
      readonly installed?: boolean;
    };
    readonly eventsContract: { readonly present: boolean; readonly path: string };
  };
}

const EVENTS_CONTRACT_PATH = "engine/core/src/contracts/events/events.types.ts";
const SCORECARD_PATH = ".trailstep/arch/architecture-scorecard.json";
const KNIP_PATHS = ["knip.jsonc", "knip.json", "knip.ts", "knip.js"] as const;
const CI_PATH = ".github/workflows/ci.yml";

const RULE_FAMILIES = [
  { prefix: "P", from: 1, to: 9 },
  { prefix: "G", from: 1, to: 8 },
  { prefix: "S", from: 1, to: 9 },
  { prefix: "V", from: 1, to: 8 },
  { prefix: "N", from: 1, to: 5 },
  { prefix: "D", from: 1, to: 5 },
  { prefix: "M", from: 1, to: 8 },
  { prefix: "X", from: 1, to: 4 },
  { prefix: "T", from: 1, to: 5 },
  { prefix: "C", from: 1, to: 5 },
] as const;

/**
 * The canonical doc's rule vocabulary, in one place.
 *
 * This is deliberately hard-coded while `codebase-architecture.md` is prose.
 * `mountains/arch/src/repo/arch-inventory.test.ts` compares this constant with a
 * committed fixture and with the expected per-family counts, so adding a doc
 * rule fails loudly instead of silently shrinking the coverage denominator.
 *
 * TODO(phase-3): replace with the canonical doc's machine-readable rule index
 * when it exists.
 */
export const DOC_VOCABULARY = {
  ruleFamilies: RULE_FAMILIES,
  ruleIds: RULE_FAMILIES.flatMap((family) => range(family.prefix, family.from, family.to)),
  expectedCounts: {
    P: 9,
    G: 8,
    S: 9,
    V: 8,
    N: 5,
    D: 5,
    M: 8,
    X: 4,
    T: 5,
    C: 5,
    total: 66,
  },
  anchors: {
    /** The design-time anchors a brownfield charter must account for (contract §5.3). */
    doc: ["§1.2", "§2.2", "§8.1", "§9", "§11.2 C-4", "§13"],
    /** The same anchors named by discovery's source-coverage guidance. */
    discovery: ["§1.2", "§2.2", "§8.1", "§9", "§11.2 C-4", "§13"],
  },
} as const;

function range(prefix: string, from: number, to: number): readonly string[] {
  const ids: string[] = [];
  for (let value = from; value <= to; value += 1) {
    ids.push(`${prefix}-${value}`);
  }
  return ids;
}

/** `G-7` and `G7` name the same scorecard rule; everything else keeps its dash. */
function canonicalRuleId(id: string): string {
  return /^G-\d+$/u.test(id) ? id.replace("-", "") : id;
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8")) as unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Delegates to the single workspace-layout reader. */
export const discoverProjectRoots = workspaceModule.discoverProjectRoots;

/** The script's exported callable surface: the one contract consumers cast to. */
export interface ArchInventoryApi {
  readonly DOC_VOCABULARY: typeof DOC_VOCABULARY;
  readonly buildInventory: (root: string) => Promise<ArchitectureInventory>;
  readonly discoverProjectRoots: (root: string) => DiscoveredProjectRoots;
  readonly readWiring: (root: string) => ArchitectureInventory["wiring"];
}

function computeAnalyzedRoots(manifest: ArchManifest): readonly string[] {
  const roots = new Set<string>();
  // A multi-tree registry recomputes from every tree; a pre-tree manifest
  // (only the top-level core body) keeps the original single-body reading.
  for (const body of manifest.trees ?? [manifest]) {
    for (const layer of body.ranks) {
      for (const group of layer.groups) {
        const root = analyzedRootForGroup(group.root);
        if (root !== null) {
          roots.add(root);
        }
      }
    }
    for (const group of body.unrankedGroups) {
      const root = analyzedRootForGroup(group.root);
      if (root !== null) {
        roots.add(root);
      }
    }
  }
  return [...roots].sort();
}

/**
 * The package source root the analyzer's tsconfig covers, derived from a
 * manifest group root (`packages/<name>/src/<capability>` ->
 * `packages/<name>/src`, `mountains/arch/src` -> `mountains/arch/src`). This is
 * recomputed from the manifest, never read from the scorecard.
 */
function analyzedRootForGroup(groupRoot: string): string | null {
  const parts = groupRoot.split("/");
  const srcIndex = parts.indexOf("src");
  if (srcIndex !== -1) {
    return parts.slice(0, srcIndex + 1).join("/");
  }
  // A group rooted directly under a package still tells us the package.
  const packagesIndex = parts.indexOf("packages");
  if (packagesIndex === -1) {
    return null;
  }
  return parts.slice(0, packagesIndex + 2).join("/");
}

function computeAnalyzedPackages(
  packages: readonly InventoryPackage[],
  analyzedRoots: readonly string[],
): readonly string[] {
  return packages
    .filter((pkg) =>
      analyzedRoots.some((root) => root === pkg.path || root.startsWith(`${pkg.path}/`)),
    )
    .map((pkg) => pkg.name)
    .sort();
}

function buildRules(manifest: ArchManifest): readonly InventoryRule[] {
  const rules = new Map<string, InventoryRule>();

  for (const id of manifest.ruleOrder) {
    const spec = manifest.rules[id];
    if (spec === undefined) {
      continue;
    }
    rules.set(id, {
      id,
      severity: spec.severity,
      owner: spec.owner ?? "checker",
      implemented: spec.severity !== "review",
      source: "manifest",
      anchor: spec.anchor,
    });
  }

  // The manifest deliberately omits G7 ("knip owns dead exports"), and the
  // doc defines it. The inventory must surface that absence, not inherit it.
  rules.set("G7", {
    id: "G7",
    severity: "strict",
    owner: "knip",
    implemented: false,
    source: "delegated",
    anchor: "G7 | Unbacked public exports",
  });

  for (const docId of DOC_VOCABULARY.ruleIds) {
    const id = canonicalRuleId(docId);
    if (rules.has(id)) {
      continue;
    }
    rules.set(id, {
      id,
      severity: "doc",
      owner: "doc",
      implemented: false,
      source: "doc",
    });
  }

  return [...rules.values()].sort((left, right) => left.id.localeCompare(right.id));
}

function readScorecard(root: string): ArchitectureInventory["scorecard"] {
  const path = join(root, SCORECARD_PATH);
  if (!existsSync(path)) {
    return { present: false, path: SCORECARD_PATH };
  }

  let value: unknown;
  try {
    value = readJson(path);
  } catch {
    return { present: false, path: SCORECARD_PATH };
  }
  if (!isRecord(value)) {
    return { present: false, path: SCORECARD_PATH };
  }

  return {
    present: true,
    path: SCORECARD_PATH,
    ...(typeof value.schemaVersion === "number" ? { schemaVersion: value.schemaVersion } : {}),
    ...(isRecord(value.files) ? { files: value.files as Record<string, number> } : {}),
    ...(isRecord(value.edges) ? { edges: value.edges } : {}),
    ...(typeof value.resolutionErrors === "number"
      ? { resolutionErrors: value.resolutionErrors }
      : {}),
    ...(isRecord(value.rules) ? { rules: value.rules } : {}),
    ...(isRecord(value.metrics) ? { metrics: value.metrics } : {}),
  };
}

function firstExisting(root: string, paths: readonly string[]): string | undefined {
  return paths.find((path) => existsSync(join(root, path)));
}

function knipSignals(root: string): {
  readonly configPath: string | undefined;
  readonly installed: boolean;
  readonly wired: boolean;
} {
  let scriptSignal = false;
  let installed = false;
  const packagePath = join(root, "package.json");
  if (existsSync(packagePath)) {
    try {
      const manifest = readJson(packagePath);
      if (isRecord(manifest)) {
        const scripts = manifest.scripts;
        if (isRecord(scripts)) {
          scriptSignal = Object.entries(scripts).some(([name, command]) => {
            if (/^knip(?::|$)/iu.test(name)) {
              return true;
            }
            return (
              typeof command === "string" &&
              /(?:^|\s)(?:pnpm\s+(?:exec\s+)?|npx\s+|node\s+)?knip(?:\s|$)/u.test(command)
            );
          });
        }
        for (const field of ["dependencies", "devDependencies"] as const) {
          const dependencies = manifest[field];
          if (isRecord(dependencies) && Object.hasOwn(dependencies, "knip")) {
            installed = true;
          }
        }
      }
    } catch {
      // A malformed package manifest contributes no wiring signal.
    }
  }

  const ciFile = join(root, CI_PATH);
  const ciSignal =
    existsSync(ciFile) &&
    /(?:^|\s)(?:pnpm\s+(?:exec\s+)?|npx\s+)?knip(?:\s|$)/mu.test(readFileSync(ciFile, "utf8"));

  const configPath = firstExisting(root, KNIP_PATHS);
  if (configPath === undefined) {
    return { configPath: undefined, installed, wired: false };
  }

  return {
    configPath,
    installed,
    // A devDependency is availability, not execution: G7 is delegated to
    // knip and is only enforced when a script or CI step invokes it.
    wired: scriptSignal || ciSignal,
  };
}

export function readWiring(root: string): ArchitectureInventory["wiring"] {
  const ciPath = join(root, CI_PATH);
  const ciSource = existsSync(ciPath) ? readFileSync(ciPath, "utf8") : undefined;
  const eventsPath = join(root, EVENTS_CONTRACT_PATH);
  const knip = knipSignals(root);

  return {
    ci: {
      present: ciSource !== undefined,
      path: CI_PATH,
      archCheck: ciSource?.includes("arch:check") ?? false,
    },
    knip: {
      present: knip.configPath !== undefined,
      path: knip.configPath ?? KNIP_PATHS[0],
      wired: knip.wired,
      installed: knip.installed,
    },
    eventsContract: { present: existsSync(eventsPath), path: EVENTS_CONTRACT_PATH },
  };
}

function loadManifest(root: string): ArchManifest {
  const packageRoot = workspaceModule.workspacePackagePathForName(root, "@trailstep/factory-arch");
  if (packageRoot === undefined) {
    throw new Error(
      `cannot read the target project's manifest module: workspace layout names no @trailstep/factory-arch package`,
    );
  }
  const manifestPath = join(root, packageRoot, "src", "arch", "manifest.ts");
  if (!existsSync(manifestPath)) {
    throw new Error(`cannot read the target project's manifest module at ${manifestPath}`);
  }
  const loaderUrl = new URL("../mountains/arch/typescript-loader.mjs", import.meta.url).href;
  const script = `const { manifest } = await import(${JSON.stringify(pathToFileURL(manifestPath).href)}); process.stdout.write(JSON.stringify(manifest));`;
  const result = spawnSync(
    process.execPath,
    ["--import", loaderUrl, "--input-type=module", "-e", script],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  if (result.error !== undefined) {
    throw new Error(
      `cannot load the target project's manifest from ${manifestPath}: ${result.error.message}`,
    );
  }
  if (result.status !== 0) {
    throw new Error(
      `cannot load the target project's manifest from ${manifestPath}: ${(result.stderr ?? "").trim() || `exit ${String(result.status)}`}`,
    );
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    throw new Error(
      `the target project's manifest module at ${manifestPath} did not report a parseable manifest`,
    );
  }
  if (!isRecord(parsed)) {
    throw new Error(`the target project's manifest module at ${manifestPath} reported no manifest`);
  }
  return parsed as unknown as ArchManifest;
}

export async function buildInventory(root: string): Promise<ArchitectureInventory> {
  const manifest = loadManifest(root);

  const discovered = discoverProjectRoots(root);
  const analyzedRoots = computeAnalyzedRoots(manifest);
  const facts = (manifest.facts ?? []).map((fact) => ({
    name: fact.name,
    artifact: fact.artifact,
    writers: [...fact.writers],
    readers: [...fact.readers],
    ...(fact.note === undefined ? {} : { note: fact.note }),
  }));
  const ruleHomes = (manifest.ruleHomes ?? []).map((home) => ({
    rule: home.rule,
    home: home.home,
    ...(home.note === undefined ? {} : { note: home.note }),
  }));

  return {
    schemaVersion: 1,
    packages: discovered.packages,
    sourceRoots: discovered.sourceRoots,
    unavailableRoots: discovered.unavailableRoots,
    manifest: {
      docUri: manifest.docUri,
      ranks: manifest.ranks.map((layer) => ({
        rank: layer.rank,
        docGroups: [...layer.docGroups],
        forbiddenPeers: layer.forbiddenPeers.map((peer) => ({ from: peer.from, to: peer.to })),
        groups: layer.groups.map((group) => ({
          name: group.name,
          root: group.root,
          targetGroup: group.targetGroup,
        })),
      })),
      unrankedGroups: manifest.unrankedGroups.map((group) => ({
        name: group.name,
        root: group.root,
        targetGroup: group.targetGroup,
      })),
      typeOnlyFamilies: [...manifest.typeOnlyFamilies],
    },
    rules: buildRules(manifest),
    docRules: [...new Set(DOC_VOCABULARY.ruleIds.map(canonicalRuleId))].sort(),
    scorecard: readScorecard(root),
    analyzedRoots,
    analyzedPackages: computeAnalyzedPackages(discovered.packages, analyzedRoots),
    facts,
    ruleHomes,
    durableArtifacts:
      facts.length === 0
        ? [{ name: "durable artifacts undeclared", source: "fallback" }]
        : facts.map((fact) => ({ name: fact.artifact, source: fact.name })),
    docAnchors: [...DOC_VOCABULARY.anchors.doc],
    wiring: readWiring(root),
  };
}

function isMainModule(): boolean {
  const entry = process.argv[1];
  return entry !== undefined && pathToFileURL(resolve(entry)).href === import.meta.url;
}

if (isMainModule()) {
  const root = resolve(process.cwd());
  if (process.argv.includes("--workspace-roots")) {
    const discovered = discoverProjectRoots(root);
    if (discovered.unavailableRoots.length > 0) {
      process.stderr.write(
        `workspace roots must be enumerable: ${JSON.stringify(discovered.unavailableRoots)}\n`,
      );
      process.exit(1);
    }
    const directories = discovered.packages
      .map((pkg) => pkg.path)
      .filter((path) => path !== ".")
      .sort();
    for (const directory of directories) {
      process.stdout.write(`${directory}\n`);
    }
  } else {
    const inventory = await buildInventory(root);
    process.stdout.write(`${JSON.stringify(inventory, null, 2)}\n`);
  }
}
