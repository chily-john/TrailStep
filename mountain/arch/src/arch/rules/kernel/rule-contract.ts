import type { ArchManifest, ArchRegistry, RuleId, RuleSeverity } from "@mountain/policy";
import type { ArchGraph } from "../../engine/engine.js";

/** The agent-facing set a rule belongs to. */
export type DiagnosticSet = "hard" | "report" | "review";

type DiagnosticTargetKind = "group" | "owner";

export interface DiagnosticOrigin {
  readonly file: string;
  readonly line: number | null;
  readonly column: number | null;
}

export interface Diagnostic {
  readonly rule: RuleId;
  readonly severity: RuleSeverity;
  readonly file: string;
  readonly line: number | null;
  readonly column: number | null;
  readonly target: string;
  readonly targetKind?: DiagnosticTargetKind;
  readonly origins?: readonly DiagnosticOrigin[];
  readonly message: string;
  readonly fix: string;
  readonly docAnchor: string;
  readonly docUri: string;
  readonly set: DiagnosticSet;
}

type OperationalDiagnosticCode = "ARCH-RESOLVE" | "ARCH-PARSE";

export interface OperationalDiagnostic {
  readonly kind: "operational";
  readonly code: OperationalDiagnosticCode;
  readonly severity: "error";
  readonly file: string;
  readonly line: number | null;
  readonly column: number | null;
  readonly target: string;
  readonly message: string;
  readonly fix: string;
  readonly set: "error";
}

export type CheckFinding = Diagnostic | OperationalDiagnostic;

/** The only I/O a per-tree rule may request. */
export interface RuleContext {
  readonly readSource: (filePath: string) => string | undefined;
}

/** A per-tree rule is a pure function over the graph, the manifest, and the read context. */
export type RuleFunction = (
  graph: ArchGraph,
  manifest: ArchManifest,
  context: RuleContext,
) => Diagnostic[];

/** The I/O a repo-level rule may request; injected so rules stay pure and testable. */
export interface RepoRuleContext {
  readonly repoRoot: string;
  readonly registry: ArchRegistry;
  readonly readText: (repoRelativePath: string) => string | undefined;
  readonly listFiles: (repoRelativeDir: string) => readonly string[];
  /** Declared package roots from the manifest package model; empty when absent. */
  readonly listWorkspacePackages: () => readonly string[];
}

/** A repo-level rule runs once per invocation over the whole workspace. */
export type RepoRuleFunction = (
  manifest: ArchManifest,
  context: RepoRuleContext,
) => readonly Diagnostic[];

export interface TreeRuleModule {
  readonly id: RuleId;
  readonly appliesTo: "per-tree";
  readonly run: RuleFunction;
}

export interface RepoRuleModule {
  readonly id: RuleId;
  readonly appliesTo: "repo-level";
  readonly run: RepoRuleFunction;
}

export interface DeclarativeRuleModule {
  readonly id: RuleId;
  readonly appliesTo: "declarative";
}

/** A registry entry: per-tree rule, repo-level rule, or declarative (metric/review/delegated). */
export type RuleModule = TreeRuleModule | RepoRuleModule | DeclarativeRuleModule;

export interface DiagnosticInput {
  readonly file: string;
  readonly target: string;
  readonly targetKind?: DiagnosticTargetKind;
  readonly origins?: readonly DiagnosticOrigin[];
  readonly message: string;
  readonly line?: number | null;
  readonly column?: number | null;
}

/**
 * Typed authoring helper for a consumer rule module. It preserves the literal
 * `id`/`appliesTo` types and validates the module shape at type-check time; the
 * manifest loader still validates the runtime shape and fails closed when a
 * module is malformed. Runtime behavior is unchanged.
 */
export function defineRuleModule<const Module extends RuleModule>(module: Module): Module {
  return module;
}

/** Typed authoring helper for the exported rule-module array of a module file. */
export function defineRuleModules<const Modules extends readonly RuleModule[]>(
  modules: Modules,
): Modules {
  return modules;
}
