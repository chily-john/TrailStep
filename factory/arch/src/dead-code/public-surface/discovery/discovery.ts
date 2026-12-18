/**
 * Published-package discovery and the deterministic module resolver the
 * public-surface closure uses. Paths are repo-relative POSIX throughout.
 */

import path from "node:path";

/** One module specifier's outcome. `external` is never followed. */
export type ModuleResolution =
  | { readonly kind: "file"; readonly file: string }
  | { readonly kind: "external" }
  | { readonly kind: "missing" };

/** One published workspace package and the entry the closure starts from. */
export interface PublishedPackage {
  readonly name: string;
  readonly dir: string;
  readonly entry: string;
}

/** The file-system seam; every path is repo-relative POSIX. */
export interface SurfaceIo {
  readonly readText: (file: string) => string | undefined;
  /** Workspace package roots (repo-relative POSIX), from the single layout reader. */
  readonly listWorkspacePackages: () => readonly string[];
  /** Every file under `dir`, recursively, repo-relative and sorted. */
  readonly listFiles: (dir: string) => readonly string[];
}

/** The discovery result: every workspace package plus the published subset. */
export interface Discovery {
  readonly workspace: readonly {
    readonly name: string;
    readonly dir: string;
    readonly entry: string | null;
    readonly published: boolean;
  }[];
  readonly published: readonly PublishedPackage[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Reads every workspace package manifest returned by the shared layout reader
 * and returns the workspace and its published subset. A malformed manifest or
 * a published package without `src/index.ts` throws: the lane cannot classify
 * safely with a hole in the surface.
 */
export function discoverWorkspacePackages(io: SurfaceIo): Discovery {
  const workspace: {
    readonly name: string;
    readonly dir: string;
    readonly entry: string | null;
    readonly published: boolean;
  }[] = [];
  const published: PublishedPackage[] = [];

  const directories = [...io.listWorkspacePackages()].sort();
  for (const dir of directories) {
    const manifestText = io.readText(path.posix.join(dir, "package.json"));
    if (manifestText === undefined) {
      continue;
    }

    let manifest: unknown;
    try {
      manifest = JSON.parse(manifestText);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`${dir}/package.json is not valid JSON: ${detail}`);
    }
    if (!isRecord(manifest) || typeof manifest.name !== "string") {
      throw new Error(`${dir}/package.json must be an object with a string name`);
    }

    const entry = path.posix.join(dir, "src/index.ts");
    const hasEntry = io.readText(entry) !== undefined;
    const isPublished = manifest.private !== true;
    if (isPublished && !hasEntry) {
      throw new Error(`${manifest.name} is published but ${entry} does not exist`);
    }

    const workspacePackage = {
      name: manifest.name,
      dir,
      entry: hasEntry ? entry : null,
      published: isPublished,
    };
    workspace.push(workspacePackage);
    if (hasEntry && isPublished) {
      published.push({ name: workspacePackage.name, dir, entry });
    }
  }

  return { workspace, published };
}

/**
 * The test-file suffix V-10 treats as a test root. The repo is Vitest, so the
 * `.test.ts` form is the one that exists; `.spec.*` is included because the
 * classification must not silently narrow if a package adopts it.
 */
const TEST_FILE = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;

/** Generated or vendored segments a tree root's recursive listing can contain. */
const IGNORED_SEGMENTS = new Set(["node_modules", "dist", ".turbo", ".trailstep"]);

function isGenerated(file: string): boolean {
  return file.split("/").some((segment) => IGNORED_SEGMENTS.has(segment));
}

/**
 * Every test root under the declared trees, repo-relative and sorted.
 *
 * Tests are enumerated from the tree registry's roots, never from a
 * repository-wide walk. A root can still contain `node_modules/`, `dist/` and
 * the like, so those segments are filtered before a path counts as a test
 * root. A root that does not exist contributes nothing, so a report tree with
 * no tests is silent rather than an error.
 */
export function discoverTestFiles(
  trees: readonly { readonly root: string }[],
  io: SurfaceIo,
): readonly string[] {
  const files = new Set<string>();
  for (const tree of trees) {
    for (const file of io.listFiles(tree.root)) {
      if (TEST_FILE.test(file) && !isGenerated(file)) {
        files.add(file);
      }
    }
  }

  return [...files].sort();
}

/**
 * A deterministic NodeNext-style resolver: a relative `.js` specifier maps to
 * its `.ts` source, extensionless specifiers try the source extensions and
 * `index` files, and a bare specifier resolves only when it names a workspace
 * package (to that package's entry). Anything else is external and never
 * followed. No TypeScript program is built; the AST pass only needs this one
 * lookup.
 */
export function createNodeNextResolver(
  readText: (file: string) => string | undefined,
  workspaceEntries: ReadonlyMap<string, string>,
): (specifier: string, from: string) => ModuleResolution {
  const exists = (file: string): boolean => readText(file) !== undefined;
  const sourceExtensions = [".ts", ".tsx", ".mts", ".cts"] as const;

  const resolveRelative = (base: string): ModuleResolution => {
    if (exists(base) && !base.endsWith(".d.ts")) {
      return { kind: "file", file: base };
    }

    const extension = path.posix.extname(base);
    const withoutExtension =
      extension === ".js" || extension === ".jsx" || extension === ".mjs" || extension === ".cjs"
        ? base.slice(0, -extension.length)
        : base;

    for (const candidate of sourceExtensions) {
      const file = `${withoutExtension}${candidate}`;
      if (exists(file)) {
        return { kind: "file", file };
      }
    }
    for (const candidate of sourceExtensions) {
      const file = `${base}${candidate}`;
      if (exists(file)) {
        return { kind: "file", file };
      }
    }
    for (const candidate of sourceExtensions) {
      const file = `${base}/index${candidate}`;
      if (exists(file)) {
        return { kind: "file", file };
      }
    }

    return { kind: "missing" };
  };

  return (specifier, from) => {
    if (specifier.startsWith(".")) {
      return resolveRelative(path.posix.join(path.posix.dirname(from), specifier));
    }
    const workspaceEntry = workspaceEntries.get(specifier);
    if (workspaceEntry !== undefined) {
      return { kind: "file", file: workspaceEntry };
    }

    return { kind: "external" };
  };
}
