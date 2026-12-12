/**
 * V-10's declared public surface: every `(file, exported name)` site a
 * published package exposes through its entry, followed transitively through
 * re-export specifiers.
 *
 * Choice (PA3): a TypeScript AST pass over the entry's export closure, with a
 * deterministic resolver. The amendment offers a second knip run with entry
 * exports excluded, but knip has no `--no-include-entry-exports` flag and no
 * config `extends`, so that path would mean a second full copy of
 * `knip.jsonc` that can drift. This pass answers the question the backlog
 * actually needs: *this* finding, at *this* file, is or is not exported from a
 * package entry.
 *
 * The surface also includes `src/api/**` under every published package: the
 * placement-doctrine amendment names `api/` as the sanctioned public seam, so
 * an api file's exports are declared public even when the entry does not
 * re-export them.
 *
 * Classification is fail-closed: a symbol neither the public closure nor the
 * test import graph reaches is an internal dead export. Unresolvable chains
 * are reported in `problems`, never silently treated as public.
 *
 * PA4 adds the second consumer list: the symbol is test-only when a test file
 * (or a test-support module reachable only from tests) imports it. Precedence
 * is explicit: public surface beats test-only, test-only beats internal dead.
 * A published symbol that tests also use stays public surface.
 */

import path from "node:path";
import {
  computeSurface,
  createSurfaceState,
  exportedNames,
  followImport,
  type PublicSurface,
  resolveName,
  shapeOf,
} from "./closure/closure.js";
import {
  discoverTestFiles,
  discoverWorkspacePackages,
  type SurfaceIo,
} from "./discovery/discovery.js";

function siteKey(file: string, symbol: string): string {
  return `${file}\u0000${symbol}`;
}

/**
 * The list a finding belongs to. Public surface wins over test-only, and
 * test-only wins over internal dead: a symbol a test consumes is test support,
 * never a deletion candidate.
 */
export function classifyFindings(
  findings: readonly {
    readonly file: string;
    readonly symbol: string;
    readonly kind: "export" | "type";
  }[],
  sites: ReadonlySet<string>,
  testSites: ReadonlySet<string> = new Set(),
): {
  readonly file: string;
  readonly symbol: string;
  readonly kind: "export" | "type";
  readonly surface: "public" | "test" | "internal";
}[] {
  return findings.map((finding) => {
    const key = siteKey(finding.file, finding.symbol);
    const surface = sites.has(key) ? "public" : testSites.has(key) ? "test" : "internal";

    return { ...finding, surface };
  });
}

/** Discovers the workspace and measures every published package's surface. */
export function measureDeclaredPublicSurface(io: SurfaceIo): PublicSurface {
  return computeSurface(discoverWorkspacePackages(io), io);
}

/** The test-consumed surface: its roots and every site those roots import. */
export interface TestConsumedSurface {
  readonly roots: readonly string[];
  readonly sites: ReadonlySet<string>;
  readonly problems: readonly string[];
}

/** Source extensions the resolver can follow; anything else is an asset. */
const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"]);

/**
 * A non-source import (`./prompt.md?raw`, `./App.svelte`) carries no exported
 * symbol this lane classifies, so it is skipped rather than reported as an
 * unresolvable chain. Extensionless and source-extension specifiers stay
 * fail-closed.
 */
function isAssetSpecifier(specifier: string): boolean {
  const withoutQuery = specifier.split("?")[0] ?? specifier;
  const extension = path.posix.extname(withoutQuery);

  return extension !== "" && !SOURCE_EXTENSIONS.has(extension);
}

/** Resolves one specifier, recording an unreadable relative chain. */
function targetOf(
  state: ReturnType<typeof createSurfaceState>,
  file: string,
  specifier: string,
): string | null {
  if (isAssetSpecifier(specifier)) {
    return null;
  }
  const target = state.resolve(specifier, file);
  if (target.kind === "missing") {
    state.problems.add(`${file}: cannot resolve import ${JSON.stringify(specifier)}`);
    return null;
  }

  return target.kind === "file" ? target.file : null;
}

/**
 * Walks the import graph of `roots` (test files): each module's named imports,
 * namespace imports, side-effect imports and dynamic imports are resolved, and
 * the target module is itself walked, so a fixture or support module reachable
 * only from tests carries its own dependencies into the consumed set. External
 * specifiers are not followed; an unresolvable relative one is reported, never
 * silently consumed. A dynamic import consumes every export of its target,
 * because a namespace object's later reads are not bounded. The worklist and
 * visited set make the walk linear in the tree, never the repository.
 */
function computeImportSurface(
  roots: readonly string[],
  discovery: ReturnType<typeof discoverWorkspacePackages>,
  io: SurfaceIo,
): { readonly sites: ReadonlySet<string>; readonly problems: readonly string[] } {
  const state = createSurfaceState(io, discovery);
  const pending = [...roots].sort();
  const visited = new Set<string>();

  for (let index = 0; index < pending.length; index += 1) {
    const file = pending[index];
    if (file === undefined || visited.has(file)) {
      continue;
    }
    visited.add(file);
    const shape = shapeOf(state, file);
    if (shape === null) {
      continue;
    }

    const dynamic = new Set(shape.dynamicImports);
    for (const specifier of [...shape.sideEffectImports, ...shape.dynamicImports]) {
      const target = targetOf(state, file, specifier);
      if (target === null) {
        continue;
      }
      if (dynamic.has(specifier)) {
        for (const name of exportedNames(state, target, 0, new Set())) {
          resolveName(state, target, name, 0, new Set());
        }
      }
      pending.push(target);
    }

    for (const binding of shape.imports.values()) {
      const target = targetOf(state, file, binding.specifier);
      if (target === null) {
        continue;
      }
      followImport(state, file, binding, 0, new Set());
      pending.push(target);
    }
  }

  return { sites: state.sites, problems: [...state.problems].sort() };
}

/**
 * Measures the test-consumed surface from every test root under `trees`.
 * Tests are enumerated from the tree registry, never from a repository walk.
 */
export function measureTestConsumedSurface(
  trees: readonly { readonly root: string }[],
  io: SurfaceIo,
): TestConsumedSurface {
  const roots = discoverTestFiles(trees, io);
  const discovery = discoverWorkspacePackages(io);
  const surface = computeImportSurface(roots, discovery, io);

  return { roots, sites: surface.sites, problems: surface.problems };
}
