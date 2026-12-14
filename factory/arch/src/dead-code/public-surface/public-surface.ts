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
 * (or a test-support module reachable only from tests) imports it. PB21 adds
 * two more classes: `requiredByRule` for names the strict N-3 concept roster
 * requires to stay exported, and a typed supplement table for test-consumed
 * files and dev-tooling config entries the static import walk cannot resolve
 * (a pathToFileURL import, Vite's dev config). Precedence is explicit: public
 * surface beats required-by-rule, required-by-rule beats test-only, and
 * test-only beats internal dead. A published symbol that tests also use stays
 * public surface.
 */

import path from "node:path";
import {
  computeSurface,
  createSurfaceState,
  directExportedTypes,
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
import { DEV_TOOLING_CONFIGS, TEST_CONSUMED_FILES } from "./supplements.js";

function siteKey(file: string, symbol: string): string {
  return `${file}\u0000${symbol}`;
}

/** The four V-10 classification lists a finding can land in. */
export type ClassificationSurface = "public" | "requiredByRule" | "test" | "internal";

/** The roster shape needed to decide whether N-3 requires an export. */
interface RequiredByRuleConcept {
  readonly ownerPath: string | null;
  readonly symbols: readonly string[];
  readonly distinctFrom?: readonly { readonly types: readonly [string, string] }[];
}

interface RequiredByRuleTree {
  readonly root: string;
  readonly concepts?: readonly RequiredByRuleConcept[];
}

/** The exact `(file, symbol)` sites the strict N-3 concept roster requires. */
export interface RequiredByRuleMatcher {
  readonly exact: ReadonlySet<string>;
}

const GENERATED_SEGMENTS = new Set([
  "node_modules",
  "dist",
  ".turbo",
  ".trailstep",
  "fixtures",
  "__fixtures__",
]);

function isTypeScanFile(file: string): boolean {
  if (
    !file.endsWith(".ts") ||
    file.endsWith(".d.ts") ||
    file.endsWith(".test.ts") ||
    file.endsWith(".spec.ts")
  ) {
    return false;
  }

  return !file.split("/").some((segment) => GENERATED_SEGMENTS.has(segment));
}

/**
 * Reads the concept roster from the tree registry: concept symbols must be
 * exported from their declared ownerPath, and every distinctFrom type must
 * stay an exported object type in its tree (N-3's stale-declaration check), so
 * the matcher locates those declarations by scanning each tree's production
 * files for the direct export, never matching a re-export door site.
 */
export function buildRequiredByRuleMatcher(
  trees: readonly RequiredByRuleTree[],
  io: {
    readonly readText: (file: string) => string | undefined;
    readonly listFiles: (dir: string) => readonly string[];
  },
): RequiredByRuleMatcher {
  const exact = new Set<string>();
  for (const tree of trees) {
    const typeNames = new Set<string>();
    for (const concept of tree.concepts ?? []) {
      if (concept.ownerPath !== null) {
        for (const symbol of concept.symbols) {
          exact.add(siteKey(concept.ownerPath, symbol));
        }
      }
      for (const pair of concept.distinctFrom ?? []) {
        for (const typeName of pair.types) {
          typeNames.add(typeName);
        }
      }
    }
    if (typeNames.size === 0) {
      continue;
    }
    for (const file of io.listFiles(tree.root)) {
      if (!isTypeScanFile(file)) {
        continue;
      }
      const text = io.readText(file);
      if (text === undefined || ![...typeNames].some((typeName) => text.includes(typeName))) {
        continue;
      }
      const declared = directExportedTypes(file, text);
      for (const typeName of typeNames) {
        if (declared.has(typeName)) {
          exact.add(siteKey(file, typeName));
        }
      }
    }
  }

  return { exact };
}

/** True when the N-3 roster requires this exact export to stay exported. */
function isRequiredByRule(matcher: RequiredByRuleMatcher, file: string, symbol: string): boolean {
  return matcher.exact.has(siteKey(file, symbol));
}

/**
 * The list a finding belongs to. Public wins over required-by-rule, which wins
 * over test-only, which wins over internal dead: a symbol a test consumes is
 * test support and a roster-required export is never a deletion candidate.
 */
export function classifyFindings(
  findings: readonly {
    readonly file: string;
    readonly symbol: string;
    readonly kind: "export" | "type";
  }[],
  sites: ReadonlySet<string>,
  testSites: ReadonlySet<string> = new Set(),
  required: RequiredByRuleMatcher = { exact: new Set() },
): {
  readonly file: string;
  readonly symbol: string;
  readonly kind: "export" | "type";
  readonly surface: ClassificationSurface;
}[] {
  return findings.map((finding) => {
    const key = siteKey(finding.file, finding.symbol);
    const surface: ClassificationSurface = sites.has(key)
      ? "public"
      : isRequiredByRule(required, finding.file, finding.symbol)
        ? "requiredByRule"
        : testSites.has(key)
          ? "test"
          : "internal";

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

interface SurfaceConsumers {
  readonly testConsumedFiles: readonly { readonly file: string; readonly reason: string }[];
  readonly devToolingConfigs: readonly { readonly file: string; readonly reason: string }[];
}

const DEFAULT_SURFACE_CONSUMERS: SurfaceConsumers = {
  testConsumedFiles: TEST_CONSUMED_FILES,
  devToolingConfigs: DEV_TOOLING_CONFIGS,
};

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
  consumers: SurfaceConsumers,
): { readonly sites: ReadonlySet<string>; readonly problems: readonly string[] } {
  const state = createSurfaceState(io, discovery, true);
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

  for (const consumed of consumers.testConsumedFiles) {
    if (io.readText(consumed.file) === undefined) {
      continue;
    }
    for (const name of exportedNames(state, consumed.file, 0, new Set())) {
      resolveName(state, consumed.file, name, 0, new Set());
    }
  }

  return { sites: state.sites, problems: [...state.problems].sort() };
}

/**
 * Measures the test-consumed surface from every test root under `trees` plus
 * the typed test-consumed files and dev-tooling config roots. Tests are
 * enumerated from the tree registry, never from a repository walk.
 */
export function measureTestConsumedSurface(
  trees: readonly { readonly root: string }[],
  io: SurfaceIo,
  consumers: SurfaceConsumers = DEFAULT_SURFACE_CONSUMERS,
): TestConsumedSurface {
  const testRoots = discoverTestFiles(trees, io);
  const devToolingRoots = consumers.devToolingConfigs
    .map((consumer) => consumer.file)
    .filter((file) => io.readText(file) !== undefined);
  const roots = [...new Set([...testRoots, ...devToolingRoots])].sort();
  const discovery = discoverWorkspacePackages(io);
  const surface = computeImportSurface(roots, discovery, io, consumers);

  return { roots, sites: surface.sites, problems: surface.problems };
}
