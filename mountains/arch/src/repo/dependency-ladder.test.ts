import { readdirSync, readFileSync } from "node:fs";
import { extname, join, posix } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { discoverProjectRoots } from "./repo.js";
import { findRepoRoot } from "./root.js";

/**
 * Dependency-ladder pins for the S5 surface decisions.
 *
 * Flow packages (`create-flows`, `sub-agents`) author against
 * `@trailstep/authoring`; they never declare or import `@trailstep/core`.
 * `@trailstep/authoring` re-exports the core `Event` and `Failure` types so
 * flows can stay on the authoring rung, but it must not re-export
 * `runWorkflow`: runtime execution belongs to `@trailstep/core` and test
 * harnesses to `@trailstep/trailtest`. Without these pins a manifest edit or
 * one import line silently moves a package back down the ladder.
 */

const repoRoot = findRepoRoot();

const CORE_PACKAGE = "@trailstep/core";
const AUTHORING_PACKAGE = "@trailstep/authoring";
const TRAILTEST_PACKAGE = "@trailstep/trailtest";
const WORKSPACE_PROTOCOL = "workspace:*";
const RUN_WORKFLOW = "runWorkflow";

const AUTHORING_INDEX = "engine/authoring/src/index.ts";
const REQUIRED_AUTHORING_TYPES = ["Event", "Failure"] as const;
const TRAILTEST_DIRECTORY = "engine/trailtest";
const WORKSPACE_SCOPE = "@trailstep/";
const WORKSPACE_PACKAGES = discoverProjectRoots(repoRoot).packages.filter(
  (pkg) => pkg.path !== ".",
);
const WORKSPACE_PACKAGE_NAMES = new Set(WORKSPACE_PACKAGES.map((pkg) => pkg.name));
const WORKSPACE_PACKAGE_NAMES_BY_PATH = new Map(
  WORKSPACE_PACKAGES.map((pkg) => [posix.normalize(pkg.path), pkg.name]),
);

const DEPENDENCY_FIELDS = [
  "dependencies",
  "peerDependencies",
  "devDependencies",
  "optionalDependencies",
] as const;

const SOURCE_EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".mjs", ".cjs"]);
const SKIPPED_SOURCE_DIRECTORIES = new Set(["dist", "node_modules"]);

interface DependencyManifest {
  dependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, unknown>;
}

interface SourceText {
  path: string;
  source: string;
}

function readManifest(directory: string): DependencyManifest {
  return JSON.parse(
    readFileSync(join(repoRoot, directory, "package.json"), "utf8"),
  ) as DependencyManifest;
}

/**
 * Flow packages are the public workspace packages that author against
 * `@trailstep/authoring`; the inventory reader supplies the package set so a
 * new flow package cannot escape the ladder guards.
 */
function flowPackageDirectories(): readonly string[] {
  return discoverProjectRoots(repoRoot)
    .packages.filter((pkg) => pkg.path !== "." && !pkg.private)
    .filter((pkg) => {
      const manifest = readManifest(pkg.path);
      return (
        manifest.dependencies?.[AUTHORING_PACKAGE] !== undefined ||
        manifest.peerDependencies?.[AUTHORING_PACKAGE] !== undefined
      );
    })
    .map((pkg) => pkg.path)
    .sort();
}

function coreDependencyViolations(directory: string, manifest: DependencyManifest): string[] {
  const failures = DEPENDENCY_FIELDS.flatMap((field) => {
    const version = manifest[field]?.[CORE_PACKAGE];

    if (version === undefined) {
      return [];
    }

    return [
      `${directory}/package.json: ${field} declares "${CORE_PACKAGE}": ${JSON.stringify(version)}. ` +
        "Fix: flow packages author against @trailstep/authoring; core is one dependency rung below and stays out of their manifests.",
    ];
  });

  if (manifest.peerDependenciesMeta?.[CORE_PACKAGE] !== undefined) {
    failures.push(
      `${directory}/package.json: peerDependenciesMeta declares "${CORE_PACKAGE}". ` +
        "Fix: flow packages author against @trailstep/authoring; core is one dependency rung below and stays out of their manifests.",
    );
  }

  return failures;
}

function workspaceProtocolFor(directory: string): string {
  return directory.startsWith("mountains/") ? "workspace:^" : WORKSPACE_PROTOCOL;
}

function workspaceDependencyViolations(
  directory: string,
  manifest: DependencyManifest,
  field: "dependencies" | "devDependencies",
  packageName: string,
): string[] {
  const actual = manifest[field]?.[packageName];
  const expected = workspaceProtocolFor(directory);

  if (actual === expected) {
    return [];
  }

  const found = actual === undefined ? "is missing" : `is ${JSON.stringify(actual)}`;

  return [
    `${directory}/package.json: ${field}["${packageName}"] ${found}. ` +
      `Fix: declare "${expected}" so this repo's package is used instead of a registry copy.`,
  ];
}

/** Every TypeScript/JavaScript source file under a repo-relative directory, sorted by path. */
function sourceFiles(directory: string): SourceText[] {
  return readdirSync(join(repoRoot, directory), { withFileTypes: true })
    .flatMap((entry) => {
      const path = `${directory}/${entry.name}`;

      if (entry.isDirectory()) {
        return SKIPPED_SOURCE_DIRECTORIES.has(entry.name) ? [] : sourceFiles(path);
      }

      if (!SOURCE_EXTENSIONS.has(extname(entry.name))) {
        return [];
      }

      return [{ path, source: readFileSync(join(repoRoot, path), "utf8") }];
    })
    .sort((left, right) => left.path.localeCompare(right.path));
}

function scriptKindForPath(path: string): ts.ScriptKind {
  const extension = extname(path);

  if (extension === ".tsx") {
    return ts.ScriptKind.TSX;
  }

  if (extension === ".js" || extension === ".mjs" || extension === ".cjs") {
    return ts.ScriptKind.JS;
  }

  return ts.ScriptKind.TS;
}

function parseSourceFile(source: string, path: string): ts.SourceFile {
  return ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, scriptKindForPath(path));
}

function isCreateRequireCallee(expression: ts.Expression): boolean {
  if (ts.isIdentifier(expression)) {
    return expression.text === "createRequire";
  }

  return ts.isPropertyAccessExpression(expression) && expression.name.text === "createRequire";
}

function isCreateRequireCall(node: ts.Expression): boolean {
  return ts.isCallExpression(node) && isCreateRequireCallee(node.expression);
}

function createRequireBindings(sourceFile: ts.SourceFile): ReadonlySet<string> {
  const names = new Set<string>();

  const visit = (node: ts.Node): void => {
    if (
      ts.isVariableDeclaration(node) &&
      node.initializer !== undefined &&
      isCreateRequireCall(node.initializer)
    ) {
      for (const name of bindingNames(node.name)) {
        names.add(name);
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return names;
}

function isRequireCall(node: ts.CallExpression, bindings: ReadonlySet<string>): boolean {
  const callee = node.expression;

  if (ts.isIdentifier(callee)) {
    return callee.text === "require" || bindings.has(callee.text);
  }

  return isCreateRequireCall(callee);
}

/**
 * Module specifiers only: import/export declarations, import-equals, dynamic
 * import call expressions, import types, and literal require/createRequire
 * calls. Prose, comments and non-specifier string literals that merely
 * mention the package name are never collected, so the scan cannot fail on
 * documentation or recorded fixtures.
 */
function moduleSpecifiers(sourceText: SourceText): string[] {
  const sourceFile = parseSourceFile(sourceText.source, sourceText.path);
  const requireBindings = createRequireBindings(sourceFile);
  const specifiers = new Set<string>();

  const add = (node: ts.Node | undefined): void => {
    if (
      node !== undefined &&
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    ) {
      specifiers.add(node.text);
    }
  };

  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      add(node.moduleSpecifier);
    } else if (
      ts.isImportEqualsDeclaration(node) &&
      ts.isExternalModuleReference(node.moduleReference)
    ) {
      add(node.moduleReference.expression);
    } else if (ts.isCallExpression(node)) {
      if (
        node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        isRequireCall(node, requireBindings)
      ) {
        add(node.arguments[0]);
      }
    } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) {
      add(node.argument.literal);
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);

  return [...specifiers];
}

function isWorkspaceDependencyName(name: string): boolean {
  return name.startsWith(WORKSPACE_SCOPE) || WORKSPACE_PACKAGE_NAMES.has(name);
}

function isWorkspaceSpecifierTarget(name: string): boolean {
  return WORKSPACE_PACKAGE_NAMES.has(name) || name.startsWith(WORKSPACE_SCOPE);
}

/** Package name of a registry/npm/workspace alias specifier, without its range. */
function packageNameFromRegistrySpecifier(specifier: string): string | undefined {
  const value = specifier.trim();

  if (value === "" || value === "*" || value === "^" || value === "~") {
    return undefined;
  }

  if (/^[~^0-9]/.test(value) || value.startsWith(".") || value.startsWith("/")) {
    return undefined;
  }

  if (value.startsWith("@")) {
    const slash = value.indexOf("/");

    if (slash === -1) {
      return undefined;
    }

    const scope = value.slice(0, slash);
    const remainder = value.slice(slash + 1);
    const at = remainder.indexOf("@");
    const name = at === -1 ? remainder : remainder.slice(0, at);

    return name === "" ? undefined : `${scope}/${name}`;
  }

  const at = value.indexOf("@");
  const name = at <= 0 ? value : value.slice(0, at);

  return name === "" ? undefined : name;
}

function isLocalPathSpecifier(specifier: string): boolean {
  const value = specifier.trim();

  return (
    value.startsWith(".") ||
    value.startsWith("/") ||
    value.startsWith("packages/") ||
    value.startsWith("factory/") ||
    value.startsWith("engine/") ||
    value.startsWith("mountains/") ||
    value.startsWith("trailleap/") ||
    value.includes("/packages/") ||
    value.includes("/factory/") ||
    value.includes("/engine/") ||
    value.includes("/mountains/") ||
    value.includes("/trailleap/")
  );
}

function workspacePackageForLocalSpecifier(
  baseDirectory: string,
  specifier: string,
): string | undefined {
  let value = specifier.trim();

  for (const protocol of ["workspace:", "link:", "file:", "portal:"]) {
    if (value.startsWith(protocol)) {
      value = value.slice(protocol.length);
      break;
    }
  }

  if (!isLocalPathSpecifier(value)) {
    return undefined;
  }

  const normalized =
    value.startsWith("packages/") ||
    value.startsWith("factory/") ||
    value.startsWith("engine/") ||
    value.startsWith("mountains/") ||
    value.startsWith("trailleap/") ||
    value.startsWith("/")
      ? posix.normalize(value)
      : posix.normalize(posix.join(baseDirectory, value));

  return WORKSPACE_PACKAGE_NAMES_BY_PATH.get(normalized);
}

/** Workspace package a dependency spec resolves to, including pnpm aliases and local paths. */
function workspaceTargetForDependency(
  baseDirectory: string,
  dependencyName: string,
  version: string,
): string | undefined {
  const spec = version.trim();

  if (spec.startsWith("workspace:")) {
    const remainder = spec.slice("workspace:".length).trim();
    const localTarget = workspacePackageForLocalSpecifier(baseDirectory, remainder);

    if (localTarget !== undefined) {
      return localTarget;
    }

    if (remainder === "*" || remainder === "^" || remainder === "~" || /^\d/.test(remainder)) {
      return WORKSPACE_PACKAGE_NAMES.has(dependencyName) ? dependencyName : undefined;
    }

    const target = packageNameFromRegistrySpecifier(remainder);
    return target !== undefined && isWorkspaceSpecifierTarget(target) ? target : undefined;
  }

  if (spec.startsWith("npm:")) {
    const target = packageNameFromRegistrySpecifier(spec.slice("npm:".length));
    return target !== undefined && isWorkspaceSpecifierTarget(target) ? target : undefined;
  }

  const localTarget = workspacePackageForLocalSpecifier(baseDirectory, spec);
  if (localTarget !== undefined) {
    return localTarget;
  }

  const target = packageNameFromRegistrySpecifier(spec);
  return target !== undefined && isWorkspaceSpecifierTarget(target) ? target : undefined;
}

function manifestWorkspaceAliases(
  manifest: DependencyManifest,
  baseDirectory: string = TRAILTEST_DIRECTORY,
): ReadonlyMap<string, string> {
  const aliases = new Map<string, string>();

  for (const field of DEPENDENCY_FIELDS) {
    for (const [name, version] of Object.entries(manifest[field] ?? {})) {
      const target = workspaceTargetForDependency(baseDirectory, name, version);

      if (target !== undefined && target !== name) {
        aliases.set(name, target);
      }
    }
  }

  return aliases;
}

function dependencySpecViolation(name: string, version: string): string | undefined {
  const spec = version.trim();

  if (spec.startsWith("workspace:")) {
    return `uses the workspace protocol (${JSON.stringify(spec)})`;
  }

  if (spec.startsWith("link:") || spec.startsWith("file:") || spec.startsWith("portal:")) {
    return `uses a local protocol (${JSON.stringify(spec)})`;
  }

  if (spec.includes(WORKSPACE_SCOPE)) {
    return `references ${WORKSPACE_SCOPE} (${JSON.stringify(spec)})`;
  }

  const target = workspaceTargetForDependency(TRAILTEST_DIRECTORY, name, spec);
  if (target !== undefined) {
    return `resolves to workspace package "${target}"`;
  }

  if (isLocalPathSpecifier(spec)) {
    return `references a local path (${JSON.stringify(spec)})`;
  }

  return undefined;
}

/**
 * `@trailstep/trailtest` is a core-only rung: it may declare only
 * `@trailstep/core` as a workspace production dependency, never authoring or
 * another workspace package on any edge (including peer metadata), and no
 * other dependency may use a workspace/local/alias specifier that targets a
 * workspace package.
 */
function trailtestDependencyViolations(manifest: DependencyManifest): string[] {
  const failures: string[] = [];
  const aliases = manifestWorkspaceAliases(manifest);

  for (const field of DEPENDENCY_FIELDS) {
    for (const [name, version] of Object.entries(manifest[field] ?? {})) {
      if (name === CORE_PACKAGE) {
        if (field !== "dependencies" || version !== WORKSPACE_PROTOCOL) {
          failures.push(
            `${TRAILTEST_DIRECTORY}/package.json: ${field} declares "${CORE_PACKAGE}": ${JSON.stringify(version)}. ` +
              "Fix: @trailstep/trailtest keeps @trailstep/core only as a workspace production dependency.",
          );
        }
        continue;
      }

      if (isWorkspaceDependencyName(name)) {
        failures.push(
          `${TRAILTEST_DIRECTORY}/package.json: ${field} declares workspace package "${name}". ` +
            "Fix: @trailstep/trailtest must depend only on @trailstep/core.",
        );
        continue;
      }

      const problem = dependencySpecViolation(name, version);

      if (problem !== undefined) {
        failures.push(
          `${TRAILTEST_DIRECTORY}/package.json: ${field} declares dependency "${name}": ${JSON.stringify(version)} ${problem}. ` +
            "Fix: @trailstep/trailtest must depend only on @trailstep/core.",
        );
      }
    }
  }

  for (const name of Object.keys(manifest.peerDependenciesMeta ?? {})) {
    const aliasTarget = aliases.get(name);

    if (name === CORE_PACKAGE || isWorkspaceDependencyName(name) || aliasTarget !== undefined) {
      const detail =
        aliasTarget === undefined ? "" : `, an alias of workspace package "${aliasTarget}"`;
      failures.push(
        `${TRAILTEST_DIRECTORY}/package.json: peerDependenciesMeta declares "${name}"${detail}. ` +
          "Fix: @trailstep/trailtest must depend only on @trailstep/core.",
      );
    }
  }

  if (manifest.dependencies?.[CORE_PACKAGE] === undefined) {
    failures.push(
      `${TRAILTEST_DIRECTORY}/package.json: dependencies["${CORE_PACKAGE}"] is missing. ` +
        `Fix: declare "${CORE_PACKAGE}": "${WORKSPACE_PROTOCOL}".`,
    );
  }

  return failures;
}

function workspacePackageForSpecifier(specifier: string): string | undefined {
  let match: string | undefined;

  for (const name of WORKSPACE_PACKAGE_NAMES) {
    if (specifier === name || specifier.startsWith(`${name}/`)) {
      if (match === undefined || name.length > match.length) {
        match = name;
      }
    }
  }

  if (match !== undefined) {
    return match;
  }

  if (!specifier.startsWith(WORKSPACE_SCOPE)) {
    return undefined;
  }

  const [scope, pkg] = specifier.split("/");
  return pkg === undefined || scope === undefined ? specifier : `${scope}/${pkg}`;
}

function manifestAliasTarget(
  specifier: string,
  aliases: ReadonlyMap<string, string>,
): string | undefined {
  let matchedAlias: string | undefined;
  let matchedTarget: string | undefined;

  for (const [alias, target] of aliases) {
    if (specifier !== alias && !specifier.startsWith(`${alias}/`)) {
      continue;
    }

    if (matchedAlias === undefined || alias.length > matchedAlias.length) {
      matchedAlias = alias;
      matchedTarget = target;
    }
  }

  return matchedTarget;
}

/**
 * `@trailstep/trailtest` source and test files may import only
 * `@trailstep/core`, never authoring or another workspace package, including
 * manifest workspace aliases and require/createRequire literal specifiers.
 */
function trailtestImportViolations(
  files: readonly SourceText[],
  manifest: DependencyManifest = readManifest(TRAILTEST_DIRECTORY),
): string[] {
  const aliases = manifestWorkspaceAliases(manifest);

  return files.flatMap((file) =>
    moduleSpecifiers(file).flatMap((specifier) => {
      const workspacePackage = workspacePackageForSpecifier(specifier);

      if (workspacePackage !== undefined) {
        if (specifier === CORE_PACKAGE) {
          return [];
        }

        return [
          `${file.path}: imports "${specifier}". ` +
            `Fix: @trailstep/trailtest must import only "${CORE_PACKAGE}" from the workspace.`,
        ];
      }

      const aliasTarget = manifestAliasTarget(specifier, aliases);

      if (aliasTarget === undefined || aliasTarget === CORE_PACKAGE) {
        return [];
      }

      return [
        `${file.path}: imports "${specifier}", a manifest alias of workspace package "${aliasTarget}". ` +
          `Fix: @trailstep/trailtest must import only "${CORE_PACKAGE}" from the workspace.`,
      ];
    }),
  );
}

function coreImportViolations(files: readonly SourceText[]): string[] {
  return files.flatMap((file) =>
    moduleSpecifiers(file)
      .filter((specifier) => specifier === CORE_PACKAGE)
      .map(
        (specifier) =>
          `${file.path}: imports "${specifier}". ` +
          "Fix: flow packages import @trailstep/authoring at runtime and @trailstep/trailtest in tests; core is one rung below and must not appear in their source.",
      ),
  );
}

function hasExportModifier(statement: ts.Statement): boolean {
  const modifiers = ts.canHaveModifiers(statement) ? ts.getModifiers(statement) : undefined;

  return modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) ?? false;
}

function bindingNames(name: ts.BindingName): string[] {
  if (ts.isIdentifier(name)) {
    return [name.text];
  }

  return name.elements.flatMap((element) =>
    ts.isOmittedExpression(element) ? [] : bindingNames(element.name),
  );
}

function declaredNames(statement: ts.Statement): string[] {
  if (ts.isVariableStatement(statement)) {
    return statement.declarationList.declarations.flatMap((declaration) =>
      bindingNames(declaration.name),
    );
  }

  if (
    ts.isFunctionDeclaration(statement) ||
    ts.isClassDeclaration(statement) ||
    ts.isInterfaceDeclaration(statement) ||
    ts.isTypeAliasDeclaration(statement) ||
    ts.isEnumDeclaration(statement) ||
    ts.isModuleDeclaration(statement)
  ) {
    return statement.name === undefined ? [] : [statement.name.text];
  }

  return [];
}

function exportViolation(path: string, detail: string): string {
  return (
    `${path}: ${detail}. ` +
    "Fix: @trailstep/authoring must not export runWorkflow; tests use @trailstep/trailtest and runtime callers use @trailstep/core."
  );
}

/**
 * Every export form that puts `runWorkflow` on authoring's surface: a named or
 * aliased re-export, an exported declaration (including a default function of
 * that name), or a star export that can carry any name through.
 */
function runWorkflowExportViolations(source: string, path: string): string[] {
  const sourceFile = parseSourceFile(source, path);
  const failures: string[] = [];

  for (const statement of sourceFile.statements) {
    if (ts.isExportDeclaration(statement)) {
      if (statement.exportClause === undefined) {
        const moduleText =
          statement.moduleSpecifier !== undefined && ts.isStringLiteral(statement.moduleSpecifier)
            ? statement.moduleSpecifier.text
            : "a module";
        failures.push(
          exportViolation(path, `export * from "${moduleText}" can re-export runWorkflow`),
        );
        continue;
      }

      if (ts.isNamedExports(statement.exportClause)) {
        for (const element of statement.exportClause.elements) {
          const originalName = element.propertyName?.text ?? element.name.text;

          if (originalName === RUN_WORKFLOW || element.name.text === RUN_WORKFLOW) {
            const alias =
              element.propertyName === undefined
                ? element.name.text
                : `${element.propertyName.text} as ${element.name.text}`;
            failures.push(exportViolation(path, `export { ${alias} } exports runWorkflow`));
          }
        }
      }

      continue;
    }

    if (ts.isExportAssignment(statement)) {
      if (ts.isIdentifier(statement.expression) && statement.expression.text === RUN_WORKFLOW) {
        failures.push(exportViolation(path, `the export assignment exports runWorkflow`));
      }

      continue;
    }

    if (hasExportModifier(statement) && declaredNames(statement).includes(RUN_WORKFLOW)) {
      failures.push(
        exportViolation(path, `export declaration "${RUN_WORKFLOW}" exports runWorkflow`),
      );
    }
  }

  return failures;
}

interface CoreImportBindings {
  readonly namespaces: ReadonlySet<string>;
  readonly named: ReadonlyMap<string, string>;
}

function coreImportBindings(sourceFile: ts.SourceFile): CoreImportBindings {
  const namespaces = new Set<string>();
  const named = new Map<string, string>();

  for (const statement of sourceFile.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      statement.moduleSpecifier.text !== CORE_PACKAGE ||
      statement.importClause?.namedBindings === undefined
    ) {
      continue;
    }

    const bindings = statement.importClause.namedBindings;

    if (ts.isNamespaceImport(bindings)) {
      namespaces.add(bindings.name.text);
      continue;
    }

    for (const element of bindings.elements) {
      named.set(element.name.text, element.propertyName?.text ?? element.name.text);
    }
  }

  return { namespaces, named };
}

function leftmostIdentifier(name: ts.EntityName): ts.Identifier | undefined {
  return ts.isIdentifier(name) ? name : leftmostIdentifier(name.left);
}

function isCoreNamespaceBinding(identifier: ts.Identifier, bindings: CoreImportBindings): boolean {
  return (
    bindings.namespaces.has(identifier.text) || bindings.named.get(identifier.text) === "authoring"
  );
}

/**
 * Whether a local exported type alias's right-hand side proves it aliases the
 * named type on the core authoring namespace (for example
 * `authoring.Event<TPayload>`), or a type imported by that name from core.
 */
function typeNodeReferencesCoreType(
  typeNode: ts.TypeNode,
  exportedName: string,
  bindings: CoreImportBindings,
): boolean {
  let matches = false;

  const visit = (node: ts.Node): void => {
    if (matches) {
      return;
    }

    if (ts.isTypeReferenceNode(node)) {
      const typeName = node.typeName;

      if (ts.isQualifiedName(typeName)) {
        const root = leftmostIdentifier(typeName);
        if (
          root !== undefined &&
          isCoreNamespaceBinding(root, bindings) &&
          typeName.right.text === exportedName
        ) {
          matches = true;
        }
      } else if (bindings.named.get(typeName.text) === exportedName) {
        matches = true;
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(typeNode);
  return matches;
}

/**
 * Type-only names authoring exports, keyed by exported name: either type-only
 * re-exports from core or local exported type aliases whose right-hand side
 * explicitly resolves to the named type on core's authoring namespace (or a
 * core type import). Local interfaces or unrelated aliases do not qualify.
 */
function coreTypeExports(source: string, path: string): Set<string> {
  const sourceFile = parseSourceFile(source, path);
  const bindings = coreImportBindings(sourceFile);
  const exported = new Set<string>();

  for (const statement of sourceFile.statements) {
    if (
      ts.isTypeAliasDeclaration(statement) &&
      hasExportModifier(statement) &&
      statement.name !== undefined &&
      typeNodeReferencesCoreType(statement.type, statement.name.text, bindings)
    ) {
      exported.add(statement.name.text);
      continue;
    }

    if (!ts.isExportDeclaration(statement)) {
      continue;
    }

    const moduleSpecifier = statement.moduleSpecifier;

    if (
      moduleSpecifier === undefined ||
      !ts.isStringLiteral(moduleSpecifier) ||
      moduleSpecifier.text !== CORE_PACKAGE ||
      statement.exportClause === undefined ||
      !ts.isNamedExports(statement.exportClause)
    ) {
      continue;
    }

    for (const element of statement.exportClause.elements) {
      if (statement.isTypeOnly || element.isTypeOnly) {
        exported.add(element.name.text);
      }
    }
  }

  return exported;
}

function missingCoreTypeExports(source: string, path: string): string[] {
  const exported = coreTypeExports(source, path);

  return REQUIRED_AUTHORING_TYPES.flatMap((name) =>
    exported.has(name)
      ? []
      : [
          `${path}: does not re-export the type "${name}" from "${CORE_PACKAGE}". ` +
            "Fix: keep Event and Failure in the type-only re-export list so flow packages import them from @trailstep/authoring, never core.",
        ],
  );
}

describe("flow package dependency ladder", () => {
  it("keeps core out of every flow package manifest", () => {
    const flowPackages = flowPackageDirectories();
    expect(flowPackages.length).toBeGreaterThan(0);
    const failures = flowPackages.flatMap((directory) =>
      coreDependencyViolations(directory, readManifest(directory)),
    );

    expect(failures.join("\n")).toBe("");
  });

  it("declares authoring as a workspace production dependency and trailtest as a workspace dev dependency", () => {
    const flowPackages = flowPackageDirectories();
    expect(flowPackages.length).toBeGreaterThan(0);
    const failures = flowPackages.flatMap((directory) => {
      const manifest = readManifest(directory);

      return [
        ...workspaceDependencyViolations(directory, manifest, "dependencies", AUTHORING_PACKAGE),
        ...workspaceDependencyViolations(directory, manifest, "devDependencies", TRAILTEST_PACKAGE),
      ];
    });

    expect(failures.join("\n")).toBe("");
  });

  it.each(DEPENDENCY_FIELDS)("rejects core re-added to %s", (field) => {
    const manifest: DependencyManifest = { [field]: { [CORE_PACKAGE]: "workspace:*" } };
    const failures = coreDependencyViolations("mountains/flows", manifest);

    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain(
      `mountains/flows/package.json: ${field} declares "@trailstep/core"`,
    );
    expect(failures[0]).toContain("flow packages author against @trailstep/authoring");
  });

  it("rejects core re-added to peerDependenciesMeta", () => {
    const manifest: DependencyManifest = {
      peerDependenciesMeta: { [CORE_PACKAGE]: { optional: true } },
    };
    const failures = coreDependencyViolations("mountains/sub-agents", manifest);

    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain(
      'mountains/sub-agents/package.json: peerDependenciesMeta declares "@trailstep/core"',
    );
  });

  it("rejects a registry-pinned or missing authoring/trailtest declaration", () => {
    const manifest: DependencyManifest = {
      dependencies: { [AUTHORING_PACKAGE]: "^0.4.4" },
      devDependencies: {},
    };
    const failures = [
      ...workspaceDependencyViolations(
        "mountains/flows",
        manifest,
        "dependencies",
        AUTHORING_PACKAGE,
      ),
      ...workspaceDependencyViolations(
        "mountains/flows",
        manifest,
        "devDependencies",
        TRAILTEST_PACKAGE,
      ),
    ];

    expect(failures).toHaveLength(2);
    expect(failures[0]).toContain('dependencies["@trailstep/authoring"] is "^0.4.4"');
    expect(failures[0]).toContain('declare "workspace:^"');
    expect(failures[1]).toContain('devDependencies["@trailstep/trailtest"] is missing');
  });
});

describe("flow package core imports", () => {
  // Full-tree scan: give it headroom when the whole workspace test run is cold.
  it("imports no core module specifier from either source tree", () => {
    const flowPackages = flowPackageDirectories();
    expect(flowPackages.length).toBeGreaterThan(0);
    const files = flowPackages.flatMap((directory) => sourceFiles(`${directory}/src`));
    const paths = new Set(files.map((file) => file.path));

    // The scan must not pass by finding nothing.
    expect(paths.has("mountains/flows/src/index.ts")).toBe(true);
    expect(paths.has("mountains/sub-agents/src/index.ts")).toBe(true);

    expect(coreImportViolations(files).join("\n")).toBe("");
  }, 30_000);

  it.each([
    ["a value import", 'import { Event } from "@trailstep/core";'],
    ["a type import", "import type { Event } from '@trailstep/core';"],
    ["a re-export", 'export { Event } from "@trailstep/core";'],
    ["a dynamic import", 'const core = await import("@trailstep/core");'],
    ["an import type", 'type Event = import("@trailstep/core").Event;'],
  ])("rejects %s of core in flow source", (_label, source) => {
    const failures = coreImportViolations([{ path: "mountains/flows/src/fixture.ts", source }]);

    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain("mountains/flows/src/fixture.ts");
    expect(failures[0]).toContain('imports "@trailstep/core"');
    expect(failures[0]).toContain("flow packages import @trailstep/authoring");
  });

  it("ignores prose, comments and string literals that mention the package name", () => {
    const source = [
      'const heading = "### @trailstep/core public namespace";',
      'const prose = "an import from @trailstep/core is banned";',
      '// import { Event } from "@trailstep/core";',
      'const path = "@trailstep/core";',
    ].join("\n");

    expect(coreImportViolations([{ path: "mountains/flows/src/prose.ts", source }])).toEqual([]);
  });
});

describe("authoring export surface", () => {
  it("does not export runWorkflow in any export form", () => {
    const source = readFileSync(join(repoRoot, AUTHORING_INDEX), "utf8");

    expect(runWorkflowExportViolations(source, AUTHORING_INDEX).join("\n")).toBe("");
  });

  it.each([
    ["a named re-export", 'export { runWorkflow } from "@trailstep/core";'],
    ["an aliased re-export", 'export { runWorkflow as execute } from "@trailstep/core";'],
    ["a star re-export", 'export * from "@trailstep/core";'],
    ["a local declaration", "export function runWorkflow(): void {}"],
    ["a default export", "const runWorkflow = 1;\nexport default runWorkflow;"],
  ])("rejects runWorkflow through %s", (_label, source) => {
    const failures = runWorkflowExportViolations(source, AUTHORING_INDEX);

    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain("runWorkflow");
    expect(failures[0]).toContain("must not export runWorkflow");
  });

  it("re-exports the Event and Failure core types", () => {
    const source = readFileSync(join(repoRoot, AUTHORING_INDEX), "utf8");

    expect(missingCoreTypeExports(source, AUTHORING_INDEX).join("\n")).toBe("");
  });

  it("rejects a missing or value-only core type re-export", () => {
    const source = [
      'export type { Failure } from "@trailstep/core";',
      'export { Event } from "@trailstep/core";',
    ].join("\n");
    const failures = missingCoreTypeExports(source, AUTHORING_INDEX);

    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain('does not re-export the type "Event"');
    expect(failures[0]).toContain("Event and Failure");
  });

  it("rejects Event and Failure re-exported from a module other than core", () => {
    const source = 'export type { Event, Failure } from "./local.js";';

    expect(missingCoreTypeExports(source, AUTHORING_INDEX)).toHaveLength(2);
  });

  it.each([
    [
      "local interface and unrelated alias",
      ["export interface Event { foo: string }", "export type Failure = unknown;"].join("\n"),
    ],
    [
      "aliases of a non-core namespace",
      [
        'import * as local from "./local.js";',
        "export type Event = local.Event;",
        "export type Failure = local.Failure;",
      ].join("\n"),
    ],
    [
      "aliases of a core namespace that is not the authoring namespace",
      [
        'import { other } from "@trailstep/core";',
        "export type Event = other.Event;",
        "export type Failure = other.Failure;",
      ].join("\n"),
    ],
  ])("rejects Event/Failure without core provenance: %s", (_label, source) => {
    expect(missingCoreTypeExports(source, AUTHORING_INDEX)).toHaveLength(2);
  });
});

describe("@trailstep/trailtest core-only dependency", () => {
  const aliasManifest: DependencyManifest = {
    dependencies: {
      [CORE_PACKAGE]: WORKSPACE_PROTOCOL,
      "authoring-alias": "workspace:@trailstep/authoring@*",
    },
  };

  it("keeps the trailtest manifest on @trailstep/core only", () => {
    const manifest = readManifest(TRAILTEST_DIRECTORY);

    expect(trailtestDependencyViolations(manifest).join("\n")).toBe("");
  });

  it.each(DEPENDENCY_FIELDS)("rejects @trailstep/authoring added to %s", (field) => {
    const baseDependencies = { [CORE_PACKAGE]: WORKSPACE_PROTOCOL };
    const manifest: DependencyManifest =
      field === "dependencies"
        ? { dependencies: { ...baseDependencies, [AUTHORING_PACKAGE]: WORKSPACE_PROTOCOL } }
        : { dependencies: baseDependencies, [field]: { [AUTHORING_PACKAGE]: WORKSPACE_PROTOCOL } };
    const failures = trailtestDependencyViolations(manifest);

    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain(
      `${TRAILTEST_DIRECTORY}/package.json: ${field} declares workspace package "@trailstep/authoring"`,
    );
    expect(failures[0]).toContain("must depend only on @trailstep/core");
  });

  it("rejects @trailstep/authoring added to peerDependenciesMeta", () => {
    const manifest: DependencyManifest = {
      dependencies: { [CORE_PACKAGE]: WORKSPACE_PROTOCOL },
      peerDependenciesMeta: { [AUTHORING_PACKAGE]: { optional: true } },
    };
    const failures = trailtestDependencyViolations(manifest);

    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain(
      `${TRAILTEST_DIRECTORY}/package.json: peerDependenciesMeta declares "@trailstep/authoring"`,
    );
  });

  it.each(DEPENDENCY_FIELDS)("rejects a workspace alias dependency on %s", (field) => {
    const baseDependencies = { [CORE_PACKAGE]: WORKSPACE_PROTOCOL };
    const aliasDependency = { "authoring-alias": "workspace:@trailstep/authoring@*" };
    const manifest: DependencyManifest =
      field === "dependencies"
        ? { dependencies: { ...baseDependencies, ...aliasDependency } }
        : { dependencies: baseDependencies, [field]: aliasDependency };
    const failures = trailtestDependencyViolations(manifest);

    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain(
      `${TRAILTEST_DIRECTORY}/package.json: ${field} declares dependency "authoring-alias"`,
    );
    expect(failures[0]).toContain("must depend only on @trailstep/core");
  });

  it("rejects a workspace alias dependency named by peerDependenciesMeta", () => {
    const manifest: DependencyManifest = {
      dependencies: { [CORE_PACKAGE]: WORKSPACE_PROTOCOL },
      peerDependencies: { "authoring-alias": "workspace:@trailstep/authoring@*" },
      peerDependenciesMeta: { "authoring-alias": { optional: true } },
    };
    const failures = trailtestDependencyViolations(manifest);
    const metaFailures = failures.filter((failure) =>
      failure.includes(
        'peerDependenciesMeta declares "authoring-alias", an alias of workspace package "@trailstep/authoring"',
      ),
    );

    expect(metaFailures).toHaveLength(1);
    expect(metaFailures[0]).toContain("must depend only on @trailstep/core");
  });

  it.each([
    ["an npm alias", "npm:@trailstep/authoring@*"],
    ["a link protocol", "link:../authoring"],
    ["a file protocol", "file:../authoring"],
    ["a portal protocol", "portal:../authoring"],
    ["a relative path", "../authoring"],
    ["a packages path", "engine/authoring"],
    ["a workspace alias of another workspace package", "workspace:@trailstep/cli@*"],
  ])("rejects a dependency alias using %s", (_label, version) => {
    const manifest: DependencyManifest = {
      dependencies: { [CORE_PACKAGE]: WORKSPACE_PROTOCOL },
      devDependencies: { "authoring-alias": version },
    };
    const failures = trailtestDependencyViolations(manifest);

    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain(
      `${TRAILTEST_DIRECTORY}/package.json: devDependencies declares dependency "authoring-alias"`,
    );
    expect(failures[0]).toContain("must depend only on @trailstep/core");
  });

  it("rejects any other workspace package on a trailtest dependency edge", () => {
    const manifest: DependencyManifest = {
      dependencies: {
        [CORE_PACKAGE]: WORKSPACE_PROTOCOL,
        "@trailstep/cli": WORKSPACE_PROTOCOL,
      },
    };
    const failures = trailtestDependencyViolations(manifest);

    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain('declares workspace package "@trailstep/cli"');
  });

  it("rejects core declared as a peer, dev or optional dependency", () => {
    for (const field of ["peerDependencies", "devDependencies", "optionalDependencies"] as const) {
      const manifest: DependencyManifest = {
        dependencies: { [CORE_PACKAGE]: WORKSPACE_PROTOCOL },
        [field]: { [CORE_PACKAGE]: WORKSPACE_PROTOCOL },
      };
      const failures = trailtestDependencyViolations(manifest);

      expect(failures).toHaveLength(1);
      expect(failures[0]).toContain(`${field} declares "@trailstep/core"`);
    }
  });

  it("imports only @trailstep/core across all trailtest TS/JS files outside dist and node_modules", () => {
    const files = sourceFiles(TRAILTEST_DIRECTORY);
    const paths = new Set(files.map((file) => file.path));

    // The scan must cover production files, tests and config outside src.
    expect(paths.has(`${TRAILTEST_DIRECTORY}/src/index.ts`)).toBe(true);
    expect(paths.has(`${TRAILTEST_DIRECTORY}/src/run-workflow-with-stubs.ts`)).toBe(true);
    expect(paths.has(`${TRAILTEST_DIRECTORY}/src/helpers.test.ts`)).toBe(true);
    expect(paths.has(`${TRAILTEST_DIRECTORY}/vitest.config.ts`)).toBe(true);
    expect(files.length).toBeGreaterThanOrEqual(8);
    expect(
      [...paths].some((path) => path.includes("/dist/") || path.includes("/node_modules/")),
    ).toBe(false);

    expect(trailtestImportViolations(files).join("\n")).toBe("");
  }, 30_000);

  it.each([
    [
      "a production value import",
      `${TRAILTEST_DIRECTORY}/src/fixture.ts`,
      'import { step } from "@trailstep/authoring";',
    ],
    [
      "a test value import",
      `${TRAILTEST_DIRECTORY}/src/fixture.test.ts`,
      'import { step } from "@trailstep/authoring";',
    ],
    [
      "a test type import",
      `${TRAILTEST_DIRECTORY}/src/fixture.test.ts`,
      'import type { Event } from "@trailstep/authoring";',
    ],
    [
      "a test re-export",
      `${TRAILTEST_DIRECTORY}/src/fixture.test.ts`,
      'export { Event } from "@trailstep/authoring";',
    ],
    [
      "a test dynamic import",
      `${TRAILTEST_DIRECTORY}/src/fixture.test.ts`,
      'const m = await import("@trailstep/authoring");',
    ],
    [
      "a test import type",
      `${TRAILTEST_DIRECTORY}/src/fixture.test.ts`,
      'type T = import("@trailstep/authoring").Event;',
    ],
    [
      "another workspace package from production",
      `${TRAILTEST_DIRECTORY}/src/fixture.ts`,
      'import { x } from "@trailstep/cli";',
    ],
    [
      "an authoring subpath import",
      `${TRAILTEST_DIRECTORY}/src/fixture.ts`,
      'import { step } from "@trailstep/authoring/dist/index.js";',
    ],
  ])("rejects %s of a non-core workspace package", (_label, path, source) => {
    const failures = trailtestImportViolations([{ path, source }]);

    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain(path);
    expect(failures[0]).toContain('must import only "@trailstep/core"');
  });

  it.each([
    ["a production alias import", `${TRAILTEST_DIRECTORY}/src/fixture.ts`],
    ["a test alias import", `${TRAILTEST_DIRECTORY}/src/fixture.test.ts`],
  ])("rejects %s through a manifest workspace alias", (_label, path) => {
    const failures = trailtestImportViolations(
      [{ path, source: 'import { step } from "authoring-alias";' }],
      aliasManifest,
    );

    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain(path);
    expect(failures[0]).toContain('imports "authoring-alias"');
    expect(failures[0]).toContain('workspace package "@trailstep/authoring"');
    expect(failures[0]).toContain('must import only "@trailstep/core"');
  });

  it.each([
    [
      "require",
      `${TRAILTEST_DIRECTORY}/src/fixture.ts`,
      'const step = require("@trailstep/authoring");',
    ],
    [
      "createRequire with a bound callee",
      `${TRAILTEST_DIRECTORY}/src/fixture.test.ts`,
      [
        'import { createRequire } from "node:module";',
        "const load = createRequire(import.meta.url);",
        'const step = load("@trailstep/authoring");',
      ].join("\n"),
    ],
    [
      "a direct createRequire call",
      `${TRAILTEST_DIRECTORY}/src/fixture.test.ts`,
      [
        'import { createRequire } from "node:module";',
        'const step = createRequire(import.meta.url)("@trailstep/authoring");',
      ].join("\n"),
    ],
    [
      "require of a manifest alias",
      `${TRAILTEST_DIRECTORY}/src/fixture.test.ts`,
      'const step = require("authoring-alias");',
    ],
  ])("rejects %s specifiers of a non-core workspace package", (_label, path, source) => {
    const failures = trailtestImportViolations([{ path, source }], aliasManifest);

    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain(path);
    expect(failures[0]).toContain('must import only "@trailstep/core"');
  });

  it("ignores prose and comments that mention @trailstep/authoring", () => {
    const source = [
      'const prose = "@trailstep/authoring is the flow rung";',
      '// import { step } from "@trailstep/authoring";',
    ].join("\n");

    expect(
      trailtestImportViolations([{ path: `${TRAILTEST_DIRECTORY}/src/fixture.test.ts`, source }]),
    ).toEqual([]);
  });
});
