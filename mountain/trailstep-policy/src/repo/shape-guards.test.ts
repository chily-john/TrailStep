import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  type CollectedSpecifier,
  collectSpecifiers,
  type EdgeKind,
  findRepoRoot,
  treeManifest,
  workspacePackageDirectories,
} from "@mountain/arch";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { manifest, TREES } from "../trailstep-manifest.js";

/**
 * Cheap repo-shape guards: tests, not new rules. Each guard runs over the real
 * production set and is proved by a positive fixture (the defect is caught)
 * and a negative fixture (the clean shape passes). The literal allowlists
 * below are measurements, not policy: every entry carries its measured reason.
 *
 * Specifiers come from the canonical engine collector, so literal dynamic
 * `import()` calls, import attributes, and `import("…").T` type references
 * count for the same reasons the scorecard sees them. The local walk only
 * labels an edge's form; it never re-decides whether a specifier counts.
 */

const REPO_ROOT = findRepoRoot();

const SOURCE_EXTENSIONS = [".ts", ".tsx", ".mts", ".cts"] as const;
/**
 * Script-block SFCs outside the analyzed TypeScript set. `.vue` is listed even
 * though the repo has no Vue SFC today: the collector is extension-driven, so a
 * new SFC language joins one list instead of hiding its imports. Markdown is
 * deliberately absent: it has no import edge syntax, and its links are not
 * module resolution.
 */
const SFC_EXTENSIONS = [".svelte", ".vue"] as const;
const FIXTURE_FOLDERS = new Set(["fixtures", "__fixtures__"]);
const IGNORED_FOLDERS = new Set(["node_modules", "dist", ".turbo"]);
/**
 * Generated at a package root (`<pkg>/coverage`), never deeper. Skipping the
 * name at every depth hid `mountain/arch/src/arch/coverage/`, a real analyzed
 * source folder (and a door), from these guards.
 */
const GENERATED_ROOT_FOLDERS = new Set(["coverage"]);
/** A test/spec source, whatever its extension: collection and import detection share it. */
const TEST_SUFFIX = /\.(?:test|spec)\.[cm]?[jt]sx?$/;

interface SourceText {
  readonly path: string;
  readonly source: string;
}

interface ParsedFile extends SourceText {
  readonly ast: ts.SourceFile;
}

type ScriptForm = "static" | "dynamic" | "type-reference";

/** One module reference, with the collector's kind and the statement form that produced it. */
type ModuleRef = {
  readonly file: string;
  readonly specifier: string;
  readonly kind: EdgeKind;
  readonly form: ScriptForm;
};

/** A door: `<folder>/<folder>.ts` plus its owner folder (repo-relative, `/`-separated). */
type Door = { path: string; folder: string };
type DoorConsumerEdge = {
  readonly door: string;
  readonly importer: string;
  readonly specifier: string;
  readonly kind: EdgeKind;
  readonly form: ScriptForm;
};
type OutsideReExport = { door: string; specifier: string; target: string; allowed: string };
type Definition = { package: string; name: string; file: string };
type DuplicateDefinition = { package: string; name: string; files: readonly string[] };
type ShapeViolation = { file: string; statement: string };
type CrossPackageSourceImport = { file: string; specifier: string; target: string; owner: string };
type PublicSurface = { readonly tree: string; readonly root: string; readonly folder: string };
type ApiSurfaceEntry = { readonly tree: string; readonly file: string };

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

/**
 * Recursive file walk. Symlinks are skipped (the walk only descends into real
 * directories); the workspace has none today, so the analyzed set is complete.
 */
function walk(directory: string, accept: (name: string) => boolean, depth = 0): string[] {
  const found: string[] = [];
  const entries = readdirSync(directory, { withFileTypes: true });

  for (const entry of entries) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      const generated = depth === 0 && GENERATED_ROOT_FOLDERS.has(entry.name);
      if (!generated && !IGNORED_FOLDERS.has(entry.name) && !FIXTURE_FOLDERS.has(entry.name)) {
        found.push(...walk(full, accept, depth + 1));
      }
    } else if (entry.isFile() && accept(entry.name)) {
      found.push(full);
    }
  }

  return found;
}

/** Every workspace package root, from the single workspace-layout reader. */
function workspacePackageRoots(): readonly string[] {
  return workspacePackageDirectories(REPO_ROOT).slice().sort(compare);
}

/** One package walk, partitioned into TypeScript sources and SFC importers. */
function collectWorkspaceSources(packages: readonly string[]): {
  readonly ts: readonly SourceText[];
  readonly sfc: readonly SourceText[];
} {
  const tsSources: SourceText[] = [];
  const sfcSources: SourceText[] = [];

  for (const pkg of packages) {
    const accepted = walk(path.join(REPO_ROOT, pkg), (name) => {
      const extension = path.extname(name);
      return (
        (SOURCE_EXTENSIONS as readonly string[]).includes(extension) ||
        (SFC_EXTENSIONS as readonly string[]).includes(extension)
      );
    });

    for (const absolute of accepted) {
      const entry = { path: toRepoPath(absolute), source: readFileSync(absolute, "utf8") };
      if ((SFC_EXTENSIONS as readonly string[]).includes(path.extname(entry.path))) {
        sfcSources.push(entry);
      } else {
        tsSources.push(entry);
      }
    }
  }

  const byPath = (left: SourceText, right: SourceText): number => compare(left.path, right.path);
  return { ts: tsSources.sort(byPath), sfc: sfcSources.sort(byPath) };
}

function parseFile(entry: SourceText): ParsedFile {
  return {
    ...entry,
    ast: ts.createSourceFile(
      entry.path,
      entry.source,
      ts.ScriptTarget.Latest,
      true,
      entry.path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    ),
  };
}

function parseSources(sources: readonly SourceText[]): readonly ParsedFile[] {
  return sources.map(parseFile);
}

/**
 * The form of every specifier-bearing statement, keyed by the same 1-based
 * line/column the collector reports. The collector owns whether a specifier
 * counts; this map only distinguishes a static edge from a literal dynamic
 * `import()` and from an `import("…").T` type reference.
 */
function formsOf(ast: ts.SourceFile): ReadonlyMap<string, ScriptForm> {
  const forms = new Map<string, ScriptForm>();
  const mark = (node: ts.Node, form: ScriptForm): void => {
    const position = ast.getLineAndCharacterOfPosition(node.getStart(ast));
    forms.set(`${position.line + 1}:${position.character + 1}`, form);
  };

  const visit = (node: ts.Node): void => {
    if (
      ts.isImportDeclaration(node) ||
      (ts.isExportDeclaration(node) && node.moduleSpecifier !== undefined)
    ) {
      mark(node, "static");
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length >= 1
    ) {
      mark(node, "dynamic");
    } else if (ts.isImportTypeNode(node)) {
      mark(node, "type-reference");
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);

  return forms;
}

function toModuleRefs(
  file: string,
  collected: readonly CollectedSpecifier[],
  forms: ReadonlyMap<string, ScriptForm>,
): readonly ModuleRef[] {
  return collected.map((reference) => ({
    file,
    specifier: reference.specifier,
    kind: reference.kind,
    form: forms.get(`${reference.line}:${reference.column}`) ?? "static",
  }));
}

function moduleRefs(file: ParsedFile): readonly ModuleRef[] {
  return toModuleRefs(file.path, collectSpecifiers(file.path, file.source), formsOf(file.ast));
}

/** `<script>` bodies of an SFC; the template is markup, not module syntax. */
function sfcScripts(source: string): readonly string[] {
  const scripts: string[] = [];
  for (const match of source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)) {
    scripts.push(match[1] ?? "");
  }
  return scripts;
}

/**
 * Imports and re-exports inside an SFC's script blocks. The parser sees the
 * script only, so template markup can neither produce nor hide an edge.
 */
function sfcRefs(entry: SourceText): readonly ModuleRef[] {
  const refs: ModuleRef[] = [];

  let index = 0;
  for (const script of sfcScripts(entry.source)) {
    const parseName = `${entry.path}#script${index}.ts`;
    index += 1;
    const ast = ts.createSourceFile(
      parseName,
      script,
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.TS,
    );
    refs.push(...toModuleRefs(entry.path, collectSpecifiers(parseName, script), formsOf(ast)));
  }

  return refs;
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
function collectDoors(paths: readonly string[]): readonly Door[] {
  return paths
    .filter((file) => {
      if (!file.endsWith(".ts") || TEST_SUFFIX.test(file)) return false;
      const folder = path.posix.dirname(file);
      const stem = path.posix.basename(file, ".ts");
      return stem === path.posix.basename(folder) && !isUnderApi(file);
    })
    .map((file) => ({ path: file, folder: path.posix.dirname(file) }))
    .sort((left, right) => compare(left.path, right.path));
}

/**
 * Every outside edge into a door. A door's own folder is its implementation, so
 * an import from a sibling file there is not evidence the door is reachable from
 * elsewhere. Static imports, literal dynamic imports, and `import("…").T` type
 * references all count; the edge keeps its kind and form.
 */
function doorConsumerEdges(
  refs: readonly ModuleRef[],
  known: ReadonlySet<string>,
): readonly DoorConsumerEdge[] {
  const doors = new Set(collectDoors([...known]).map((door) => door.path));
  const edges: DoorConsumerEdge[] = [];
  const seen = new Set<string>();

  for (const reference of refs) {
    const door = resolveRelative(reference.file, reference.specifier, known);
    if (door === null || !doors.has(door)) continue;
    if (path.posix.dirname(reference.file) === path.posix.dirname(door)) continue;

    const edge: DoorConsumerEdge = {
      door,
      importer: reference.file,
      specifier: reference.specifier,
      kind: reference.kind,
      form: reference.form,
    };
    const key = [edge.door, edge.importer, edge.specifier, edge.kind, edge.form].join("\u0000");
    if (seen.has(key)) continue;
    seen.add(key);
    edges.push(edge);
  }

  return edges.sort(
    (left, right) =>
      compare(left.door, right.door) ||
      compare(left.importer, right.importer) ||
      compare(left.specifier, right.specifier),
  );
}

function doorsWithoutConsumers(
  edges: readonly DoorConsumerEdge[],
  known: ReadonlySet<string>,
  declaredEntrypoints: readonly string[] = [],
): string[] {
  const doors = collectDoors([...known]);
  const consumed = new Set(edges.map((edge) => edge.door));

  // A declared composition root is consumed by its process launcher, even when
  // that launcher is outside the analyzed set and uses a dynamic import.
  for (const entrypoint of declaredEntrypoints) {
    if (doors.some((door) => door.path === entrypoint)) consumed.add(entrypoint);
  }

  return doors
    .map((door) => door.path)
    .filter((door) => !consumed.has(door))
    .sort(compare);
}

function outsideReExports(
  files: readonly ParsedFile[],
  treeRoots: readonly string[] = productionTreeRoots,
): OutsideReExport[] {
  const known = new Set(files.map((file) => file.path));
  const byPath = new Map(files.map((file) => [file.path, file]));
  const violations: OutsideReExport[] = [];
  const seen = new Set<string>();

  for (const door of collectDoors(files.map((file) => file.path))) {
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
      const treeRoot = treeRoots.find(
        (root) => door.folder === root || door.folder.startsWith(`${root}/`),
      );
      const ancestorDirect =
        door.folder.startsWith(`${targetFolder}/`) &&
        treeRoots.some((root) => targetFolder === root || targetFolder.startsWith(`${root}/`));
      if (!ancestorDirect) {
        const key = `${door.path}\u0000${specifier}`;
        if (!seen.has(key)) {
          seen.add(key);
          violations.push({
            door: door.path,
            specifier,
            target,
            allowed: `own folder ${door.folder}/ plus direct files in ancestors up to ${
              treeRoot ?? "(no declared tree root)"
            }`,
          });
        }
      }
    }
  }

  return violations.sort(
    (left, right) => compare(left.door, right.door) || compare(left.specifier, right.specifier),
  );
}

/**
 * `export *`, `export type *`, and `export * as ns` each erase the public
 * surface, so every form is a violation.
 */
function starExports(files: readonly ParsedFile[]): string[] {
  return files
    .filter((file) =>
      file.ast.statements.some(
        (statement) =>
          ts.isExportDeclaration(statement) &&
          (statement.exportClause === undefined || ts.isNamespaceExport(statement.exportClause)),
      ),
    )
    .map((file) => file.path)
    .sort(compare);
}

function packageOf(file: string): string {
  return file.split("/").slice(0, 2).join("/");
}

/**
 * Exported names that must be unique inside a package. Enums and namespaces are
 * declaration kinds with a type/value name; `export const`/`function` are
 * ordinary value names and may repeat across modules.
 */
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

      if (
        ts.isTypeAliasDeclaration(statement) ||
        ts.isInterfaceDeclaration(statement) ||
        ts.isEnumDeclaration(statement)
      ) {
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
      } else if (ts.isModuleDeclaration(statement) && ts.isIdentifier(statement.name)) {
        // `declare module "x"` has a string name and is ambient, not a namespace.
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

/**
 * A relative import or re-export whose specifier names a test/spec module. The
 * repo writes NodeNext `.js` specifiers, so the specifier suffix is the
 * resolved target's suffix; `test-support` is a name, not a test suffix.
 */
function testFileImports(refs: readonly ModuleRef[]): { file: string; specifier: string }[] {
  const violations: { file: string; specifier: string }[] = [];

  for (const reference of refs) {
    if (reference.specifier.startsWith(".") && TEST_SUFFIX.test(reference.specifier)) {
      violations.push({ file: reference.file, specifier: reference.specifier });
    }
  }

  return violations.sort(
    (left, right) => compare(left.file, right.file) || compare(left.specifier, right.specifier),
  );
}

/** Direct call sites of one function name across a set of parsed files. */
function directCallSites(files: readonly ParsedFile[], functionName: string): string[] {
  const sites = new Set<string>();
  for (const file of files) {
    const visit = (node: ts.Node): void => {
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === functionName
      ) {
        sites.add(file.path);
      }
      ts.forEachChild(node, visit);
    };
    visit(file.ast);
  }
  return [...sites].sort(compare);
}

/** The registry is the source of truth for every tree's public-surface folder. */
const PUBLIC_SURFACES: readonly PublicSurface[] = TREES.map((tree) => ({
  tree: tree.id,
  root: tree.root,
  folder: treeManifest(manifest, tree).conventions.publicSurfaceFolder,
}));

/** core/cli put the surface under `src/`; the tree root is also scanned for the other shape. */
function apiSurfaceDirectories(surface: PublicSurface): readonly string[] {
  return [`${surface.root}/${surface.folder}`, `${surface.root}/src/${surface.folder}`];
}

function apiSurfaceEntries(
  files: readonly ParsedFile[],
  surfaces: readonly PublicSurface[],
): readonly ApiSurfaceEntry[] {
  const treeByFolder = new Map<string, string>();
  for (const surface of surfaces) {
    for (const base of apiSurfaceDirectories(surface)) treeByFolder.set(base, surface.tree);
  }

  const entries: ApiSurfaceEntry[] = [];
  for (const file of files) {
    const tree = treeByFolder.get(path.posix.dirname(file.path));
    if (tree !== undefined) entries.push({ tree, file: file.path });
  }

  return entries.sort(
    (left, right) => compare(left.tree, right.tree) || compare(left.file, right.file),
  );
}

/** Every `api/*.ts` statement must be `export … from "…"`; no local code or side effects. */
function apiShapeViolations(
  files: readonly ParsedFile[],
  surfaces: readonly PublicSurface[],
): ShapeViolation[] {
  const apiFiles = new Set(apiSurfaceEntries(files, surfaces).map((entry) => entry.file));
  const violations: ShapeViolation[] = [];

  for (const file of files) {
    if (!apiFiles.has(file.path)) continue;
    for (const statement of file.ast.statements) {
      if (ts.isExportDeclaration(statement) && statement.moduleSpecifier !== undefined) continue;
      violations.push({ file: file.path, statement: statement.getText(file.ast) });
    }
  }

  return violations.sort((left, right) => compare(left.file, right.file));
}

/** Reads each tree's declared public folder from disk: the registry, not a core/cli pair. */
function collectApiFiles(): readonly ParsedFile[] {
  const parsed = new Map(productionFiles.map((file) => [file.path, file]));
  const files: ParsedFile[] = [];

  for (const surface of PUBLIC_SURFACES) {
    for (const base of apiSurfaceDirectories(surface)) {
      const absolute = path.join(REPO_ROOT, base);
      if (!existsSync(absolute)) continue;
      for (const entry of readdirSync(absolute, { withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith(".ts") || TEST_SUFFIX.test(entry.name))
          continue;
        const repoPath = `${base}/${entry.name}`;
        files.push(
          parsed.get(repoPath) ??
            parseFile({
              path: repoPath,
              source: readFileSync(path.join(absolute, entry.name), "utf8"),
            }),
        );
      }
    }
  }

  return files.sort((left, right) => compare(left.path, right.path));
}

/** A relative specifier inside another workspace package's `src/` bypasses its public surface. */
function crossPackageSourceImports(
  refs: readonly ModuleRef[],
  packages: readonly string[],
): CrossPackageSourceImport[] {
  const violations: CrossPackageSourceImport[] = [];

  for (const reference of refs) {
    if (!reference.specifier.startsWith(".")) continue;
    const importerPackage = packageOf(reference.file);
    const target = path.posix.normalize(
      path.posix.join(path.posix.dirname(reference.file), reference.specifier),
    );
    const owner = packages.find(
      (candidate) =>
        candidate !== importerPackage &&
        (target === `${candidate}/src` || target.startsWith(`${candidate}/src/`)),
    );
    if (owner !== undefined) {
      violations.push({
        file: reference.file,
        specifier: reference.specifier,
        target,
        owner,
      });
    }
  }

  return violations.sort(
    (left, right) => compare(left.file, right.file) || compare(left.specifier, right.specifier),
  );
}

/**
 * A relative `new URL("../…", import.meta.url)` source reference is the same
 * reach-in as a relative module specifier. The old provider tests loaded
 * `../../core/src/index.ts` through `new URL(...)` inside a dynamic import, so
 * the specifier collector never saw the path and guard 7 missed it.
 */
function crossPackageSourceUrlImports(
  files: readonly ParsedFile[],
  packages: readonly string[],
): CrossPackageSourceImport[] {
  const violations: CrossPackageSourceImport[] = [];

  for (const file of files) {
    const visit = (node: ts.Node): void => {
      if (
        ts.isNewExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "URL" &&
        node.arguments !== undefined &&
        node.arguments.length >= 2
      ) {
        const specifierNode = node.arguments[0];
        if (
          specifierNode !== undefined &&
          (ts.isStringLiteral(specifierNode) || ts.isNoSubstitutionTemplateLiteral(specifierNode))
        ) {
          const specifier = specifierNode.text;
          if (specifier.startsWith(".")) {
            const importerPackage = packageOf(file.path);
            const target = path.posix.normalize(
              path.posix.join(path.posix.dirname(file.path), specifier),
            );
            const owner = packages.find(
              (candidate) =>
                candidate !== importerPackage &&
                (target === `${candidate}/src` || target.startsWith(`${candidate}/src/`)),
            );
            if (owner !== undefined) {
              violations.push({
                file: file.path,
                specifier,
                target,
                owner,
              });
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(file.ast);
  }

  return violations.sort(
    (left, right) => compare(left.file, right.file) || compare(left.specifier, right.specifier),
  );
}

const PACKAGES = workspacePackageRoots();
const WORKSPACE = collectWorkspaceSources(PACKAGES);
const packageFiles = parseSources(WORKSPACE.ts);
const sfcImporters = WORKSPACE.sfc.flatMap(sfcRefs);
const productionTreeRoots = treeSourceRoots().map(toRepoPath);

/**
 * The production set is the package parse filtered to tree `src` roots and
 * non-test files. Guard 7 asserts every tree `src` root is a package `src`, so
 * the filter cannot silently drop a production file from guards 1-6.
 */
function isProductionPath(file: string): boolean {
  return !TEST_SUFFIX.test(file) && productionTreeRoots.some((root) => file.startsWith(`${root}/`));
}

const productionFiles = packageFiles.filter((file) => isProductionPath(file.path));
const productionPaths = new Set(productionFiles.map((file) => file.path));
const packageRefs = packageFiles.flatMap(moduleRefs);
const productionRefs = packageRefs.filter((ref) => productionPaths.has(ref.file));
const doorEdges = doorConsumerEdges([...productionRefs, ...sfcImporters], productionPaths);

/**
 * Declared composition roots. `mountain/arch/launch.mjs` is outside the analyzed
 * TypeScript set and imports `cli.ts` dynamically by URL, so no static edge
 * exists to measure. Each declaration must name a real door.
 */
const DECLARED_ENTRYPOINTS = [
  {
    path: "mountain/arch/src/cli/cli.ts",
    reason: "Composition root loaded by mountain/arch/launch.mjs, a non-TS launcher.",
  },
] as const;

/**
 * The measured zero-consumer doors. `test-support` is a test-only surface by
 * design; its consumers are test files, which this guard does not count.
 */
const DOOR_CONSUMER_ALLOWLIST = [
  {
    path: "engine/cli/src/test-support/test-support.ts",
    reason: "Test-only surface by design (its own header says so); test files are its consumers.",
  },
  {
    path: "mountain/trailstep-policy/src/artifacts/artifacts.ts",
    reason:
      "Policy-pack compatibility door over artifact writers; consumed by the launcher and policy tests.",
  },
  {
    path: "mountain/trailstep-policy/src/dead-code/dead-code.ts",
    reason:
      "Policy-pack dead-code data door; its TrailStep-only review table and supplements are consumed by the policy launcher.",
  },
  {
    path: "mountain/trailstep-policy/src/pins/pins.ts",
    reason:
      "Policy-pack pin diagnostics door; consumed dynamically by the TrailStep policy launcher outside the analyzed TS graph.",
  },
  {
    path: "mountain/trailstep-policy/src/rules/rules.ts",
    reason:
      "Policy-pack rule registry door; its repo-shape rules are consumed by the TrailStep policy launcher.",
  },
] as const;

/**
 * The measured lower-rank vocabulary re-exports; a sideways or upward edge is
 * a violation, not an allowlist entry.
 */
const RE_EXPORT_ALLOWLIST: readonly { door: string; specifier: string; reason: string }[] = [
  {
    door: "engine/core/src/internal/execution/failures/failures.ts",
    specifier: "../../../contracts/failures/failures.js",
    reason: "Rank-3 execution surfaces the rank-0 contracts/failures vocabulary.",
  },
  {
    door: "engine/core/src/internal/execution/retry/retry.ts",
    specifier: "../../run-store/summaries/summaries.js",
    reason: "Rank-3 execution surfaces the rank-2 run-store summaries vocabulary.",
  },
  {
    door: "engine/core/src/internal/run-store/artifacts/artifacts.ts",
    specifier: "../../../contracts/events/events.types.js",
    reason: "Rank-2 run-store surfaces the rank-0 contracts/events vocabulary.",
  },
  {
    door: "engine/core/src/internal/run-store/run-state/run-state.ts",
    specifier: "../../../contracts/run-state/run-state.types.js",
    reason: "Rank-2 run-store run-state door surfaces the rank-0 contracts/run-state vocabulary.",
  },
];

describe("1. door consumers", () => {
  it("every door has a production consumer outside its folder except declared entrypoints and the measured allowlist", () => {
    const measured = doorsWithoutConsumers(
      doorEdges,
      productionPaths,
      DECLARED_ENTRYPOINTS.map((entry) => entry.path),
    );
    expect(measured).toEqual(DOOR_CONSUMER_ALLOWLIST.map((entry) => entry.path));

    const doors = new Set(collectDoors([...productionPaths]).map((door) => door.path));
    for (const entry of DECLARED_ENTRYPOINTS) {
      expect(doors.has(entry.path)).toBe(true);
      expect(entry.reason.trim().length).toBeGreaterThan(0);
    }
    for (const entry of DOOR_CONSUMER_ALLOWLIST) {
      expect(doors.has(entry.path)).toBe(true);
      expect(entry.reason.trim().length).toBeGreaterThan(0);
    }

    // The dynamic-import and import-type walks are exercised on the real repo,
    // not only in fixtures.
    expect(doorEdges.some((edge) => edge.form === "dynamic")).toBe(true);
    expect(doorEdges.some((edge) => edge.form === "type-reference")).toBe(true);

    // A blanket "coverage" folder skip used to hide this real analyzed door.
    expect(doors.has("mountain/arch/src/arch/coverage/coverage.ts")).toBe(true);
    expect(
      doorEdges.some((edge) => edge.door === "mountain/arch/src/arch/coverage/coverage.ts"),
    ).toBe(true);

    // The SFC script-block walk sees the dashboard's real importer.
    expect(WORKSPACE.sfc.map((file) => file.path)).toContain("engine/dashboard/src/App.svelte");
    expect(sfcImporters.length).toBeGreaterThan(0);
  });

  it("fails a fixture door with no consumer and passes outside and Svelte consumers", () => {
    const unimported = parseSources([
      { path: "pkg/src/thing/thing.ts", source: "export const thing = 1;" },
      { path: "pkg/src/thing/helper.ts", source: 'import { thing } from "./thing.js";' },
      { path: "pkg/src/other/use.ts", source: "export const other = 1;" },
    ]);
    const unimportedKnown = new Set(unimported.map((file) => file.path));
    expect(
      doorsWithoutConsumers(
        doorConsumerEdges(unimported.flatMap(moduleRefs), unimportedKnown),
        unimportedKnown,
      ),
    ).toEqual(["pkg/src/thing/thing.ts"]);

    const imported = parseSources([
      { path: "pkg/src/events/events.ts", source: "export const event = 1;" },
    ]);
    const svelte = [
      {
        path: "pkg/src/App.svelte",
        source: '<script lang="ts">\nimport "./events/events";\n</script>',
      },
    ];
    const known = new Set(imported.map((file) => file.path));
    expect(
      doorsWithoutConsumers(
        doorConsumerEdges([...imported.flatMap(moduleRefs), ...svelte.flatMap(sfcRefs)], known),
        known,
      ),
    ).toEqual([]);
  });

  it("counts literal dynamic imports and import(...) types as consumers, with their edge kind", () => {
    const files = parseSources([
      { path: "pkg/src/door/door.ts", source: "export type Door = { readonly id: string };" },
      {
        path: "pkg/src/use-dynamic.ts",
        source: 'export const load = () => import("./door/door.js");',
      },
      { path: "pkg/src/use-type.ts", source: 'export type Lazy = import("./door/door.js").Door;' },
    ]);
    const known = new Set(files.map((file) => file.path));
    const edges = doorConsumerEdges(files.flatMap(moduleRefs), known);

    expect(edges.map(({ door, importer, kind, form }) => ({ door, importer, kind, form }))).toEqual(
      [
        {
          door: "pkg/src/door/door.ts",
          importer: "pkg/src/use-dynamic.ts",
          kind: "value",
          form: "dynamic",
        },
        {
          door: "pkg/src/door/door.ts",
          importer: "pkg/src/use-type.ts",
          kind: "type",
          form: "type-reference",
        },
      ],
    );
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

  it("fails a fixture door re-exporting sideways, another package, or above the tree root", () => {
    const files = parseSources([
      { path: "pkg/src/x/x.ts", source: 'export type { S } from "../c/s.js";' },
      { path: "pkg/src/c/s.ts", source: "export type S = { readonly id: string };" },
      { path: "pkg/src/y/y.ts", source: 'export type { O } from "../../../other/src/o/o.js";' },
      { path: "other/src/o/o.ts", source: "export type O = { readonly id: string };" },
      { path: "pkg/src/z/z.ts", source: 'export { root } from "../../root.js";' },
      { path: "pkg/root.ts", source: "export const root = 1;" },
    ]);
    const violations = outsideReExports(files, ["pkg/src"]);

    expect(violations.map(({ door, specifier }) => ({ door, specifier }))).toEqual([
      { door: "pkg/src/x/x.ts", specifier: "../c/s.js" },
      { door: "pkg/src/y/y.ts", specifier: "../../../other/src/o/o.js" },
      { door: "pkg/src/z/z.ts", specifier: "../../root.js" },
    ]);
    // The failure names the allowed set, so the rule is visible without the allowlist.
    expect(violations[0]?.allowed).toBe(
      "own folder pkg/src/x/ plus direct files in ancestors up to pkg/src",
    );
  });

  it("passes fixture doors re-exporting inside their folder, a child folder, or an ancestor's direct file", () => {
    const sameFolder = parseSources([
      { path: "pkg/src/thing/thing.ts", source: 'export type { Part } from "./part.js";' },
      { path: "pkg/src/thing/part.ts", source: "export type Part = { readonly id: string };" },
    ]);
    expect(outsideReExports(sameFolder)).toEqual([]);

    const child = parseSources([
      { path: "pkg/src/thing/thing.ts", source: 'export type { Child } from "./child/child.js";' },
      {
        path: "pkg/src/thing/child/child.ts",
        source: "export type Child = { readonly id: string };",
      },
    ]);
    expect(outsideReExports(child)).toEqual([]);

    const ancestor = parseSources([
      { path: "pkg/src/thing/thing.ts", source: 'export { id } from "../identifier.js";' },
      { path: "pkg/src/identifier.ts", source: "export const id = 1;" },
    ]);
    expect(outsideReExports(ancestor, ["pkg/src"])).toEqual([]);

    // The real tolerated case: a door may surface a direct file one folder up,
    // not only one placed at the tree `src` root.
    const runStore = parseSources([
      {
        path: "pkg/src/run-store/artifacts/artifacts.ts",
        source: 'export { isReservedRunsRootEntry } from "../run-identifier.js";',
      },
      {
        path: "pkg/src/run-store/run-identifier.ts",
        source: "export const isReservedRunsRootEntry = 1;",
      },
    ]);
    expect(outsideReExports(runStore, ["pkg/src"])).toEqual([]);
  });
});

describe("3. no star exports", () => {
  it("no analyzed production file uses export *, export type *, or export * as ns", () => {
    expect(starExports(productionFiles)).toEqual([]);
    const files = parseSources([
      { path: "pkg/src/a.ts", source: 'export * from "./b.js";' },
      { path: "pkg/src/c.ts", source: 'export type * from "./b.js";' },
      { path: "pkg/src/d.ts", source: 'export * as ns from "./b.js";' },
      { path: "pkg/src/e.ts", source: 'export type { B } from "./b.js";' },
    ]);
    expect(starExports(files)).toEqual(["pkg/src/a.ts", "pkg/src/c.ts", "pkg/src/d.ts"]);
  });
});

describe("4. duplicate exported definitions", () => {
  it("no exported type, interface, class, enum, or namespace name is defined twice in one package", () => {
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

    const widened = parseSources([
      { path: "pkg/src/a.ts", source: "export enum Mode { A }" },
      { path: "pkg/src/b.ts", source: "export const enum Mode { B }" },
      { path: "pkg/src/c.ts", source: "export namespace Space { export const x = 1; }" },
      { path: "pkg/src/d.ts", source: "export namespace Space { export const y = 2; }" },
      { path: "pkg/src/e.ts", source: 'export { Mode } from "./a.js";' },
    ]);
    expect(duplicateDefinitions(widened)).toEqual([
      { package: "pkg/src", name: "Mode", files: ["pkg/src/a.ts", "pkg/src/b.ts"] },
      { package: "pkg/src", name: "Space", files: ["pkg/src/c.ts", "pkg/src/d.ts"] },
    ]);

    const crossPackage = parseSources([
      { path: "packages/a/src/a.ts", source: "export type Same = { readonly a: string };" },
      { path: "packages/b/src/b.ts", source: "export type Same = { readonly b: string };" },
    ]);
    expect(duplicateDefinitions(crossPackage)).toEqual([]);
  });
});

describe("5. production imports of test files", () => {
  it("no production file imports a test/spec module, proved by a fixture", () => {
    expect(testFileImports(productionRefs)).toEqual([]);
    const files = parseSources([
      { path: "pkg/src/a.ts", source: 'import { helper } from "./a.test.js";' },
      { path: "pkg/src/b.ts", source: 'export { helper } from "./b.test.ts";' },
      { path: "pkg/src/c.ts", source: 'export { helper } from "./c.spec.jsx";' },
      { path: "pkg/src/d.ts", source: 'import { helper } from "./d.spec.mts";' },
      { path: "pkg/src/e.ts", source: 'import { value } from "./test-support/test-support.js";' },
      { path: "pkg/src/f.ts", source: 'import { value } from "./latest.js";' },
    ]);
    expect(
      testFileImports(files.flatMap(moduleRefs)).map((violation) => violation.specifier),
    ).toEqual(["./a.test.js", "./b.test.ts", "./c.spec.jsx", "./d.spec.mts"]);
  });
});

describe("6. api surface statements", () => {
  it("every tree's declared api folder is export-only, discovered from the registry", () => {
    const apiFiles = collectApiFiles();
    const measured = apiSurfaceEntries(apiFiles, PUBLIC_SURFACES);

    expect(measured.map(({ tree, file }) => `${tree}:${file}`)).toEqual([
      "cli:engine/cli/src/api/command-contract.ts",
      "cli:engine/cli/src/api/config.ts",
      "cli:engine/cli/src/api/discovery.ts",
      "cli:engine/cli/src/api/input.ts",
      "cli:engine/cli/src/api/invocation.ts",
      "cli:engine/cli/src/api/reference.ts",
      "cli:engine/cli/src/api/resolution.ts",
      "core:engine/core/src/api/authoring.ts",
      "core:engine/core/src/api/contracts.ts",
      "core:engine/core/src/api/deprecations.ts",
      "core:engine/core/src/api/evidence.ts",
      "core:engine/core/src/api/execution.ts",
      "core:engine/core/src/api/json.ts",
      "core:engine/core/src/api/providers.ts",
      "core:engine/core/src/api/runs.ts",
    ]);

    const perTree = new Map<string, number>();
    for (const entry of measured) perTree.set(entry.tree, (perTree.get(entry.tree) ?? 0) + 1);
    expect([...perTree.entries()]).toEqual([
      ["cli", 7],
      ["core", 8],
    ]);
    expect(apiShapeViolations(apiFiles, PUBLIC_SURFACES)).toEqual([]);
  });

  it("fails a fixture api file with a local declaration or a side-effect import", () => {
    const surfaces: readonly PublicSurface[] = [{ tree: "a", root: "packages/a", folder: "api" }];
    const files = parseSources([
      { path: "packages/a/src/api/good.ts", source: 'export type { A } from "../a/a.js";' },
      { path: "packages/a/src/api/constant.ts", source: "export const A = 1;" },
      { path: "packages/a/api/side-effect.ts", source: 'import "../setup.js";' },
      { path: "packages/a/src/not-api/ok.ts", source: "export const ok = 1;" },
    ]);

    expect(apiSurfaceEntries(files, surfaces).map((entry) => entry.file)).toEqual([
      "packages/a/api/side-effect.ts",
      "packages/a/src/api/constant.ts",
      "packages/a/src/api/good.ts",
    ]);
    expect(apiShapeViolations(files, surfaces).map((violation) => violation.file)).toEqual([
      "packages/a/api/side-effect.ts",
      "packages/a/src/api/constant.ts",
    ]);
  });
});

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
      crossPackageSourceImports(reachIn.flatMap(moduleRefs), packages).map(
        ({ file, specifier }) => ({ file, specifier }),
      ),
    ).toEqual([
      { file: "packages/a/src/use.ts", specifier: "../../b/src/thing/thing.js" },
      { file: "packages/a/test/a.test.ts", specifier: "../../b/src/thing/thing.js" },
    ]);

    // The production half of the seam, on its own: a reach-in in `src/` is
    // caught even when no test file is involved.
    const productionOnly = parseSources([
      {
        path: "packages/a/src/use.ts",
        source: 'import { thing } from "../../b/src/thing/thing.js";',
      },
    ]);
    expect(crossPackageSourceImports(productionOnly.flatMap(moduleRefs), packages)).toHaveLength(1);

    const sfc = [
      {
        path: "packages/a/src/App.svelte",
        source: '<script>\nimport "../../b/src/thing/thing.js";\n</script>',
      },
    ];
    expect(
      crossPackageSourceImports(sfc.flatMap(sfcRefs), packages).map(({ file, target }) => ({
        file,
        target,
      })),
    ).toEqual([{ file: "packages/a/src/App.svelte", target: "packages/b/src/thing/thing.js" }]);

    const legit = parseSources([
      { path: "packages/a/src/use.ts", source: 'import { thing } from "../src/thing/thing.js";' },
      { path: "packages/a/test/a.test.ts", source: 'import { b } from "@scope/b";' },
      {
        path: "packages/a/test/decls.test.ts",
        source: 'import type { B } from "../../b/dist/index.js";',
      },
    ]);
    expect(crossPackageSourceImports(legit.flatMap(moduleRefs), packages)).toEqual([]);
  });

  it("the real repo has no cross-package src import in production or test files", () => {
    // The scan covers every package the inventory reader discovers from the
    // workspace declaration, so a new workspace root cannot escape it.
    expect(PACKAGES).toContain("engine/mcp");
    expect(PACKAGES).toContain("mountain/arch");

    // The production set is a filter of this same package parse, so every tree
    // `src` root must be a package's `src`; otherwise guards 1-6 would silently
    // lose production files.
    expect([...productionTreeRoots].sort(compare)).toEqual(
      PACKAGES.map((pkg) => `${pkg}/src`).sort(compare),
    );
    expect(packageFiles.some((file) => TEST_SUFFIX.test(file.path))).toBe(true);
    expect(productionFiles.length).toBeGreaterThan(0);

    expect(crossPackageSourceImports([...packageRefs, ...sfcImporters], PACKAGES)).toEqual([]);
    expect(crossPackageSourceUrlImports(packageFiles, PACKAGES)).toEqual([]);
  });

  it("rejects a new URL(relative) reach-in into another package's src, proved by fixture", () => {
    const packages = ["packages/a", "packages/b"];
    const reachIn = parseSources([
      {
        path: "packages/a/test/a.test.ts",
        source:
          'const core = await import(new URL("../../b/src/thing/thing.js", import.meta.url).href);',
      },
    ]);
    expect(
      crossPackageSourceUrlImports(reachIn, packages).map(({ file, specifier, owner }) => ({
        file,
        specifier,
        owner,
      })),
    ).toEqual([
      {
        file: "packages/a/test/a.test.ts",
        specifier: "../../b/src/thing/thing.js",
        owner: "packages/b",
      },
    ]);

    const samePackage = parseSources([
      {
        path: "packages/a/test/a.test.ts",
        source: 'const url = new URL("./fixture.json", import.meta.url);',
      },
    ]);
    expect(crossPackageSourceUrlImports(samePackage, packages)).toEqual([]);
  });
});

/**
 * D9: every package's Vitest config resolves `@trailstep/core` to the source
 * entry through the one shared policy in root `vitest.shared.ts`. Loading the
 * published `dist/` entry in per-package `test:fast` would silently test stale
 * build output; build/packed-tarball CI owns the dist boundary instead.
 */
type VitestConfigSource = { readonly path: string; readonly source: string };

const EXPECTED_VITEST_ALIASES: Readonly<Record<string, string>> = {
  "@trailstep/core": "./engine/core/src/index.ts",
  "@trailstep/trailtest": "./engine/trailtest/src/index.ts",
};
const SHARED_VITEST_CONFIG = "../../vitest.shared.js";

function parseVitestSource(path: string, source: string): ts.SourceFile {
  return ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
}

function sharedVitestAliasViolations(source: string): string[] {
  const ast = parseVitestSource("vitest.shared.ts", source);
  const violations: string[] = [];
  let aliasDeclarationFound = false;
  const aliasTargets = new Map<string, string>();

  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "sharedResolveConfig" &&
      node.initializer !== undefined &&
      ts.isObjectLiteralExpression(node.initializer)
    ) {
      aliasDeclarationFound = true;
      for (const property of node.initializer.properties) {
        if (
          ts.isPropertyAssignment(property) &&
          ts.isIdentifier(property.name) &&
          property.name.text === "alias" &&
          ts.isObjectLiteralExpression(property.initializer)
        ) {
          for (const alias of property.initializer.properties) {
            if (ts.isPropertyAssignment(alias)) {
              const propertyName = ts.isStringLiteral(alias.name)
                ? alias.name.text
                : ts.isIdentifier(alias.name)
                  ? alias.name.text
                  : undefined;
              if (propertyName?.startsWith("@trailstep/")) {
                const value = alias.initializer;
                if (
                  ts.isCallExpression(value) &&
                  ts.isIdentifier(value.expression) &&
                  value.expression.text === "fileURLToPath"
                ) {
                  const urlCall = value.arguments[0];
                  if (
                    urlCall !== undefined &&
                    ts.isNewExpression(urlCall) &&
                    ts.isIdentifier(urlCall.expression) &&
                    urlCall.expression.text === "URL"
                  ) {
                    const target = urlCall.arguments?.[0];
                    if (target !== undefined && ts.isStringLiteral(target)) {
                      aliasTargets.set(propertyName, target.text);
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(ast);

  if (!aliasDeclarationFound) {
    violations.push(
      "vitest.shared.ts must declare `sharedResolveConfig`; D9 owns one source-resolution alias for every package.",
    );
    return violations;
  }
  for (const [name, expectedTarget] of Object.entries(EXPECTED_VITEST_ALIASES)) {
    const actual = aliasTargets.get(name);
    if (actual !== expectedTarget) {
      violations.push(
        `vitest.shared.ts alias ${JSON.stringify(name)} must point at ${JSON.stringify(expectedTarget)} via fileURLToPath(new URL(...)); found ${JSON.stringify(actual)}.`,
      );
    }
  }
  return violations;
}

function packageVitestResolveViolations(configs: readonly VitestConfigSource[]): string[] {
  const violations: string[] = [];

  for (const config of configs) {
    const ast = parseVitestSource(config.path, config.source);
    let importsSharedResolve = false;
    let usesSharedResolve = false;
    let hasLocalResolve = false;

    for (const statement of ast.statements) {
      if (
        ts.isImportDeclaration(statement) &&
        ts.isStringLiteral(statement.moduleSpecifier) &&
        statement.moduleSpecifier.text === SHARED_VITEST_CONFIG &&
        statement.importClause?.namedBindings !== undefined &&
        ts.isNamedImports(statement.importClause.namedBindings)
      ) {
        importsSharedResolve = statement.importClause.namedBindings.elements.some(
          (element) => element.name.text === "sharedResolveConfig",
        );
      }
    }

    const visit = (node: ts.Node): void => {
      const configArgument = ts.isCallExpression(node) ? node.arguments[0] : undefined;
      if (
        ts.isCallExpression(node) &&
        ts.isIdentifier(node.expression) &&
        node.expression.text === "defineConfig" &&
        node.arguments.length === 1 &&
        configArgument !== undefined &&
        ts.isObjectLiteralExpression(configArgument)
      ) {
        for (const property of configArgument.properties) {
          if (ts.isPropertyAssignment(property) && ts.isIdentifier(property.name)) {
            if (property.name.text === "resolve") {
              hasLocalResolve = true;
              if (
                ts.isIdentifier(property.initializer) &&
                property.initializer.text === "sharedResolveConfig"
              ) {
                usesSharedResolve = true;
              }
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(ast);

    if (!importsSharedResolve) {
      violations.push(
        `${config.path} must import sharedResolveConfig from ${JSON.stringify(SHARED_VITEST_CONFIG)}; per-package test:fast must not resolve @trailstep/core from stale dist.`,
      );
    }
    if (!hasLocalResolve || !usesSharedResolve) {
      violations.push(
        `${config.path} must set resolve: sharedResolveConfig (one D9 source-resolution policy, no package-local alias).`,
      );
    }
  }

  return violations;
}

function workspaceVitestConfigs(): readonly VitestConfigSource[] {
  const paths = [
    "vitest.shared.ts",
    ...PACKAGES.filter((pkg) => existsSync(path.join(REPO_ROOT, pkg, "vitest.config.ts"))).map(
      (pkg) => `${pkg}/vitest.config.ts`,
    ),
  ];
  return paths.map((repoPath) => ({
    path: repoPath,
    source: readFileSync(path.join(REPO_ROOT, repoPath), "utf8"),
  }));
}

describe("9. D9 vitest core source resolution", () => {
  it("vitest.shared.ts owns the one @trailstep/core source alias", () => {
    const [shared] = workspaceVitestConfigs();
    expect(shared?.path).toBe("vitest.shared.ts");
    expect(sharedVitestAliasViolations(shared?.source ?? "")).toEqual([]);
  });

  it("every package vitest config spreads the shared resolve policy instead of a local alias", () => {
    const configs = workspaceVitestConfigs().filter((config) => config.path !== "vitest.shared.ts");
    expect(configs.length).toBeGreaterThan(0);
    expect(packageVitestResolveViolations(configs)).toEqual([]);
  });

  it("keeps the shared 10s timeouts, per-file setup and slow-test reporter wiring", () => {
    const shared = readFileSync(path.join(REPO_ROOT, "vitest.shared.ts"), "utf8");
    expect(shared).toContain("testTimeout: 10_000");
    expect(shared).toContain("hookTimeout: 10_000");
    expect(shared).toContain("setup-clean-env.ts");
    expect(shared).toContain(
      'import { SlowTestReporter } from "./engine/trailtest/src/vitest-slow-reporter.js";',
    );
    expect(shared).toContain("new SlowTestReporter()");
    // The reporter must not replace the human default reporter.
    expect(shared).toContain('"default"');
    const flowsConfig = readFileSync(
      path.join(REPO_ROOT, "mountain/flows/vitest.config.ts"),
      "utf8",
    );
    expect(flowsConfig).not.toContain("testTimeout");
  });

  it("rejects a package config that omits or replaces the shared resolve alias", () => {
    const missing = [
      {
        path: "packages/fixture/vitest.config.ts",
        source: [
          'import { defineConfig } from "vitest/config";',
          'import { sharedTestConfig } from "../../vitest.shared.js";',
          "export default defineConfig({ test: { ...sharedTestConfig } });",
        ].join("\n"),
      },
    ];
    expect(packageVitestResolveViolations(missing).length).toBe(2);

    const localAlias = [
      {
        path: "packages/fixture/vitest.config.ts",
        source: [
          'import { fileURLToPath } from "node:url";',
          'import { defineConfig } from "vitest/config";',
          'import { sharedResolveConfig, sharedTestConfig } from "../../vitest.shared.js";',
          "export default defineConfig({",
          "  resolve: {",
          '    alias: { "@trailstep/core": fileURLToPath(new URL("../core/src/index.ts", import.meta.url)) },',
          "  },",
          "  test: { ...sharedTestConfig },",
          "});",
        ].join("\n"),
      },
    ];
    const violations = packageVitestResolveViolations(localAlias);
    expect(violations).toHaveLength(1);
    expect(violations[0]).toContain("resolve: sharedResolveConfig");
  });
});

describe("8. run-state single writer (INV-1)", () => {
  it("production appendEvent has exactly one call site: the run-state writer", () => {
    expect(directCallSites(productionFiles, "appendEvent")).toEqual([
      "engine/core/src/internal/run-store/run-state/writer.ts",
    ]);

    const negativeFixture = parseSources([
      {
        path: "engine/core/src/internal/run-store/run-state/writer.ts",
        source: 'export async function apply() { await appendEvent("run", event); }',
      },
      {
        path: "engine/core/src/internal/run-store/other-writer.ts",
        source: 'export async function secondWriter() { await appendEvent("run", event); }',
      },
    ]);
    expect(directCallSites(negativeFixture, "appendEvent")).toEqual([
      "engine/core/src/internal/run-store/other-writer.ts",
      "engine/core/src/internal/run-store/run-state/writer.ts",
    ]);
  });

  it("production track.json/branches/<id>.json writers are gone; fixture builders are the only legacy synthesizers", () => {
    const fixtureWriters = new Set([
      "engine/core/test/fixtures/evidence-fixtures.ts",
      "engine/core/test/fixtures/run-state-contract-fixtures.ts",
      "engine/core/test/fixtures/lifecycle.test-support.ts",
    ]);
    for (const fixture of fixtureWriters) {
      expect(existsSync(path.join(REPO_ROOT, fixture)), fixture).toBe(true);
    }
    const legacyTrackMentions = productionFiles
      .filter((file) => /["'`]track\.json["'`]/.test(file.source))
      .map((file) => file.path)
      .filter((file) => !fixtureWriters.has(file) && !file.startsWith("mountain/flows/"));
    expect(legacyTrackMentions).toEqual([]);

    // The run-state JSON store writes only state.json, global-state.json and
    // branches/<id>.state.json; the branch snapshot suffix is not used.
    const jsonStore = productionFiles.find(
      (file) => file.path === "engine/core/src/internal/run-store/artifacts/json-store.ts",
    );
    expect(jsonStore).toBeDefined();
    expect(jsonStore?.source).not.toContain("track.json");
    expect(jsonStore?.source).not.toMatch(/branches\/[^"'`]*\.json/);
  });
});

describe("9. one run-state reader shape (INV-1b)", () => {
  const FORBIDDEN_FULL_READERS = [
    "engine/core/src/internal/run-store/summaries/classify-run-state.ts",
    "engine/core/src/internal/run-store/summaries/run-summaries.ts",
  ];

  it("state-classification and summary modules never full-read the trail", () => {
    for (const forbidden of FORBIDDEN_FULL_READERS) {
      const file = productionFiles.find((entry) => entry.path === forbidden);
      expect(file, forbidden).toBeDefined();
      expect(file?.source, forbidden).not.toMatch(/\breadRunEvents\b/);
      expect(file?.source, forbidden).not.toMatch(/readFile\([^)]*events\.jsonl/);
      expect(file?.source, forbidden).not.toContain("track.json");
    }
  });

  // Measured allowlist: whole-trail recovery/replay readers, plus the
  // documented additional legitimate readers called out in the R1 review
  // (watch, parallel-track metadata, cancellation, directory read seam, the
  // dashboard event bridge, and the test support helper). Every entry reads
  // the whole trail for recovery/replay or a non-state surface; none is the
  // classifier or summary fold.
  const READ_RUN_EVENTS_ALLOWLIST = [
    "engine/cli/src/internal/commands/run-lifecycle/retry/eligible-retry-runs.ts",
    "engine/cli/src/internal/commands/run-lifecycle/retry/retry-command.ts",
    "engine/core/src/internal/execution/run-workflow/initialization/initialize-run.ts",
    "engine/core/src/internal/execution/run-workflow/invocation/parallel-track.ts",
    "engine/core/src/internal/execution/run-workflow/outcome/cancellation.ts",
    "engine/core/src/internal/execution/run-workflow/run-workflow.test-support.ts",
    "engine/core/src/internal/run-store/directory/run-directory.ts",
    "engine/core/src/internal/run-store/summaries/watch-observation.ts",
    "engine/dashboard/src/server/events.ts",
  ];

  // Direct `readFile(..., "events.jsonl")` is allowed only for the ownership
  // re-read / rollback probes and the background-run verification seam.
  const READ_FILE_TRAIL_ALLOWLIST = [
    "engine/core/src/internal/execution/run-workflow/initialization/initialization.ts",
    "engine/core/src/internal/run-store/artifacts/create-run-directory.ts",
    "engine/mcp/src/tools/run_workflow.ts",
  ];

  it("readRunEvents direct call sites match the measured allowlist", () => {
    const callSites = directCallSites(productionFiles, "readRunEvents");
    for (const forbidden of FORBIDDEN_FULL_READERS) {
      expect(callSites, forbidden).not.toContain(forbidden);
    }
    expect(callSites).toEqual(READ_RUN_EVENTS_ALLOWLIST);
  });

  it("readFile events.jsonl direct sites match the measured allowlist", () => {
    const sites = productionFiles
      .filter((file) => /readFile\([^)]*events\.jsonl/.test(file.source))
      .map((file) => file.path)
      .sort(compare);
    expect(sites).toEqual(READ_FILE_TRAIL_ALLOWLIST);
  });

  it("summaries use the bounded tail reader, not a full trail read", () => {
    // The bounded tail reader exists and is the summaries' read path.
    const summaries = productionFiles.find(
      (file) => file.path === "engine/core/src/internal/run-store/summaries/run-summaries.ts",
    );
    expect(summaries?.source).toContain("readEventTailBounded");
    expect(
      productionFiles.some(
        (file) => file.path === "engine/core/src/internal/run-store/events/tail.ts",
      ),
    ).toBe(true);
  });
});
