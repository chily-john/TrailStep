import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { TREES } from "../arch/arch.js";
import { findRepoRoot } from "./repo.js";

/**
 * Cheap repo-shape guards: tests, not new rules. Each guard runs over the real
 * production set and is proved by a positive fixture (the defect is caught)
 * and a negative fixture (the clean shape passes). The literal allowlists
 * below are measurements, not policy: every entry carries its measured reason.
 */

const REPO_ROOT = findRepoRoot();
const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts"] as const;
const FIXTURE_FOLDERS = new Set(["fixtures", "__fixtures__"]);
const IGNORED_FOLDERS = new Set(["node_modules", "dist", ".turbo", "coverage"]);
const TEST_FILE = /\.(?:test|spec)\.(?:[cm]?[jt]s)$/;
const TEST_IMPORT = /\.test\.[cm]?[jt]s$/;

interface SourceText {
  readonly path: string;
  readonly source: string;
}

interface ParsedFile extends SourceText {
  readonly ast: ts.SourceFile;
}

/** A door: `<folder>/<folder>.ts` plus its owner folder (repo-relative, `/`-separated). */
type Door = { path: string; folder: string };
type OutsideReExport = { door: string; specifier: string; target: string };
type Definition = { package: string; name: string; file: string };
type DuplicateDefinition = { package: string; name: string; files: readonly string[] };
type ShapeViolation = { file: string; statement: string };

function toRepoPath(absolute: string): string {
  return path.relative(REPO_ROOT, absolute).split(path.sep).join("/");
}

function compare(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

/** Every tree's `src` is its production root; the trees' extra includes are tests. */
function treeSourceRoots(): readonly string[] {
  return TREES.map((tree) => path.join(REPO_ROOT, tree.root, "src"));
}

function walk(directory: string, accept: (name: string) => boolean): string[] {
  const found: string[] = [];
  const entries = readdirSync(directory, { withFileTypes: true });

  for (const entry of entries) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!IGNORED_FOLDERS.has(entry.name) && !FIXTURE_FOLDERS.has(entry.name)) {
        found.push(...walk(full, accept));
      }
    } else if (entry.isFile() && accept(entry.name)) {
      found.push(full);
    }
  }

  return found;
}

function collectProductionSources(): readonly SourceText[] {
  const sources: SourceText[] = [];
  const seen = new Set<string>();

  for (const root of treeSourceRoots()) {
    if (!existsSync(root)) continue;
    for (const absolute of walk(root, (name) => {
      const extension = path.extname(name);
      return (SOURCE_EXTENSIONS as readonly string[]).includes(extension) && !TEST_FILE.test(name);
    })) {
      const repoPath = toRepoPath(absolute);
      if (seen.has(repoPath)) continue;
      seen.add(repoPath);
      sources.push({ path: repoPath, source: readFileSync(absolute, "utf8") });
    }
  }

  return sources.sort((left, right) => compare(left.path, right.path));
}

/** Svelte SFCs are outside the analyzed set but still import production TS. */
function collectSvelteSources(): readonly SourceText[] {
  const sources: SourceText[] = [];

  for (const root of treeSourceRoots()) {
    if (!existsSync(root)) continue;
    for (const absolute of walk(root, (name) => name.endsWith(".svelte"))) {
      sources.push({ path: toRepoPath(absolute), source: readFileSync(absolute, "utf8") });
    }
  }

  return sources.sort((left, right) => compare(left.path, right.path));
}

function parseSources(sources: readonly SourceText[]): readonly ParsedFile[] {
  return sources.map((entry) => ({
    ...entry,
    ast: ts.createSourceFile(
      entry.path,
      entry.source,
      ts.ScriptTarget.Latest,
      true,
      entry.path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    ),
  }));
}

function staticSpecifiers(ast: ts.SourceFile): string[] {
  const specifiers: string[] = [];

  for (const statement of ast.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteralLike(statement.moduleSpecifier)) {
      specifiers.push(statement.moduleSpecifier.text);
    } else if (
      ts.isExportDeclaration(statement) &&
      statement.moduleSpecifier !== undefined &&
      ts.isStringLiteralLike(statement.moduleSpecifier)
    ) {
      specifiers.push(statement.moduleSpecifier.text);
    }
  }

  return specifiers;
}

/** `import`/`export … from` inside a Svelte `<script>` block, without a TS parse. */
function svelteSpecifiers(source: string): string[] {
  const specifiers: string[] = [];

  for (const block of source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) {
    const script = block[1] ?? "";
    for (const match of script.matchAll(/\b(?:import|export)\b[^;]*?\bfrom\s*["']([^"']+)["']/g)) {
      if (match[1] !== undefined) specifiers.push(match[1]);
    }
    for (const match of script.matchAll(/\bimport\s*["']([^"']+)["']/g)) {
      if (match[1] !== undefined) specifiers.push(match[1]);
    }
  }

  return specifiers;
}

/**
 * Resolves one relative specifier the way this repo writes them: NodeNext
 * `.js` specifiers point at `.ts` sources, extensionless imports are allowed,
 * and a folder resolves to its `index.ts`. The result is repo-relative, or
 * null when no production file matches.
 */
function resolveRelative(
  importer: string,
  specifier: string,
  known: ReadonlySet<string>,
): string | null {
  if (!specifier.startsWith(".")) return null;

  const base = path.posix.normalize(path.posix.join(path.posix.dirname(importer), specifier));
  const candidates = [base];
  const rename: Readonly<Record<string, readonly string[]>> = {
    ".js": [".ts", ".tsx"],
    ".jsx": [".tsx"],
    ".mjs": [".mts"],
    ".cjs": [".cts"],
  };

  for (const [suffix, replacements] of Object.entries(rename)) {
    if (!base.endsWith(suffix)) continue;
    for (const replacement of replacements) {
      candidates.push(`${base.slice(0, -suffix.length)}${replacement}`);
    }
  }
  for (const extension of SOURCE_EXTENSIONS) {
    candidates.push(`${base}${extension}`, `${base}/index${extension}`);
  }

  return candidates.find((candidate) => known.has(candidate)) ?? null;
}

function isUnderApi(repoPath: string): boolean {
  return repoPath.split("/").includes("api");
}

/** A production file `<folder>/<folder>.ts`, outside `api/` and `index.ts`. */
function collectDoors(files: readonly ParsedFile[]): readonly Door[] {
  return files
    .filter((file) => {
      if (!file.path.endsWith(".ts") || TEST_FILE.test(file.path)) return false;
      const folder = path.posix.dirname(file.path);
      const stem = path.posix.basename(file.path, ".ts");
      return stem === path.posix.basename(folder) && !isUnderApi(file.path);
    })
    .map((file) => ({ path: file.path, folder: path.posix.dirname(file.path) }))
    .sort((left, right) => compare(left.path, right.path));
}

function doorsWithoutConsumers(
  files: readonly ParsedFile[],
  extraImporters: readonly SourceText[] = [],
  declaredEntrypoints: readonly string[] = [],
): string[] {
  const known = new Set(files.map((file) => file.path));
  const doors = new Set(collectDoors(files).map((door) => door.path));
  const consumed = new Set<string>();

  // A declared composition root is consumed by its process launcher, even when
  // that launcher is outside the analyzed set and uses a dynamic import.
  for (const entrypoint of declaredEntrypoints) {
    if (doors.has(entrypoint)) consumed.add(entrypoint);
  }

  const record = (importer: string, specifier: string): void => {
    const target = resolveRelative(importer, specifier, known);
    if (target === null || !doors.has(target)) return;
    if (path.posix.dirname(importer) === path.posix.dirname(target)) return;
    consumed.add(target);
  };

  for (const file of files) {
    for (const specifier of staticSpecifiers(file.ast)) record(file.path, specifier);
  }
  for (const file of extraImporters) {
    for (const specifier of svelteSpecifiers(file.source)) record(file.path, specifier);
  }

  return [...doors].filter((door) => !consumed.has(door)).sort(compare);
}

function outsideReExports(
  files: readonly ParsedFile[],
  treeRoots: readonly string[] = productionTreeRoots,
): OutsideReExport[] {
  const known = new Set(files.map((file) => file.path));
  const byPath = new Map(files.map((file) => [file.path, file]));
  const violations: OutsideReExport[] = [];
  const seen = new Set<string>();

  for (const door of collectDoors(files)) {
    const file = byPath.get(door.path);

    for (const statement of file?.ast.statements ?? []) {
      if (
        !ts.isExportDeclaration(statement) ||
        statement.moduleSpecifier === undefined ||
        !ts.isStringLiteralLike(statement.moduleSpecifier)
      ) {
        continue;
      }
      const specifier = statement.moduleSpecifier.text;
      if (!specifier.startsWith(".")) continue;
      const target = resolveRelative(door.path, specifier, known);
      if (target === null) continue;
      if (target.startsWith(`${door.folder}/`)) continue;
      // A direct file in an ancestor folder up to the tree's `src` root is
      // shared shape. A sibling folder's file, another owner's file, or any
      // ancestor above the src root is a violation.
      const targetFolder = path.posix.dirname(target);
      const ancestorDirect =
        door.folder.startsWith(`${targetFolder}/`) &&
        treeRoots.some((root) => targetFolder === root || targetFolder.startsWith(`${root}/`));
      if (!ancestorDirect) {
        const key = `${door.path}\u0000${specifier}`;
        if (!seen.has(key)) {
          seen.add(key);
          violations.push({ door: door.path, specifier, target });
        }
      }
    }
  }

  return violations.sort(
    (left, right) => compare(left.door, right.door) || compare(left.specifier, right.specifier),
  );
}

function starExports(files: readonly ParsedFile[]): string[] {
  return files
    .filter((file) =>
      file.ast.statements.some(
        (statement) => ts.isExportDeclaration(statement) && statement.exportClause === undefined,
      ),
    )
    .map((file) => file.path)
    .sort(compare);
}

function packageOf(file: string): string {
  return file.split("/").slice(0, 2).join("/");
}

function exportedDefinitions(files: readonly ParsedFile[]): Definition[] {
  const definitions: Definition[] = [];

  for (const file of files) {
    for (const statement of file.ast.statements) {
      const exported =
        ts.canHaveModifiers(statement) &&
        (ts
          .getModifiers(statement)
          ?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) ??
          false);
      if (!exported) continue;

      if (ts.isTypeAliasDeclaration(statement) || ts.isInterfaceDeclaration(statement)) {
        definitions.push({
          package: packageOf(file.path),
          name: statement.name.text,
          file: file.path,
        });
      } else if (ts.isClassDeclaration(statement) && statement.name !== undefined) {
        definitions.push({
          package: packageOf(file.path),
          name: statement.name.text,
          file: file.path,
        });
      }
    }
  }

  return definitions;
}

function duplicateDefinitions(files: readonly ParsedFile[]): DuplicateDefinition[] {
  const byName = new Map<string, { package: string; name: string; files: string[] }>();

  for (const definition of exportedDefinitions(files)) {
    const key = `${definition.package}\u0000${definition.name}`;
    const entry = byName.get(key) ?? {
      package: definition.package,
      name: definition.name,
      files: [],
    };
    entry.files.push(definition.file);
    byName.set(key, entry);
  }

  return [...byName.values()]
    .filter((entry) => entry.files.length > 1)
    .map((entry) => ({ ...entry, files: entry.files.sort(compare) }))
    .sort((left, right) => compare(left.package, right.package) || compare(left.name, right.name));
}

function testFileImports(files: readonly ParsedFile[]): { file: string; specifier: string }[] {
  const violations: { file: string; specifier: string }[] = [];

  for (const file of files) {
    for (const specifier of staticSpecifiers(file.ast)) {
      if (specifier.startsWith(".") && TEST_IMPORT.test(specifier)) {
        violations.push({ file: file.path, specifier });
      }
    }
  }

  return violations.sort((left, right) => compare(left.file, right.file));
}

const API_FILE = /^(?:packages\/(?:core|cli))\/src\/api\/[^/]+\.ts$/;

/** Every `api/*.ts` statement must be `export … from "…"`; no local code. */
function apiShapeViolations(files: readonly ParsedFile[]): ShapeViolation[] {
  const violations: ShapeViolation[] = [];

  for (const file of files) {
    if (!API_FILE.test(file.path)) continue;
    for (const statement of file.ast.statements) {
      if (ts.isExportDeclaration(statement) && statement.moduleSpecifier !== undefined) continue;
      violations.push({ file: file.path, statement: statement.getText(file.ast) });
    }
  }

  return violations.sort((left, right) => compare(left.file, right.file));
}

const productionFiles = parseSources(collectProductionSources());
const productionTreeRoots = treeSourceRoots().map(toRepoPath);
const svelteImporters = collectSvelteSources();

/**
 * Declared composition roots. `factory/arch/launch.mjs` is outside the analyzed
 * TypeScript set and imports `cli.ts` dynamically by URL, so no static edge
 * exists to measure. Each declaration must name a real door.
 */
const DECLARED_ENTRYPOINTS = [
  {
    path: "factory/arch/src/cli/cli.ts",
    reason: "Composition root loaded by factory/arch/launch.mjs, a non-TS launcher.",
  },
] as const;

/**
 * The measured zero-consumer doors. `test-support` is a test-only surface by
 * design; its consumers are test files, which this guard does not count.
 */
const DOOR_CONSUMER_ALLOWLIST = [
  {
    path: "packages/cli/src/test-support/test-support.ts",
    reason: "Test-only surface by design (its own header says so); test files are its consumers.",
  },
] as const;

/**
 * The measured lower-rank vocabulary re-exports; a sideways or upward edge is
 * a violation, not an allowlist entry.
 */
const RE_EXPORT_ALLOWLIST: readonly { door: string; specifier: string; reason: string }[] = [
  {
    door: "packages/core/src/internal/evidence/evidence.ts",
    specifier: "../../contracts/evidence/evidence.js",
    reason: "Rank-3 evidence surfaces the rank-0 contracts/evidence vocabulary.",
  },
  {
    door: "packages/core/src/internal/execution/failures/failures.ts",
    specifier: "../../../contracts/failures/failures.js",
    reason: "Rank-3 execution surfaces the rank-0 contracts/failures vocabulary.",
  },
  {
    door: "packages/core/src/internal/execution/failures/failures.ts",
    specifier: "../../authoring/policies/policies.js",
    reason: "Rank-3 execution surfaces the rank-1 authoring policy vocabulary.",
  },
  {
    door: "packages/core/src/internal/execution/retry/retry.ts",
    specifier: "../../run-store/summaries/summaries.js",
    reason: "Rank-3 execution surfaces the rank-2 run-store summaries vocabulary.",
  },
  {
    door: "packages/core/src/internal/run-store/artifacts/artifacts.ts",
    specifier: "../../../contracts/events/events.types.js",
    reason: "Rank-2 run-store surfaces the rank-0 contracts/events vocabulary.",
  },
  {
    door: "packages/core/src/internal/run-store/lifecycle/lifecycle.ts",
    specifier: "../../../contracts/trailstep/trailstep.js",
    reason: "Rank-2 run-store surfaces the rank-0 contracts/trailstep vocabulary.",
  },
];

describe("1. door consumers", () => {
  it("every door has a production consumer outside its folder except declared entrypoints and the measured allowlist", () => {
    const measured = doorsWithoutConsumers(
      productionFiles,
      svelteImporters,
      DECLARED_ENTRYPOINTS.map((entry) => entry.path),
    );
    expect(measured).toEqual(DOOR_CONSUMER_ALLOWLIST.map((entry) => entry.path));
    const doors = new Set(collectDoors(productionFiles).map((door) => door.path));
    for (const entry of DECLARED_ENTRYPOINTS) {
      expect(doors.has(entry.path)).toBe(true);
      expect(entry.reason.trim().length).toBeGreaterThan(0);
    }
    for (const entry of DOOR_CONSUMER_ALLOWLIST) {
      expect(entry.reason.trim().length).toBeGreaterThan(0);
    }
  });

  it("fails a fixture door with no consumer and passes outside and Svelte consumers", () => {
    const unimported = parseSources([
      { path: "pkg/src/thing/thing.ts", source: "export const thing = 1;" },
      { path: "pkg/src/other/use.ts", source: "export const other = 1;" },
    ]);
    expect(doorsWithoutConsumers(unimported)).toEqual(["pkg/src/thing/thing.ts"]);

    const imported = parseSources([
      { path: "pkg/src/thing/thing.ts", source: "export const thing = 1;" },
      { path: "pkg/src/other/use.ts", source: 'import { thing } from "../thing/thing.js";' },
      { path: "pkg/src/events/events.ts", source: "export const event = 1;" },
    ]);
    const svelte = [
      { path: "pkg/src/App.svelte", source: '<script>import "./events/events";</script>' },
    ];
    expect(doorsWithoutConsumers(imported, svelte)).toEqual([]);
  });
});

describe("2. door re-export ownership", () => {
  it("every door re-exports only inside its own subtree except the measured lower-rank list", () => {
    const measured = outsideReExports(productionFiles);
    expect(measured.map(({ door, specifier }) => ({ door, specifier }))).toEqual(
      RE_EXPORT_ALLOWLIST.map(({ door, specifier }) => ({ door, specifier })),
    );
    for (const entry of RE_EXPORT_ALLOWLIST) {
      expect(entry.reason.trim().length).toBeGreaterThan(0);
    }
  });

  it("fails a fixture door re-exporting sideways, another owner, or above the tree root", () => {
    const files = parseSources([
      { path: "pkg/src/x/x.ts", source: 'export type {\n  S,\n} from "../c/s.js";' },
      { path: "pkg/src/c/s.ts", source: "export type S = { readonly id: string };" },
      { path: "pkg/src/y/y.ts", source: 'export type { O } from "../o/o.js";' },
      { path: "pkg/src/o/o.ts", source: "export type O = { readonly id: string };" },
      { path: "pkg/src/z/z.ts", source: 'export { root } from "../../root.js";' },
      { path: "pkg/root.ts", source: "export const root = 1;" },
    ]);
    expect(outsideReExports(files, ["pkg/src"]).map((violation) => violation.specifier)).toEqual([
      "../c/s.js",
      "../o/o.js",
      "../../root.js",
    ]);
  });

  it("passes fixture doors re-exporting inside their folder or an ancestor's direct file", () => {
    const sameFolder = parseSources([
      { path: "pkg/src/thing/thing.ts", source: 'export type { Part } from "./part.js";' },
      { path: "pkg/src/thing/part.ts", source: "export type Part = { readonly id: string };" },
    ]);
    expect(outsideReExports(sameFolder)).toEqual([]);

    const ancestor = parseSources([
      { path: "pkg/src/thing/thing.ts", source: 'export { id } from "../identifier.js";' },
      { path: "pkg/src/identifier.ts", source: "export const id = 1;" },
    ]);
    expect(outsideReExports(ancestor, ["pkg/src"])).toEqual([]);
  });
});

describe("3. no star exports", () => {
  it("no analyzed production file uses export *, proved by a fixture", () => {
    expect(starExports(productionFiles)).toEqual([]);
    const files = parseSources([
      { path: "pkg/src/a.ts", source: 'export * from "./b.js";' },
      { path: "pkg/src/c.ts", source: 'export type * from "./b.js";' },
      { path: "pkg/src/d.ts", source: 'export type { B } from "./b.js";' },
    ]);
    expect(starExports(files)).toEqual(["pkg/src/a.ts", "pkg/src/c.ts"]);
  });
});

describe("4. duplicate exported definitions", () => {
  it("no exported type, interface, or class name is defined twice in one package", () => {
    expect(duplicateDefinitions(productionFiles)).toEqual([]);
    const files = parseSources([
      { path: "pkg/src/a.ts", source: "export type Same = { readonly a: string };" },
      { path: "pkg/src/b.ts", source: "export interface Same { readonly b: string }" },
      { path: "pkg/src/c.ts", source: 'export type { Alone } from "./alone.js";' },
      { path: "pkg/src/alone.ts", source: "export type Alone = { readonly id: string };" },
    ]);
    expect(duplicateDefinitions(files)).toEqual([
      { package: "pkg/src", name: "Same", files: ["pkg/src/a.ts", "pkg/src/b.ts"] },
    ]);

    const crossPackage = parseSources([
      { path: "packages/a/src/a.ts", source: "export type Same = { readonly a: string };" },
      { path: "packages/b/src/b.ts", source: "export type Same = { readonly b: string };" },
    ]);
    expect(duplicateDefinitions(crossPackage)).toEqual([]);
  });
});

describe("5. production imports of test files", () => {
  it("no production file imports a *.test.ts module, proved by a fixture", () => {
    expect(testFileImports(productionFiles)).toEqual([]);
    const files = parseSources([
      { path: "pkg/src/a.ts", source: 'import { helper } from "./a.test.js";' },
      { path: "pkg/src/b.ts", source: 'export { helper } from "./b.test.ts";' },
      { path: "pkg/src/c.ts", source: 'import { value } from "./c.js";' },
    ]);
    expect(testFileImports(files).map((violation) => violation.specifier)).toEqual([
      "./a.test.js",
      "./b.test.ts",
    ]);
  });
});

describe("6. api surface statements", () => {
  it("every api/*.ts file is export-only, proved by local-declaration fixtures", () => {
    expect(apiShapeViolations(productionFiles)).toEqual([]);
    const files = parseSources([
      { path: "packages/core/src/api/good.ts", source: 'export type { A } from "../a/a.js";' },
      { path: "packages/core/src/api/constant.ts", source: "export const A = 1;" },
      { path: "packages/cli/src/api/side-effect.ts", source: 'import "../setup.js";' },
    ]);
    expect(apiShapeViolations(files).map((violation) => violation.file)).toEqual([
      "packages/cli/src/api/side-effect.ts",
      "packages/core/src/api/constant.ts",
    ]);
  });
});

const WORKSPACE_GLOBS = ["packages/*", "factory/*"] as const;

/** Every workspace package root (`<owner>/<name>`), from the declared workspace globs. */
function workspacePackageRoots(): readonly string[] {
  const roots: string[] = [];
  for (const glob of WORKSPACE_GLOBS) {
    const owner = glob.replace("/*", "");
    for (const entry of readdirSync(path.join(REPO_ROOT, owner), { withFileTypes: true })) {
      if (!entry.isDirectory() || IGNORED_FOLDERS.has(entry.name)) continue;
      if (existsSync(path.join(REPO_ROOT, owner, entry.name, "package.json"))) {
        roots.push(`${owner}/${entry.name}`);
      }
    }
  }
  return roots.sort(compare);
}

/** Every TS file a package owns, tests included: the cross-package seam covers both. */
function collectPackageSources(packages: readonly string[]): readonly ParsedFile[] {
  const sources: SourceText[] = [];
  for (const pkg of packages) {
    for (const absolute of walk(path.join(REPO_ROOT, pkg), (name) =>
      (SOURCE_EXTENSIONS as readonly string[]).includes(path.extname(name)),
    )) {
      sources.push({ path: toRepoPath(absolute), source: readFileSync(absolute, "utf8") });
    }
  }
  return parseSources(sources.sort((left, right) => compare(left.path, right.path)));
}

/** `import("...")` specifiers too: a dynamic reach into a package's `src` is the same edge. */
function importSpecifiers(ast: ts.SourceFile): string[] {
  const specifiers = staticSpecifiers(ast);
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      const argument = node.arguments[0];
      if (
        node.arguments.length === 1 &&
        argument !== undefined &&
        ts.isStringLiteralLike(argument)
      ) {
        specifiers.push(argument.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);
  return specifiers;
}

type CrossPackageSourceImport = { file: string; specifier: string; target: string; owner: string };

/** A relative specifier inside another workspace package's `src/` bypasses its public surface. */
function crossPackageSourceImports(
  files: readonly ParsedFile[],
  packages: readonly string[],
): CrossPackageSourceImport[] {
  const violations: CrossPackageSourceImport[] = [];
  for (const file of files) {
    const importerPackage = packageOf(file.path);
    for (const specifier of importSpecifiers(file.ast)) {
      if (!specifier.startsWith(".")) continue;
      const target = path.posix.normalize(
        path.posix.join(path.posix.dirname(file.path), specifier),
      );
      const owner = packages.find(
        (candidate) =>
          candidate !== importerPackage &&
          (target === `${candidate}/src` || target.startsWith(`${candidate}/src/`)),
      );
      if (owner !== undefined) violations.push({ file: file.path, specifier, target, owner });
    }
  }
  return violations.sort(
    (left, right) => compare(left.file, right.file) || compare(left.specifier, right.specifier),
  );
}

describe("7. cross-package source imports", () => {
  it("no package file imports another workspace package's src/ tree, proved by fixtures", () => {
    const packages = ["packages/a", "packages/b"];

    const reachIn = parseSources([
      {
        path: "packages/a/test/a.test.ts",
        source: 'import { thing } from "../../b/src/thing/thing.js";',
      },
      {
        path: "packages/a/src/use.ts",
        source: 'const lazy = () => import("../../b/src/thing/thing.js");',
      },
    ]);
    expect(
      crossPackageSourceImports(reachIn, packages).map(({ file, specifier }) => ({
        file,
        specifier,
      })),
    ).toEqual([
      { file: "packages/a/src/use.ts", specifier: "../../b/src/thing/thing.js" },
      { file: "packages/a/test/a.test.ts", specifier: "../../b/src/thing/thing.js" },
    ]);

    const legit = parseSources([
      { path: "packages/a/src/use.ts", source: 'import { thing } from "../src/thing/thing.js";' },
      { path: "packages/a/test/a.test.ts", source: 'import { b } from "@scope/b";' },
      {
        path: "packages/a/test/decls.test.ts",
        source: 'import type { B } from "../../b/dist/index.js";',
      },
    ]);
    expect(crossPackageSourceImports(legit, packages)).toEqual([]);
  });

  it("the real repo has no cross-package src import in production or test files", () => {
    const packages = workspacePackageRoots();
    expect(packages).toContain("packages/mcp");
    expect(packages).toContain("factory/arch");
    // The scan covers exactly the declared workspace globs; a new glob must
    // widen this guard rather than silently escape it.
    const workspace = readFileSync(path.join(REPO_ROOT, "pnpm-workspace.yaml"), "utf8");
    for (const glob of WORKSPACE_GLOBS) expect(workspace).toContain(`"${glob}"`);
    expect(crossPackageSourceImports(collectPackageSources(packages), packages)).toEqual([]);
  });
});
