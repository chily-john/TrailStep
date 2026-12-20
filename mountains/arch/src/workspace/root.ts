import type { Dirent } from "node:fs";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * The single workspace-layout reader (and repository-root lookup).
 *
 * Every gate, guard, script and test that needs the set of workspace package
 * roots derives it from the workspace declaration (`pnpm-workspace.yaml` or
 * the root `package.json#workspaces`) through this module. Nothing else
 * hardcodes `packages/` or `factory/`: a new top-level workspace glob is
 * discovered here, so it cannot silently escape coverage, metadata, dead-code
 * or refresh.
 *
 * Dependency-free by design (node: builtins only) so both the pre-install
 * scripts (through `scripts/arch-inventory.ts`) and the architecture tooling
 * can load it without a build step or third-party packages.
 */

export function findRepoRoot(start: string = dirname(fileURLToPath(import.meta.url))): string {
  let current = start;
  let packageRoot: string | undefined;

  for (;;) {
    if (existsSync(join(current, "pnpm-workspace.yaml"))) {
      return current;
    }
    if (packageRoot === undefined && existsSync(join(current, "package.json"))) {
      packageRoot = current;
    }

    const parent = dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  if (packageRoot !== undefined) {
    return packageRoot;
  }
  throw new Error(
    `Could not find the project root: no pnpm-workspace.yaml or package.json above ${start}.`,
  );
}

/** One workspace member read from its manifest. */
export interface WorkspacePackage {
  readonly name: string;
  readonly path: string;
  readonly private: boolean;
  readonly exports: readonly string[];
  readonly workspaceDependencies: readonly string[];
}

/** A declared or matched workspace root that could not be enumerated. */
export interface UnavailableRoot {
  readonly path: string;
  readonly reason: string;
}

/** The discovered workspace roots of one project tree. */
export interface DiscoveredProjectRoots {
  readonly packages: readonly WorkspacePackage[];
  readonly sourceRoots: readonly string[];
  readonly unavailableRoots: readonly UnavailableRoot[];
}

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

/** Splits a YAML flow-style list body on commas outside quoted strings. */
function splitFlowList(body: string): string[] {
  const entries: string[] = [];
  let current = "";
  let quote: "'" | '"' | undefined;
  for (const character of body) {
    if (quote !== undefined) {
      current += character;
      if (character === quote) {
        quote = undefined;
      }
      continue;
    }
    if (character === "'" || character === '"') {
      quote = character;
      current += character;
      continue;
    }
    if (character === ",") {
      entries.push(current);
      current = "";
      continue;
    }
    current += character;
  }
  entries.push(current);
  return entries.map((entry) => unquote(entry)).filter((entry) => entry !== "");
}

/**
 * Workspace declarations from `pnpm-workspace.yaml` and the root
 * `package.json` (`workspaces` as an array or `{ packages: [] }`). Supporting
 * both keeps the module usable outside a pnpm-only repository. Both block-style
 * (`packages:\n  - "packages/*"`) and flow-style (`packages: ["packages/*"]`)
 * YAML lists are accepted.
 */
export function readWorkspacePatterns(root: string): readonly string[] {
  const patterns: string[] = [];

  const pnpmPath = join(root, "pnpm-workspace.yaml");
  if (existsSync(pnpmPath)) {
    let insidePackages = false;
    let packagesIndent = 0;
    let flowBody: string | null = null;
    for (const rawLine of readFileSync(pnpmPath, "utf8").split(/\r?\n/u)) {
      const line = stripYamlComment(rawLine);
      const trimmed = line.trim();
      if (trimmed === "") {
        continue;
      }
      const indent = line.length - line.trimStart().length;
      if (flowBody !== null) {
        flowBody += ` ${trimmed}`;
        if (trimmed.includes("]")) {
          const closing = flowBody.indexOf("]");
          patterns.push(...splitFlowList(flowBody.slice(0, closing)));
          flowBody = null;
        }
        continue;
      }
      if (!insidePackages) {
        const flowMatch = /^packages:\s*\[(.*)$/u.exec(trimmed);
        if (flowMatch?.[1] !== undefined) {
          const rest = flowMatch[1];
          const closing = rest.indexOf("]");
          if (closing === -1) {
            flowBody = rest;
          } else {
            patterns.push(...splitFlowList(rest.slice(0, closing)));
          }
          continue;
        }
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

/**
 * The subpath keys a `package.json#exports` field exposes.
 *
 * Node accepts two root export shapes: a single entry point string, or an
 * object of subpath keys (`"."`, `"./x"`). A root conditional-exports object
 * whose keys are conditions (`import`, `types`, `default`, ...) is the single
 * `"."` surface, not a map of subpaths — misreading it reported `import` and
 * `types` as deep subpaths.
 */
function exportSubpaths(exportsValue: unknown): readonly string[] {
  if (typeof exportsValue === "string") {
    return ["."];
  }
  if (!isRecord(exportsValue)) {
    return [];
  }
  const keys = Object.keys(exportsValue);
  if (keys.length === 0) {
    return [];
  }
  const subpathKeys = keys.filter((key) => key === "." || key.startsWith("./"));
  if (subpathKeys.length > 0) {
    return subpathKeys;
  }
  return ["."];
}

function readPackageAt(root: string, relativePath: string): WorkspacePackage | null {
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

  const exportsSubpaths = exportSubpaths(manifest.exports);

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

/**
 * General workspace root discovery. A workspace declaration wins; when it
 * produces no package, a root package is the single package; when the
 * repository is not package-shaped at all, top-level source roots become the
 * denominator. Roots that were declared or matched but could not be enumerated
 * are returned as `unavailableRoots` rather than silently dropped.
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

  const unavailableRoots: UnavailableRoot[] = expansions
    .filter((expansion): expansion is { pattern: string; paths: null } => expansion.paths === null)
    .map((expansion) => ({
      path: expansion.pattern,
      reason: `source-unavailable: unsupported workspace glob "${expansion.pattern}" (only exact paths and single-level <dir>/* are expanded)`,
    }));

  const packages: WorkspacePackage[] = [];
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

/** Non-root workspace package directories, sorted. */
export function workspacePackageDirectories(root: string): readonly string[] {
  return discoverProjectRoots(root)
    .packages.map((pkg) => pkg.path)
    .filter((path) => path !== ".")
    .sort();
}

/**
 * The workspace package directory whose path ends with `/<id>`, or `undefined`.
 * Used by layout-derived consumers that address a package by its tree id.
 */
export function workspacePackagePathForId(root: string, id: string): string | undefined {
  return workspacePackageDirectories(root).find((path) => path === id || path.endsWith(`/${id}`));
}

/** The workspace package directory declaring `packageName`, or `undefined`. */
export function workspacePackagePathForName(root: string, packageName: string): string | undefined {
  return discoverProjectRoots(root).packages.find((pkg) => pkg.name === packageName)?.path;
}
