/**
 * Generic project discovery for targets that do not ship TrailStep's
 * repo-local `scripts/arch-inventory.ts` (contract §5.3).
 *
 * The published workflow cannot import the private architecture manifest, so
 * when the script and its cache are both absent the inventory step builds a
 * reduced denominator from the target project itself: workspace packages,
 * a single root package, or top-level source roots. The manifest, rules and
 * doc anchors are marked unavailable rather than failing the whole ledger;
 * discovery must still account for every discovered root that is present.
 */

import type { Dirent } from "node:fs";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type {
  ArchitectureInventory,
  InventoryPackage,
  InventoryUnavailableRoot,
} from "../../shared/step-io.types.js";

const SCORECARD_PATH = ".trailstep/arch/architecture-scorecard.json";
const KNIP_PATHS = ["knip.jsonc", "knip.json", "knip.ts", "knip.js"] as const;
const CI_PATH = ".github/workflows/ci.yml";
const EVENTS_CONTRACT_PATH = "packages/core/src/contracts/events/events.types.ts";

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

export interface DiscoveredProjectRoots {
  readonly packages: readonly InventoryPackage[];
  readonly sourceRoots: readonly string[];
  readonly unavailableRoots: readonly InventoryUnavailableRoot[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readJson(path: string): unknown {
  return JSON.parse(readFileSync(path, "utf8")) as unknown;
}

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

/** Workspace declarations from `pnpm-workspace.yaml` and root `package.json`. */
export function readWorkspacePatterns(root: string): readonly string[] {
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
 * Expands an exact directory or a single-level `dir/*` workspace glob. A
 * deeper glob returns `null` so the caller can record an unchecked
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
 * Service roots beside a root package (`services/<name>` with source code and
 * no own manifest). Conventional top-level names (`src`, `app`, `cmd`, `lib`)
 * belong to the root package itself and are not separate roots here.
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

/**
 * Discovers every root a fallback inventory can name. A workspace declaration
 * wins; when it produces no package, the root package is the single package;
 * when the project is not package-shaped, top-level source roots are used.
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

  const configPath = KNIP_PATHS.find((path) => existsSync(join(root, path)));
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

function readWiring(root: string): ArchitectureInventory["wiring"] {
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

/**
 * Reduced inventory for a target without a TrailStep manifest. `available:
 * false` is the explicit marker: the coverage matrix renders the manifest,
 * rules and doc anchors as unchecked (`source-unavailable`) instead of
 * pretending the denominator is complete.
 */
export function buildFallbackInventory(root: string): ArchitectureInventory {
  const discovered = discoverProjectRoots(root);

  return {
    schemaVersion: 1,
    packages: discovered.packages,
    sourceRoots: discovered.sourceRoots,
    unavailableRoots: discovered.unavailableRoots,
    manifest: {
      docUri: "",
      available: false,
      ranks: [],
      unrankedGroups: [],
      typeOnlyFamilies: [],
    },
    rules: [],
    docRules: [],
    scorecard: readScorecard(root),
    analyzedRoots: [],
    analyzedPackages: [],
    durableArtifacts: [],
    docAnchors: [],
    wiring: readWiring(root),
  };
}
