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
  readonly listDirectories: (dir: string) => readonly string[];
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
 * Reads `packages/<name>/package.json` and returns every workspace package. A
 * malformed manifest or a published package without `src/index.ts` throws:
 * the lane cannot classify safely with a hole in the surface.
 */
export function discoverWorkspacePackages(io: SurfaceIo): Discovery {
  const workspace: {
    readonly name: string;
    readonly dir: string;
    readonly entry: string | null;
    readonly published: boolean;
  }[] = [];
  const published: PublishedPackage[] = [];

  const directories = [...io.listDirectories("packages")].sort();
  for (const name of directories) {
    const dir = path.posix.join("packages", name);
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
