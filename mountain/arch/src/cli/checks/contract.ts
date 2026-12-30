/** Shared CLI contracts for the architecture checker (no root-file imports, so the checks band stays acyclic). */
import path from "node:path";
import { type ArchRegistry, type ArchTree, isInside } from "@mountain/policy";
import type { CoverageProblem, RuleRegistry } from "../../arch/arch.js";
import type { DeadCodeCliOptions, DeadCodePolicyConfig } from "../../dead-code/dead-code.js";
import type { ArchReport, ArchReportPaths } from "./report.js";

export type CliMode =
  | "report"
  | "check"
  | "changed"
  | "ratchet"
  | "dead-code"
  | "explain"
  | "emit-skill"
  | "emit-prompt";
export type CliFormat = "human" | "json" | "sarif";

export interface CliOptions {
  readonly mode: CliMode;
  readonly format: CliFormat;
  readonly rule: string | null;
  readonly out: string | null;
  readonly base: string | null;
  readonly root: string | null;
  readonly configDirectory: string | null;
  readonly manifestPath: string | null;
  readonly gate: boolean;
  readonly failOnUnallowlisted: boolean;
  readonly emitSkill?: string;
  readonly emitPrompt?: string;
  readonly help: boolean;
}

export interface CliIo {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  readonly cwd: string;
}

export interface ArtifactWriters {
  readonly renderSkill?: (manifest: ArchRegistry, filePath: string) => number;
  readonly renderPrompt?: (manifest: ArchRegistry, filePath: string) => number;
  readonly skillArtifactPath?: string;
  readonly promptArtifactPath?: string;
}

export interface GitResult {
  readonly ok: boolean;
  readonly stdout: string;
  readonly stderr: string;
}

export type GitRunner = (args: readonly string[]) => GitResult;

export interface RatchetPolicy {
  readonly trees: readonly ArchTree[];
  readonly registry: ArchRegistry;
}

export interface CliDeps {
  readonly io: CliIo;
  readonly repoRoot: string;
  /** Environment consulted for changed-mode base refs; default CLI passes `process.env`. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** Default CLI path: walk up from `io.cwd` for the config file instead of trusting `repoRoot`. */
  readonly discoverRoot?: boolean;
  readonly git?: GitRunner;
  readonly report?: (paths: ArchReportPaths) => ArchReport;
  readonly deadCode?: (options: DeadCodeCliOptions) => number;
  readonly validateManifest?: (
    registry: ArchRegistry,
    root: string,
    knownRuleIds?: readonly string[],
  ) => void;
  readonly coverage?: (registry: ArchRegistry, root: string) => readonly CoverageProblem[];
  readonly registry?: ArchRegistry;
  readonly ruleRegistry?: RuleRegistry;
  readonly loadPolicy?: (repoRoot: string) => RatchetPolicy;
  readonly artifactWriters?: ArtifactWriters;
  readonly deadCodeConfig?: DeadCodePolicyConfig;
}

export function displayPath(repoRoot: string, filePath: string): string {
  if (!isInside(repoRoot, filePath)) {
    return filePath;
  }
  return path.relative(repoRoot, filePath).split(path.sep).join("/");
}
