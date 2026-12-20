import path from "node:path";
import type { ArchGraph } from "../../engine/engine.js";
import type { ArchManifest, FactDeclaration } from "../../manifest.js";
import {
  buildRuleIndex,
  createDiagnostic,
  type Diagnostic,
  isFixturePath,
  type RuleContext,
  type RuleIndex,
} from "../kernel/kernel.js";

/**
 * N-5 — one writer per durable fact (charter P3-D).
 *
 * A tree's manifest declares its durable facts (`facts[]`): each names an
 * artifact, its declared writer module(s) and its readers. The rule reports
 * declaration drift, all report-only until their reviewed promotion slice:
 * - `fact-multiple-writers`: a fact declares more than one writer (or repeats one);
 * - `fact-writer-missing`: a declared writer is not a production file in the tree;
 * - `fact-writer-not-writing`: a declared writer exists but contains no write
 *   primitive, so it cannot be the module that writes the artifact;
 * - `fact-reader-missing`: a declared reader is not a production file in the tree;
 * - `fact-artifact-unowned`: a durable artifact literal in production source has
 *   no fact (or a fact names an artifact with no writer);
 * - `fact-no-readers`: a fact declares no reader present in the tree;
 * - `rule-home-missing`: a declared rule home does not exist as source;
 * - `rule-home-not-in-tree`: a declared rule home is outside the tree and not a
 *   repo production source module;
 * - `rule-home-shape-invalid`: a declared rule home exists but does not contain
 *   the symbol family that rule claims to own;
 * - `rule-home-duplicate-rule` / `rule-home-duplicate-path`: a rule declares two
 *   homes, or one module is declared as the home of two rules.
 *
 * The artifact-unowned detector is a literal heuristic over production source
 * (`"<name>.json|jsonl|lock"`), deliberately narrow: it catches an artifact
 * file the fact table forgot to declare without requiring a type checker. It
 * only considers full artifact-name literals: project manifests/toolchain and
 * project config files are not durable run artifacts, a template placeholder
 * (`${id}.state.json`, `<id>.json`) is not a concrete artifact name, and a
 * dot-leading literal that is only a suffix of a declared artifact pattern
 * (`.manifest.json` for `<runId>.manifest.json`) is a path fragment, not a
 * second artifact; a bare filename like `state.json` still flags even when a
 * declared artifact happens to end with it. A
 * tree that declares no facts and no rule homes is left alone (non-core trees
 * opt in by shipping their own table); a declared table makes the rule active.
 */

const ARTIFACT_LITERAL = /["'`]([^"'`\s]+\.(?:json|jsonl|lock))["'`]/gu;
/** Project manifests, toolchain files, and project config, never durable run artifacts. */
const NON_DURABLE_NAMES = new Set([
  "package.json",
  "tsconfig.json",
  "jsconfig.json",
  "config.json",
  "config-local.json",
]);
/** Source template or documentation placeholders are not concrete artifact names. */
const TEMPLATE_PLACEHOLDER = /<[^>]+>|\$\{[^}]+\}/u;
const FIXTURE_HELPER_SUFFIX = "-fixtures.ts";
const SUPPORT_HELPER_SUFFIX = ".test-support.ts";

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/** Compiles an artifact pattern (`branches/<id>.json`) into an anchored regex. */
function artifactPattern(artifact: string): RegExp {
  const pattern = artifact
    .split(/(<[^>]+>)/gu)
    .map((part) => (/^<[^>]+>$/u.test(part) ? "[^/]+" : escapeRegExp(part)))
    .join("");
  return new RegExp(`^${pattern}$`, "u");
}

interface ArtifactMatcher {
  readonly artifact: string;
  readonly full: RegExp;
  readonly basename: RegExp | null;
}

/**
 * A concrete artifact basename (output.json) matches a source literal by
 * basename. A placeholder-bearing basename (`<id>.json`) only matches a full
 * literal path: matching it by basename would make one branch-state fact absorb
 * every `.json` literal in the tree.
 */
function artifactMatcher(artifact: string): ArtifactMatcher {
  const basenamePattern = path.posix.basename(artifact);
  const hasDirectory = artifact.includes("/");
  const basenameHasPlaceholder = /<[^>]+>/u.test(basenamePattern);
  return {
    artifact,
    full: artifactPattern(artifact),
    basename: hasDirectory && basenameHasPlaceholder ? null : artifactPattern(basenamePattern),
  };
}

function matchesAnyArtifact(matchers: readonly ArtifactMatcher[], literal: string): boolean {
  const basename = path.posix.basename(literal);
  return matchers.some(
    (matcher) => matcher.full.test(literal) || matcher.basename?.test(basename) === true,
  );
}

function artifactLiterals(
  index: RuleIndex,
  context: RuleContext,
  factMatchers: readonly ArtifactMatcher[],
): Map<string, string> {
  const unowned = new Map<string, string>();
  const production = [...index.productionFiles]
    .map((file) => file.path)
    .filter((file) => {
      if (isFixturePath(index, file)) {
        return false;
      }
      const basename = path.posix.basename(file);
      return !basename.endsWith(FIXTURE_HELPER_SUFFIX) && !basename.endsWith(SUPPORT_HELPER_SUFFIX);
    })
    .sort();

  for (const file of production) {
    const source = context.readSource(file);
    if (source === undefined) {
      continue;
    }
    for (const match of source.matchAll(ARTIFACT_LITERAL)) {
      const literal = match[1];
      if (literal === undefined) {
        continue;
      }
      const basename = path.posix.basename(literal);
      if (NON_DURABLE_NAMES.has(basename)) {
        continue;
      }
      if (TEMPLATE_PLACEHOLDER.test(literal)) {
        continue;
      }
      if (matchesAnyArtifact(factMatchers, literal)) {
        continue;
      }
      if (
        literal.startsWith(".") &&
        factMatchers.some((matcher) => matcher.artifact.endsWith(literal))
      ) {
        continue;
      }
      if (!unowned.has(basename)) {
        unowned.set(basename, file);
      }
    }
  }
  return unowned;
}

/** A module that actually performs a write, not merely resolves an artifact path. */
const WRITE_PRIMITIVE =
  /\b(?:writeFile|appendFile|atomicWriteJson|writeDocumentArtifact|rename)\s*\(/u;

/** The symbol family each declared cross-cutting rule home must contain. */
const RULE_HOME_MARKERS: Readonly<Record<string, RegExp>> = {
  "path-resolution": /\b(?:runStatePath|branchStatePath|defaultRunsRoot)\b/u,
  "config-write": /\b(?:mutateConfigScopes|mutateConfigScope)\b/u,
  "terminal-state": /\b(?:isLifecycleReopenEvent|selectCurrentLifecycleCycle)\b/u,
  "attempt-accounting": /\battemptBudget\b/u,
  "schema-version": /\bRUN_STATE_SCHEMA_VERSION\b/u,
  "run-identity": /\bvalidateRunIdentifier\b/u,
};

function isCrossTreeProductionSource(filePath: string): boolean {
  return (
    /^(?:packages|factory)\/[^/]+\/src\//u.test(filePath) &&
    !/\.test(?:-support)?\.tsx?$/u.test(filePath) &&
    !/\/fixtures\//u.test(filePath)
  );
}

function factFindings(
  fact: FactDeclaration,
  productionFiles: ReadonlySet<string>,
  manifest: ArchManifest,
  context: RuleContext,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const firstWriter = fact.writers[0] ?? fact.artifact;

  if (fact.writers.length === 0) {
    diagnostics.push(
      createDiagnostic(manifest, "N-5", {
        file: firstWriter,
        target: fact.artifact,
        message: `fact-artifact-unowned: fact "${fact.name}" declares artifact "${fact.artifact}" with no writer; name its single writer module.`,
      }),
    );
  } else if (fact.writers.length > 1 || new Set(fact.writers).size !== fact.writers.length) {
    diagnostics.push(
      createDiagnostic(manifest, "N-5", {
        file: firstWriter,
        target: fact.name,
        message: `fact-multiple-writers: fact "${fact.name}" declares ${fact.writers.length} writers (${fact.writers.join(", ")}); a durable fact has exactly one writer.`,
      }),
    );
  }

  for (const writer of fact.writers) {
    if (!productionFiles.has(writer)) {
      diagnostics.push(
        createDiagnostic(manifest, "N-5", {
          file: writer,
          target: fact.name,
          message: `fact-writer-missing: fact "${fact.name}" declares writer "${writer}", which is not a production file in this tree.`,
        }),
      );
      continue;
    }
    const source = context.readSource(writer) ?? "";
    if (!WRITE_PRIMITIVE.test(source)) {
      diagnostics.push(
        createDiagnostic(manifest, "N-5", {
          file: writer,
          target: fact.name,
          message: `fact-writer-not-writing: fact "${fact.name}" declares writer "${writer}", which contains no write primitive; it resolves paths but does not write the artifact.`,
        }),
      );
    }
  }

  for (const reader of fact.readers) {
    if (!productionFiles.has(reader)) {
      diagnostics.push(
        createDiagnostic(manifest, "N-5", {
          file: reader,
          target: fact.name,
          message: `fact-reader-missing: fact "${fact.name}" declares reader "${reader}", which is not a production file in this tree.`,
        }),
      );
    }
  }

  const readersInTree = fact.readers.filter((reader) => productionFiles.has(reader));
  if (fact.readers.length === 0 || readersInTree.length === 0) {
    diagnostics.push(
      createDiagnostic(manifest, "N-5", {
        file: firstWriter,
        target: fact.name,
        message: `fact-no-readers: fact "${fact.name}" declares no reader in this tree; name at least one reader module.`,
      }),
    );
  }

  return diagnostics;
}

function ruleHomeFindings(
  manifest: ArchManifest,
  productionFiles: ReadonlySet<string>,
  context: RuleContext,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const seenRules = new Set<string>();
  const homeOwners = new Map<string, string>();

  for (const entry of manifest.ruleHomes) {
    if (seenRules.has(entry.rule)) {
      diagnostics.push(
        createDiagnostic(manifest, "N-5", {
          file: entry.home,
          target: entry.rule,
          message: `rule-home-duplicate-rule: rule "${entry.rule}" declares a second home "${entry.home}"; a cross-cutting rule has exactly one home.`,
        }),
      );
    }
    seenRules.add(entry.rule);

    const previousOwner = homeOwners.get(entry.home);
    if (previousOwner !== undefined && previousOwner !== entry.rule) {
      diagnostics.push(
        createDiagnostic(manifest, "N-5", {
          file: entry.home,
          target: entry.rule,
          message: `rule-home-duplicate-path: "${entry.home}" is declared as the home of both "${previousOwner}" and "${entry.rule}".`,
        }),
      );
    }
    homeOwners.set(entry.home, entry.rule);

    const source = context.readSource(entry.home);
    if (source === undefined) {
      diagnostics.push(
        createDiagnostic(manifest, "N-5", {
          file: entry.home,
          target: entry.rule,
          message: `rule-home-missing: rule "${entry.rule}" declares home "${entry.home}", which does not exist.`,
        }),
      );
      continue;
    }
    const allowedCrossTree =
      entry.rule === "config-write" && isCrossTreeProductionSource(entry.home);
    if (!productionFiles.has(entry.home) && !allowedCrossTree) {
      diagnostics.push(
        createDiagnostic(manifest, "N-5", {
          file: entry.home,
          target: entry.rule,
          message: `rule-home-not-in-tree: rule "${entry.rule}" declares home "${entry.home}", which is neither a production file in this tree nor a repo production source module.`,
        }),
      );
      continue;
    }
    const marker = RULE_HOME_MARKERS[entry.rule];
    if (marker !== undefined && !marker.test(source)) {
      diagnostics.push(
        createDiagnostic(manifest, "N-5", {
          file: entry.home,
          target: entry.rule,
          message: `rule-home-shape-invalid: rule "${entry.rule}" declares home "${entry.home}", which does not contain the rule's owning symbols.`,
        }),
      );
    }
  }

  return diagnostics;
}

export function n5DurableFactWriters(
  graph: ArchGraph,
  manifest: ArchManifest,
  context: RuleContext,
): Diagnostic[] {
  if (manifest.facts.length === 0 && manifest.ruleHomes.length === 0) {
    return [];
  }
  const index = buildRuleIndex(graph, manifest);
  const productionFiles = new Set(index.productionFiles.map((file) => file.path));
  const diagnostics: Diagnostic[] = [];

  for (const fact of manifest.facts) {
    diagnostics.push(...factFindings(fact, productionFiles, manifest, context));
  }
  diagnostics.push(...ruleHomeFindings(manifest, productionFiles, context));

  if (manifest.facts.length === 0) {
    return diagnostics;
  }
  const matchers = manifest.facts.map((fact) => artifactMatcher(fact.artifact));
  const unowned = artifactLiterals(index, context, matchers);
  for (const [artifact, file] of [...unowned.entries()].sort(([left], [right]) =>
    left.localeCompare(right),
  )) {
    diagnostics.push(
      createDiagnostic(manifest, "N-5", {
        file,
        target: artifact,
        message: `fact-artifact-unowned: durable artifact "${artifact}" appears in production source but no fact declares it.`,
      }),
    );
  }

  return diagnostics;
}
