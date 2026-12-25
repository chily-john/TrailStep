/**
 * The open rule registry.
 *
 * Built-in rule modules register by default; a consumer may add new modules or
 * override a built-in implementation by passing extra modules to
 * `createRuleRegistry` / `runArchCheck({ rules })` or by declaring
 * project-root-relative module paths in the manifest's `ruleModules` array.
 * Manifest rule IDs are validated against the registry, so an unknown rule is
 * an error rather than a silently skipped diagnostic.
 */

import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { createRequire, registerHooks } from "node:module";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  type ArchRegistry,
  isInside,
  ManifestError,
  packageModelRoots,
  type RuleId,
  validateRuleModules,
} from "@mountain/policy";
import type {
  DeclarativeRuleModule,
  RepoRuleContext,
  RepoRuleModule,
  RuleModule,
  TreeRuleModule,
} from "../kernel/kernel.js";
import {
  m6AmbientEnv,
  n1ReservedFilenames,
  n3ConceptOwnership,
  n4FolderLexicon,
  n5DurableFactWriters,
  s5BannedFolderNames,
  s6InternalImportsSurface,
  s9MissingLevel,
  v4RepeatedPrefixes,
  v6bDoorOwnsExports,
  v6FrontDoorPresence,
} from "../rule-declaration/rule-declaration.js";
import { g1Cycles, g2UpwardImports } from "../rule-graph/rule-graph.js";
import {
  g4NcaViolations,
  g5FolderWidth,
  g8ReachIns,
  runPackageRule,
} from "../rule-structure/rule-structure.js";
import { t1ColocatedTests, t2CrossCuttingTests, t3TestQuality } from "../rule-tests/rule-tests.js";

/** The built-in per-tree rule implementations. */
const BUILTIN_TREE_MODULES: readonly TreeRuleModule[] = [
  { id: "G1", appliesTo: "per-tree", run: g1Cycles },
  { id: "G2", appliesTo: "per-tree", run: g2UpwardImports },
  { id: "G4", appliesTo: "per-tree", run: g4NcaViolations },
  { id: "G5", appliesTo: "per-tree", run: g5FolderWidth },
  { id: "G8", appliesTo: "per-tree", run: g8ReachIns },
  { id: "S-5", appliesTo: "per-tree", run: s5BannedFolderNames },
  { id: "S-6", appliesTo: "per-tree", run: s6InternalImportsSurface },
  { id: "S-9", appliesTo: "per-tree", run: s9MissingLevel },
  { id: "V-4", appliesTo: "per-tree", run: v4RepeatedPrefixes },
  { id: "V-6", appliesTo: "per-tree", run: v6FrontDoorPresence },
  { id: "V-6b", appliesTo: "per-tree", run: v6bDoorOwnsExports },
  { id: "N-1", appliesTo: "per-tree", run: n1ReservedFilenames },
  { id: "N-3", appliesTo: "per-tree", run: n3ConceptOwnership },
  { id: "N-4", appliesTo: "per-tree", run: n4FolderLexicon },
  { id: "N-5", appliesTo: "per-tree", run: n5DurableFactWriters },
  { id: "M-6", appliesTo: "per-tree", run: m6AmbientEnv },
  { id: "T-1", appliesTo: "per-tree", run: t1ColocatedTests },
  { id: "T-2", appliesTo: "per-tree", run: t2CrossCuttingTests },
  { id: "T-3", appliesTo: "per-tree", run: t3TestQuality },
];

/** Built-in repo-level rules (G9 runs once over the whole workspace). */
const BUILTIN_REPO_MODULES: readonly RepoRuleModule[] = [
  {
    id: "G9",
    appliesTo: "repo-level",
    run: (manifest, context) => runPackageRule(context.registry, context.repoRoot, manifest),
  },
];

/** Built-in declarative rules: metrics, external-tool-owned file-size pointer, and review-only rules. */
const BUILTIN_DECLARATIVE_MODULES: readonly DeclarativeRuleModule[] = [
  { id: "G3", appliesTo: "declarative" },
  { id: "G6", appliesTo: "declarative" },
  { id: "M-2", appliesTo: "declarative" },
  { id: "M-7", appliesTo: "declarative" },
  { id: "S-3", appliesTo: "declarative" },
];

/** Every built-in rule module, in stable order. */
export const BUILTIN_RULE_MODULES: readonly RuleModule[] = [
  ...BUILTIN_TREE_MODULES,
  ...BUILTIN_REPO_MODULES,
  ...BUILTIN_DECLARATIVE_MODULES,
];

/** The registry interface callers use to inspect or run modules. */
export interface RuleRegistry {
  readonly modules: ReadonlyMap<RuleId, RuleModule>;
  get(id: RuleId): RuleModule | undefined;
  has(id: RuleId): boolean;
  ids(): readonly RuleId[];
  perTreeModules(): readonly TreeRuleModule[];
  repoModules(): readonly RepoRuleModule[];
}

function addModules(
  target: Map<RuleId, RuleModule>,
  modules: readonly RuleModule[],
  allowOverride: boolean,
): void {
  const seen = new Set<RuleId>();
  for (const module of modules) {
    if (typeof module.id !== "string" || module.id.trim() === "") {
      throw new Error("rule registry: every rule module must declare a non-empty id");
    }
    if (seen.has(module.id)) {
      throw new Error(`rule registry: duplicate rule id "${module.id}"`);
    }
    seen.add(module.id);
    if (target.has(module.id) && !allowOverride) {
      throw new Error(`rule registry: duplicate rule id "${module.id}"`);
    }
    target.set(module.id, module);
  }
}

/**
 * Creates a registry from the built-ins plus optional consumer modules. A
 * consumer module may override a built-in id; duplicate ids inside the extra
 * list are rejected.
 */
export function createRuleRegistry(extra: readonly RuleModule[] = []): RuleRegistry {
  const modules = new Map<RuleId, RuleModule>();
  addModules(modules, BUILTIN_RULE_MODULES, false);
  addModules(modules, extra, true);
  return {
    modules,
    get: (id) => modules.get(id),
    has: (id) => modules.has(id),
    ids: () => [...modules.keys()],
    perTreeModules: () =>
      [...modules.values()].filter(
        (module): module is TreeRuleModule => module.appliesTo === "per-tree",
      ),
    repoModules: () =>
      [...modules.values()].filter(
        (module): module is RepoRuleModule => module.appliesTo === "repo-level",
      ),
  };
}

/** The default registry: built-ins only. */
export const DEFAULT_RULE_REGISTRY: RuleRegistry = createRuleRegistry();

const VALID_APPLIES_TO = new Set(["per-tree", "repo-level", "declarative"]);

function ruleSpecifiersFromManifest(manifest: ArchRegistry): readonly string[] {
  const result = validateRuleModules(manifest.ruleModules);
  const problem = result.problems[0];
  if (problem !== undefined) {
    throw new ManifestError(
      problem.code,
      `architecture manifest [${problem.code}] ${problem.message}`,
      { problems: result.problems },
    );
  }
  return result.specifiers;
}

function ruleModuleError(
  code: string,
  message: string,
  details: Readonly<Record<string, unknown>>,
): ManifestError {
  return new ManifestError(code, `[${code}] ${message}`, details);
}

function ruleModuleLoadCode(error: unknown): string {
  const code =
    error !== null && typeof error === "object" && "code" in error
      ? (error as { readonly code?: unknown }).code
      : undefined;
  if (code === "ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX" || code === "ERR_INVALID_TYPESCRIPT_SYNTAX") {
    return "rule-module-unsupported-syntax";
  }
  return "rule-module-load-failed";
}

const ESM_IN_CJS_SYNTAX =
  /Cannot use import statement outside a module|Unexpected token ['"](?:export|import)['"]/u;

/** A narrow hint for Node's ESM-in-CJS SyntaxError; never a generic syntax hint. */
function esmModuleTypeHint(message: string): string {
  if (!ESM_IN_CJS_SYNTAX.test(message)) {
    return "";
  }
  return ' Hint: Node loaded this module as CommonJS; set "type": "module" in the nearest package.json or use a .mts/.mjs module.';
}

/*
 * Node strips TypeScript types but does not rewrite `.js` import specifiers.
 * Source mode has one redirect home in the repository's package-root
 * `typescript-loader.mjs`: that unpublished launcher hook runs for the repo's own source-mode
 * dev flow, stays registered for the whole process under ARCH_SOURCE_MODE, and
 * also redirects workspace package roots to `src/index.ts`. Manifest rule
 * modules loaded by the published CLI need a much narrower hook: only relative
 * `.js`/`.jsx`/`.mjs`/`.cjs` specifiers inside the resolved project root, only
 * when the literal target is absent and a TypeScript sibling exists, and only
 * for the duration of one synchronous rule-module load. The hook is
 * intentionally not shared with the source-mode loader because the loader is
 * unpublished and its lifetime/scope is process-wide by design; this function
 * is the single home for the published-loader redirect.
 */
const TYPESCRIPT_SIBLING_EXTENSION = new Map<string, string>([
  [".js", ".ts"],
  [".jsx", ".tsx"],
  [".mjs", ".mts"],
  [".cjs", ".cts"],
]);

function pathContained(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return (
    relative !== "" &&
    relative !== ".." &&
    !relative.startsWith(`..${path.sep}`) &&
    !path.isAbsolute(relative)
  );
}

function registerManifestTypescriptRedirect(projectRoot: string): (() => void) | undefined {
  let canonicalRoot: string;
  try {
    canonicalRoot = realpathSync(projectRoot);
  } catch {
    return undefined;
  }
  // A filesystem root would contain everything; never install a global hook
  // for it. This also guards `/` when a temp directory is deleted early.
  if (canonicalRoot === path.parse(canonicalRoot).root) {
    return undefined;
  }
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (!specifier.startsWith("./") && !specifier.startsWith("../")) {
        return nextResolve(specifier, context);
      }
      const replacement = TYPESCRIPT_SIBLING_EXTENSION.get(path.extname(specifier));
      if (replacement === undefined || !context.parentURL?.startsWith("file:")) {
        return nextResolve(specifier, context);
      }
      let parentFile: string;
      try {
        parentFile = realpathSync(fileURLToPath(context.parentURL));
      } catch {
        return nextResolve(specifier, context);
      }
      if (!pathContained(canonicalRoot, parentFile)) {
        return nextResolve(specifier, context);
      }
      const literal = path.resolve(path.dirname(parentFile), specifier);
      if (!pathContained(canonicalRoot, literal)) {
        return nextResolve(specifier, context);
      }
      let literalExists = false;
      try {
        statSync(literal);
        literalExists = true;
      } catch {
        literalExists = false;
      }
      if (literalExists) {
        return nextResolve(specifier, context);
      }
      const sibling = `${literal.slice(0, -path.extname(literal).length)}${replacement}`;
      let siblingFile: string;
      try {
        if (!statSync(sibling).isFile()) {
          return nextResolve(specifier, context);
        }
        siblingFile = realpathSync(sibling);
      } catch {
        return nextResolve(specifier, context);
      }
      if (!pathContained(canonicalRoot, siblingFile)) {
        return nextResolve(specifier, context);
      }
      return { url: pathToFileURL(siblingFile).href, shortCircuit: true };
    },
  });
  return () => hook.deregister();
}

function validateRuleModuleExport(value: unknown, specifier: string): readonly RuleModule[] {
  if (!Array.isArray(value)) {
    throw ruleModuleError(
      "rule-module-malformed",
      `rule module "${specifier}" must export a rule-module array (named export "rules", default export, CommonJS module.exports array, or its single exported array)`,
      { module: specifier },
    );
  }
  return value.map((entry, index) => {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
      throw ruleModuleError(
        "rule-module-malformed",
        `rule module "${specifier}" entry ${index} must be a rule module object`,
        { module: specifier },
      );
    }
    const record = entry as Record<string, unknown>;
    if (typeof record.id !== "string" || record.id.trim() === "") {
      throw ruleModuleError(
        "rule-module-malformed",
        `rule module "${specifier}" entry ${index} must declare a non-empty string id`,
        { module: specifier },
      );
    }
    if (typeof record.appliesTo !== "string" || !VALID_APPLIES_TO.has(record.appliesTo)) {
      throw ruleModuleError(
        "rule-module-malformed",
        `rule module "${specifier}" entry "${record.id}" has invalid appliesTo "${String(record.appliesTo)}"`,
        { module: specifier },
      );
    }
    if (record.appliesTo !== "declarative" && typeof record.run !== "function") {
      throw ruleModuleError(
        "rule-module-malformed",
        `rule module "${specifier}" entry "${record.id}" must declare a run function`,
        { module: specifier },
      );
    }
    return entry as RuleModule;
  });
}

function singleArrayExport(record: Record<string, unknown>): unknown {
  const arrays = Object.entries(record).filter(
    ([key, value]) => key !== "default" && Array.isArray(value),
  );
  return arrays.length === 1 ? arrays[0]?.[1] : undefined;
}

/** Loads consumer rule modules declared by project-root-relative manifest paths. */
function loadManifestRuleModules(
  repoRoot: string,
  specifiers: readonly string[],
): readonly RuleModule[] {
  // createRequire only needs an absolute filename to anchor node_modules
  // resolution; it does not require a package.json in the consumer project.
  // Node 24 loads compiled CommonJS/ES modules synchronously, and strips types
  // from erasable TypeScript modules without a separate runtime dependency.
  const projectRoot = path.resolve(repoRoot);
  const requireFromRoot = createRequire(path.join(projectRoot, "mountain-arch-rule-loader.cjs"));
  const modules: RuleModule[] = [];
  const deregister = registerManifestTypescriptRedirect(projectRoot);
  try {
    for (const specifier of specifiers) {
      const resolved = path.resolve(projectRoot, specifier);
      if (!isInside(projectRoot, resolved)) {
        throw ruleModuleError(
          "rule-module-path-invalid",
          `rule module "${specifier}" resolves outside the project root ${projectRoot}; ruleModules paths must stay inside the project`,
          { module: specifier, resolved },
        );
      }
      let moduleIsFile = false;
      try {
        moduleIsFile = statSync(resolved).isFile();
      } catch {
        moduleIsFile = false;
      }
      if (!moduleIsFile) {
        throw ruleModuleError(
          "rule-module-missing",
          `rule module "${specifier}" is missing or not a file at ${resolved}`,
          { module: specifier },
        );
      }
      let loaded: unknown;
      try {
        loaded = requireFromRoot(resolved);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        const code = ruleModuleLoadCode(error);
        const hint = code === "rule-module-load-failed" ? esmModuleTypeHint(message) : "";
        throw ruleModuleError(
          code,
          `rule module "${specifier}" could not be loaded from ${repoRoot}: ${message}${hint}`,
          { module: specifier },
        );
      }
      const record =
        loaded !== null && typeof loaded === "object" && !Array.isArray(loaded)
          ? (loaded as Record<string, unknown>)
          : undefined;
      const exported = Array.isArray(loaded)
        ? loaded
        : record === undefined
          ? undefined
          : (record.rules ?? record.default ?? singleArrayExport(record));
      modules.push(...validateRuleModuleExport(exported, specifier));
    }
  } finally {
    deregister?.();
  }
  return modules;
}

/**
 * Builds the effective registry for a loaded manifest: built-ins plus any
 * consumer rule modules the manifest declares. No declared modules means the
 * default built-ins-only registry.
 */
export function ruleRegistryForManifest(manifest: ArchRegistry, repoRoot: string): RuleRegistry {
  const specifiers = ruleSpecifiersFromManifest(manifest);
  return specifiers.length === 0
    ? DEFAULT_RULE_REGISTRY
    : createRuleRegistry(loadManifestRuleModules(repoRoot, specifiers));
}

/** Repo-level rule IDs declared by a registry, in registry order. */
export function repoLevelRuleIds(
  registry: RuleRegistry = DEFAULT_RULE_REGISTRY,
): readonly RuleId[] {
  return registry.repoModules().map((module) => module.id);
}

/** Builds the production repo-rule context for a CLI/API invocation. */
export function createRepoRuleContext(registry: ArchRegistry, repoRoot: string): RepoRuleContext {
  const tryRead = (repoRelativePath: string): string | undefined => {
    try {
      return readFileSync(path.resolve(repoRoot, repoRelativePath), "utf8");
    } catch {
      return undefined;
    }
  };
  const listFiles = (repoRelativeDir: string): readonly string[] => {
    const directory = path.resolve(repoRoot, repoRelativeDir);
    if (!existsSync(directory)) return [];
    return readdirSync(directory, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) =>
        path.relative(repoRoot, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"),
      )
      .sort();
  };
  return {
    repoRoot,
    registry,
    readText: tryRead,
    listFiles,
    listWorkspacePackages: () => packageModelRoots(registry.packageModel),
  };
}
