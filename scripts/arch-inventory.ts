// biome-ignore-all lint/style/noExcessiveLinesPerFile: one dependency-free pre-install entry point owns repository discovery and the full inventory.
/**
 * Deterministic repository inventory for the architecture-charter workflow
 * (V1.5 coverage contract).
 *
 * This script is repo-local on purpose: it may import the private
 * `factory/arch` manifest, while the published `@trailstep/create-flows`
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

import type { Dirent } from "node:fs";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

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

interface InventoryPackage {
  readonly name: string;
  readonly path: string;
  readonly private: boolean;
  readonly exports: readonly string[];
  readonly workspaceDependencies: readonly string[];
}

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

interface InventoryRule {
  readonly id: string;
  readonly severity: "strict" | "report" | "review" | "doc";
  readonly owner: string;
  readonly implemented: boolean;
  readonly source: "manifest" | "delegated" | "doc";
  readonly anchor?: string;
}

interface InventoryDurableArtifact {
  readonly name: string;
  readonly source: string;
}

interface InventoryFact {
  readonly name: string;
  readonly artifact: string;
  readonly writers: readonly string[];
  readonly readers: readonly string[];
  readonly note?: string;
}

interface InventoryRuleHome {
  readonly rule: string;
  readonly home: string;
  readonly note?: string;
}

/**
 * A root that was declared or matched but could not be enumerated or read.
 * Each gap becomes an unchecked coverage cell instead of disappearing from
 * the denominator.
 */
interface InventoryUnavailableRoot {
  readonly path: string;
  readonly reason: string;
}

interface ArchitectureInventory {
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

const EVENTS_CONTRACT_PATH = "packages/core/src/contracts/events/events.types.ts";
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
 * `factory/arch/src/repo/arch-inventory.test.ts` compares this constant with a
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

const SOURCE_ROOT_NAMES = ["src", "app", "cmd", "lib"] as const;
const CODE_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".go",
  ".rs",
  ".py",
  ".java",
  ".kt",
  ".cs",
  ".rb",
  ".php",
  ".swift",
  ".c",
  ".cc",
  ".cpp",
  ".h",
  ".hpp",
]);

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

/** Strips a YAML `#` comment without touching a `#` inside quotes. */
function stripYamlComment(line: string): string {
  let quote: "'" | '"' | undefined;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (quote !== undefined) {
      if (character === quote) {
        quote = undefined;
      }
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
    } else if (character === "#") {
      return line.slice(0, index);
    }
  }
  return line;
}

function unquote(value: string): string {
  const trimmed = value.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed;
}

/**
 * Workspace declarations from `pnpm-workspace.yaml` and the root
 * `package.json` (`workspaces` as an array or `{ packages: [] }`). Supporting
 * both keeps the script usable outside a pnpm-only repository.
 */
function readWorkspacePatterns(root: string): readonly string[] {
  const patterns: string[] = [];

  const pnpmPath = join(root, "pnpm-workspace.yaml");
  if (existsSync(pnpmPath)) {
    let insidePackages = false;
    let packagesIndent = 0;
    for (const rawLine of readFileSync(pnpmPath, "utf8").split(/\r?\n/u)) {
      const line = stripYamlComment(rawLine);
      const trimmed = line.trim();
      if (trimmed === "") {
        continue;
      }
      const indent = line.length - line.trimStart().length;
      if (!insidePackages) {
        if (/^packages:\s*$/u.test(trimmed)) {
          insidePackages = true;
          packagesIndent = indent;
        }
        continue;
      }
      if (indent <= packagesIndent && !trimmed.startsWith("-")) {
        insidePackages = false;
        continue;
      }
      const match = /^-\s*(.+)$/u.exec(trimmed);
      if (match?.[1] !== undefined) {
        patterns.push(unquote(match[1]));
      }
    }
  }

  const packagePath = join(root, "package.json");
  if (existsSync(packagePath)) {
    try {
      const manifest = readJson(packagePath);
      if (isRecord(manifest)) {
        const workspaces = manifest.workspaces;
        const entries = Array.isArray(workspaces)
          ? workspaces
          : isRecord(workspaces) && Array.isArray(workspaces.packages)
            ? workspaces.packages
            : [];
        for (const entry of entries) {
          if (typeof entry === "string") {
            patterns.push(entry);
          }
        }
      }
    } catch {
      // A malformed root manifest is not a workspace declaration.
    }
  }

  return [
    ...new Set(patterns.map((pattern) => pattern.trim()).filter((pattern) => pattern !== "")),
  ];
}

/**
 * Expands an exact directory or a single-level `dir/*` workspace glob.
 * Returns `null` for a deeper glob: the caller records an unchecked
 * source-unavailable root instead of silently expanding it to zero.
 */
function expandWorkspacePattern(root: string, pattern: string): readonly string[] | null {
  const normalized = pattern.trim().replace(/^\.\//u, "").replace(/\/+$/u, "");
  if (normalized === "" || normalized === ".") {
    return ["."];
  }
  if (!normalized.includes("*")) {
    return [normalized];
  }
  if (!normalized.endsWith("/*") || normalized.slice(0, -2).includes("*")) {
    return null;
  }
  const base = normalized.slice(0, -2);
  const directory = join(root, base);
  if (!existsSync(directory)) {
    return [];
  }
  return readdirSync(directory, { withFileTypes: true })
    .filter(
      (entry) =>
        entry.isDirectory() && !entry.name.startsWith(".") && entry.name !== "node_modules",
    )
    .map((entry) => `${base}/${entry.name}`)
    .sort();
}

/** Depth-limited source scan; enough to tell a code root from an empty folder. */
function hasSourceCode(directory: string, depth = 0): boolean {
  if (depth > 5 || !existsSync(directory)) {
    return false;
  }
  let entries: Dirent[];
  try {
    entries = readdirSync(directory, { withFileTypes: true });
  } catch {
    return false;
  }
  for (const entry of entries) {
    if (entry.isFile()) {
      const dot = entry.name.lastIndexOf(".");
      if (dot > 0 && CODE_EXTENSIONS.has(entry.name.slice(dot))) {
        return true;
      }
      continue;
    }
    if (
      entry.isDirectory() &&
      !entry.name.startsWith(".") &&
      entry.name !== "node_modules" &&
      entry.name !== "dist" &&
      entry.name !== "build" &&
      hasSourceCode(join(directory, entry.name), depth + 1)
    ) {
      return true;
    }
  }
  return false;
}

function readPackageAt(root: string, relativePath: string): InventoryPackage | null {
  const manifestPath = join(root, relativePath, "package.json");
  if (!existsSync(manifestPath)) {
    return null;
  }
  let manifest: unknown;
  try {
    manifest = readJson(manifestPath);
  } catch {
    return null;
  }
  if (!isRecord(manifest)) {
    return null;
  }

  const declaredName =
    typeof manifest.name === "string" && manifest.name.trim() !== "" ? manifest.name : undefined;
  const name = declaredName ?? (relativePath === "." ? "(root)" : relativePath);

  const exportsValue = manifest.exports;
  const exportsSubpaths = isRecord(exportsValue)
    ? Object.keys(exportsValue).sort()
    : typeof exportsValue === "string"
      ? ["."]
      : [];

  const workspaceDependencies: string[] = [];
  for (const field of ["dependencies", "devDependencies", "peerDependencies"] as const) {
    const value = manifest[field];
    if (!isRecord(value)) {
      continue;
    }
    for (const [dependency, version] of Object.entries(value)) {
      if (typeof version === "string" && version.startsWith("workspace:")) {
        workspaceDependencies.push(dependency);
      }
    }
  }

  return {
    name,
    path: relativePath === "." ? "." : relativePath,
    private: manifest.private === true,
    exports: [...new Set(exportsSubpaths)].sort(),
    workspaceDependencies: [...new Set(workspaceDependencies)].sort(),
  };
}

/**
 * Service roots that sit beside a root package (`services/<name>` with source
 * code and no own manifest). Conventional top-level names (`src`, `app`,
 * `cmd`, `lib`) belong to the root package itself and are not separate roots
 * here.
 */
function discoverSiblingSourceRoots(root: string): readonly string[] {
  const roots: string[] = [];
  const servicesRoot = join(root, "services");
  if (existsSync(servicesRoot)) {
    for (const entry of readdirSync(servicesRoot, { withFileTypes: true })) {
      if (
        entry.isDirectory() &&
        !entry.name.startsWith(".") &&
        entry.name !== "node_modules" &&
        !existsSync(join(servicesRoot, entry.name, "package.json")) &&
        hasSourceCode(join(servicesRoot, entry.name))
      ) {
        roots.push(`services/${entry.name}`);
      }
    }
  }
  return roots.sort();
}

function discoverSourceRoots(root: string): readonly string[] {
  const roots: string[] = [];
  for (const name of SOURCE_ROOT_NAMES) {
    if (hasSourceCode(join(root, name))) {
      roots.push(name);
    }
  }
  roots.push(...discoverSiblingSourceRoots(root));
  return roots.sort();
}

interface DiscoveredProjectRoots {
  readonly packages: readonly InventoryPackage[];
  readonly sourceRoots: readonly string[];
  readonly unavailableRoots: readonly InventoryUnavailableRoot[];
}

/**
 * General root discovery. A workspace declaration wins; when it produces no
 * package, a root package is the single package; when the repository is not
 * package-shaped at all, top-level source roots become the denominator.
 * Sibling service roots are discovered beside a root package, and roots that
 * were declared or matched but could not be enumerated are returned as
 * `unavailableRoots` rather than silently dropped.
 */
export function discoverProjectRoots(root: string): DiscoveredProjectRoots {
  const patterns = readWorkspacePatterns(root);
  const expansions = patterns.map((pattern) => ({
    pattern,
    paths: expandWorkspacePattern(root, pattern),
  }));
  const workspacePaths = [
    ...new Set(expansions.flatMap((expansion) => expansion.paths ?? [])),
  ].sort();

  const unavailableRoots: InventoryUnavailableRoot[] = expansions
    .filter((expansion): expansion is { pattern: string; paths: null } => expansion.paths === null)
    .map((expansion) => ({
      path: expansion.pattern,
      reason: `source-unavailable: unsupported workspace glob "${expansion.pattern}" (only exact paths and single-level <dir>/* are expanded)`,
    }));

  const packages: InventoryPackage[] = [];
  for (const path of workspacePaths) {
    const pkg = readPackageAt(root, path);
    if (pkg !== null) {
      packages.push(pkg);
      continue;
    }
    unavailableRoots.push({
      path,
      reason: existsSync(join(root, path, "package.json"))
        ? `source-unavailable: ${path}/package.json could not be parsed as a package manifest`
        : `${path} has no package.json; the workspace member is not a package root`,
    });
  }
  packages.sort((left, right) => left.name.localeCompare(right.name));

  const rootPackage = readPackageAt(root, ".");
  const siblingSourceRoots = discoverSiblingSourceRoots(root);
  if (packages.length > 0) {
    return {
      packages,
      sourceRoots: rootPackage === null ? discoverSourceRoots(root) : siblingSourceRoots,
      unavailableRoots,
    };
  }

  if (rootPackage !== null) {
    return { packages: [rootPackage], sourceRoots: siblingSourceRoots, unavailableRoots };
  }

  return { packages: [], sourceRoots: discoverSourceRoots(root), unavailableRoots };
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
 * `packages/<name>/src`, `factory/arch/src` -> `factory/arch/src`). This is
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

let typeScriptSiblingHooksRegistered = false;

/**
 * Native Node runs this `.ts` entry directly but does not rewrite the `.js`
 * specifiers TypeScript emits: `factory/arch/src/arch/manifest.ts` imports
 * `./trees/trees.js`, and only `trees/trees.ts` exists on disk. Register a
 * resolver that retries a missing JavaScript specifier as its TypeScript
 * sibling, scoped to `factory/arch/src` so nothing else in the process changes
 * resolution.
 *
 * This mirrors `factory/arch/typescript-loader.mjs` instead of importing it:
 * the script is also imported in-process by `arch-inventory.test.ts`, and the
 * committed loader mutates resolution for the whole process with no path
 * scope. Registration is lazy, so merely importing the script has no effect.
 */
function registerTypeScriptSiblingResolve(): void {
  if (typeScriptSiblingHooksRegistered) {
    return;
  }
  typeScriptSiblingHooksRegistered = true;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      const parent = context.parentURL;
      if (
        parent === undefined ||
        !parent.startsWith("file:") ||
        !specifier.startsWith(".") ||
        !/(?:^|\/)factory\/arch\/src\//u.test(new URL(parent).pathname)
      ) {
        return nextResolve(specifier, context);
      }
      const url = new URL(specifier, parent);
      if (!url.pathname.endsWith(".js")) {
        return nextResolve(specifier, context);
      }
      const sourceUrl = new URL(url.href);
      sourceUrl.pathname = `${url.pathname.slice(0, -".js".length)}.ts`;
      return !existsSync(url) && existsSync(sourceUrl)
        ? { url: sourceUrl.href, shortCircuit: true }
        : nextResolve(specifier, context);
    },
  });
}

export async function buildInventory(root: string): Promise<ArchitectureInventory> {
  registerTypeScriptSiblingResolve();
  const manifestModule = (await import(
    pathToFileURL(join(root, "factory", "arch", "src", "arch", "manifest.ts")).href
  )) as { readonly manifest: ArchManifest };
  const manifest = manifestModule.manifest;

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
  const inventory = await buildInventory(root);
  process.stdout.write(`${JSON.stringify(inventory, null, 2)}\n`);
}
