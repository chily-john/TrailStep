/**
 * The dead-code lane's process contract: read the configured allowlist and
 * knip config (defaults `dead-code.allowlist.json` and `knip.jsonc`), run the
 * configured runner (default `pnpm exec knip --production`), split its findings
 * into public / test-only / required-by-rule / internal with the surface passes,
 * join the allowlist, write the backlog, and decide an exit code.
 *
 * Exit codes mirror the architecture CLI's vocabulary:
 *   0  report mode, or gate mode with a valid allowlist and no expired entry
 *   1  gate mode failures (expired entry, malformed allowlist, and — only with
 *      `--fail-on-unallowlisted` — unallowlisted findings)
 *   2  operational error: unreadable knip config/allowlist, knip itself failed,
 *      or the backlog artifact could not be written
 *
 * The clock and every external effect are injected through `DeadCodeIo`, and
 * the runner/paths/package roots through `DeadCodePolicyConfig`, so the lane's
 * tests use fixtures and never invoke knip. `defaultDeadCodeIo` is the only
 * production wiring; `knip --production --reporter json` is the only detection
 * implementation — this lane never reimplements knip's analysis. Package roots
 * come from the manifest's declared `packageModel`, never implicit workspace
 * discovery. Nothing here runs or reads lane files unless the lane is invoked.
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type ArchRegistry, loadArchRegistry, packageModelRoots } from "@mountain/policy";
import { type ParsedAllowlist, parseAllowlist, todayIso } from "./allowlist.js";
import { buildBacklog, type DeadCodeBacklog } from "./backlog.js";
import { evaluateDeadCode } from "./gate.js";
import {
  KNIP_CONFIG_PATH,
  type KnipConfigReview,
  type KnipConfigReviewEntry,
  reviewKnipConfig,
} from "./knip-config.js";
import { type KnipFindings, readKnipReport } from "./knip-report.js";
import {
  buildRequiredByRuleMatcher,
  classifyFindings,
  DEFAULT_SURFACE_CONSUMERS,
  measureDeclaredPublicSurface,
  measureTestConsumedSurface,
  type RequiredByRuleMatcher,
  type SurfaceConsumers,
} from "./public-surface/public-surface.js";

/** The committed allowlist, relative to the repo root. */
const DEAD_CODE_ALLOWLIST_PATH = "dead-code.allowlist.json";

/** Default backlog artifact in the consumer config home. */
const DEFAULT_DEAD_CODE_BACKLOG_PATH = ".mountain/arch/dead-code-backlog.json";

/** One knip invocation's parsed-or-not output and its exit status. */
export interface KnipRun {
  readonly json: unknown;
  readonly exitCode: number;
}

/** The dead-code runner seam: a consumer may substitute another tool. */
export type KnipRunner = (repoRoot: string) => KnipRun;

/** Every external effect the lane needs; tests replace it with an in-memory double. */
export interface DeadCodeIo {
  readonly readText: (file: string) => string;
  /** Repo-relative POSIX path; `undefined` when the file is not readable. */
  readonly tryReadText: (file: string) => string | undefined;
  readonly writeText: (file: string, text: string) => void;
  readonly runKnip: KnipRunner;
  /** Every file under `dir`, recursively, repo-relative and sorted. */
  readonly listFiles: (dir: string) => readonly string[];
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  readonly now: () => Date;
}

/** One invocation's resolved options: paths are absolute, modes are explicit. */
interface DeadCodeRunOptions {
  readonly repoRoot: string;
  readonly allowlistPath: string;
  readonly knipConfigPath: string;
  readonly backlogPath: string;
  readonly gate: boolean;
  readonly failOnUnallowlisted: boolean;
  /** Print the backlog JSON on stdout as well as writing it. */
  readonly json: boolean;
}

export interface DeadCodePolicyConfig {
  readonly registry?: ArchRegistry;
  readonly knipConfigReview?: readonly KnipConfigReviewEntry[];
  readonly surfaceConsumers?: SurfaceConsumers;
  /** Committed allowlist path, relative to the repo root (default `dead-code.allowlist.json`). */
  readonly allowlistPath?: string;
  /** Knip config path, relative to the repo root (default `knip.jsonc`). */
  readonly knipConfigPath?: string;
  /** Backlog artifact path, relative to the repo root (default `.mountain/arch/dead-code-backlog.json`). */
  readonly backlogPath?: string;
  /**
   * Declared package roots for the dead-code surface passes. Defaults to the
   * manifest's declared `packageModel`; no pnpm-workspace/package.json
   * discovery is consulted.
   */
  readonly packageRoots?: readonly string[];
  /** Runner seam; defaults to `io.runKnip` (the production pnpm/knip wiring). */
  readonly runKnip?: KnipRunner;
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Operational dead-code failure; the CLI renders its code/details in --json. */
class DeadCodeOperationalError extends Error {
  readonly code = "dead-code-operational-error";
  readonly details: Readonly<Record<string, unknown>> = {};

  constructor(message: string) {
    super(message);
    this.name = "DeadCodeOperationalError";
  }
}

function count(noun: string, value: number): string {
  const plural = noun.endsWith("y") ? `${noun.slice(0, -1)}ies` : `${noun}s`;
  return `${value} ${value === 1 ? noun : plural}`;
}

function displayPath(repoRoot: string, file: string): string {
  const relative = path.relative(repoRoot, file);
  return (relative === "" ? "." : relative).split(path.sep).join("/");
}

function parseAllowlistText(text: string, today: string, allowlistPath: string): ParsedAllowlist {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    return {
      entries: [],
      problems: [
        {
          index: null,
          message: `allowlist at ${allowlistPath} is not valid JSON: ${messageOf(error)}`,
        },
      ],
    };
  }

  return parseAllowlist(parsed, today);
}

/** The production knip run: one JSON reporter, no progress noise, no shell. */
function runKnipProduction(repoRoot: string): KnipRun {
  const args = ["--silent", "exec", "knip", "--production", "--no-progress", "--reporter", "json"];
  const result = spawnSync("pnpm", args, {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.error !== undefined) {
    throw new Error(`cannot run knip through pnpm: ${result.error.message}`);
  }
  // Knip exits 1 after reporting findings; the JSON on stdout is still the report.
  if (result.status !== 0 && result.status !== 1) {
    const detail = (result.stderr ?? "").trim();
    throw new Error(
      `knip --production failed (exit ${result.status ?? "signal"}): ${detail || "no output"}`,
    );
  }

  let json: unknown;
  try {
    json = JSON.parse(result.stdout ?? "");
  } catch {
    throw new Error(
      `knip --production exited ${result.status} but its stdout was not a JSON report`,
    );
  }

  return { json, exitCode: result.status };
}

/** The production seams: real files, real knip, the process clock and streams. */
function defaultDeadCodeIo(repoRoot: string): DeadCodeIo {
  const relative = (absolute: string): string =>
    path.relative(repoRoot, absolute).split(path.sep).join("/");
  const tryReadText = (file: string): string | undefined => {
    try {
      return readFileSync(path.resolve(repoRoot, file), "utf8");
    } catch {
      return undefined;
    }
  };
  const listFiles = (dir: string): readonly string[] => {
    try {
      return readdirSync(path.resolve(repoRoot, dir), {
        recursive: true,
        withFileTypes: true,
      })
        .filter((entry) => entry.isFile())
        .map((entry) => relative(path.resolve(repoRoot, dir, entry.parentPath, entry.name)))
        .sort();
    } catch {
      return [];
    }
  };

  return {
    readText: (file) => readFileSync(path.resolve(repoRoot, file), "utf8"),
    tryReadText,
    writeText: (file, text) => {
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, text);
    },
    runKnip: runKnipProduction,
    listFiles,
    stdout: (text) => process.stdout.write(text),
    stderr: (text) => process.stderr.write(text),
    now: () => new Date(),
  };
}

interface Measurement {
  readonly today: string;
  readonly registry: ArchRegistry;
  readonly allowlist: ParsedAllowlist;
  readonly findings: KnipFindings;
  readonly publicSurface: ReturnType<typeof measureDeclaredPublicSurface>;
  readonly testSurface: ReturnType<typeof measureTestConsumedSurface>;
  readonly requiredByRule: RequiredByRuleMatcher;
  readonly knipConfig: KnipConfigReview;
}

function measure(
  options: DeadCodeRunOptions,
  io: DeadCodeIo,
  config: DeadCodePolicyConfig,
): Measurement {
  const today = todayIso(io.now());
  const registry = config.registry ?? loadArchRegistry(options.repoRoot);

  const allowlistPath = displayPath(options.repoRoot, options.allowlistPath);
  let allowlistText: string;
  try {
    allowlistText = io.readText(options.allowlistPath);
  } catch (error) {
    throw new Error(`cannot read the dead-code allowlist at ${allowlistPath}: ${messageOf(error)}`);
  }

  let knipConfigText: string;
  try {
    knipConfigText = io.readText(options.knipConfigPath);
  } catch (error) {
    throw new Error(
      `cannot read the knip config at ${displayPath(options.repoRoot, options.knipConfigPath)}: ${messageOf(error)}`,
    );
  }

  const runKnip = config.runKnip ?? io.runKnip;
  let knip: KnipRun;
  try {
    knip = runKnip(options.repoRoot);
  } catch (error) {
    throw new Error(`dead-code runner failed: ${messageOf(error)}`);
  }
  if (knip.exitCode > 1) {
    throw new Error(
      `dead-code runner exited ${knip.exitCode}; the dead-code lane needs exit 0 (clean) or 1 (findings)`,
    );
  }

  const packageRoots = (
    config.packageRoots === undefined
      ? packageModelRoots(registry.packageModel)
      : [...new Set(config.packageRoots)]
  )
    .slice()
    .sort();
  const surfaceIo = {
    readText: io.tryReadText,
    listWorkspacePackages: () => packageRoots,
    listFiles: io.listFiles,
  };

  return {
    today,
    registry,
    allowlist: parseAllowlistText(allowlistText, today, allowlistPath),
    findings: readKnipReport(knip.json),
    publicSurface: measureDeclaredPublicSurface(surfaceIo),
    testSurface: measureTestConsumedSurface(
      registry.trees,
      surfaceIo,
      config.surfaceConsumers ?? DEFAULT_SURFACE_CONSUMERS,
    ),
    requiredByRule: buildRequiredByRuleMatcher(registry.trees, {
      readText: io.tryReadText,
      listFiles: io.listFiles,
    }),
    knipConfig: reviewKnipConfig(
      knipConfigText,
      config.knipConfigReview ?? [],
      displayPath(options.repoRoot, options.knipConfigPath),
    ),
  };
}

function summaryLines(
  backlog: DeadCodeBacklog,
  backlogPath: string,
  knipConfigPath: string,
): string[] {
  const otherCounts = new Map<string, number>();
  for (const finding of backlog.other) {
    otherCounts.set(finding.kind, (otherCounts.get(finding.kind) ?? 0) + 1);
  }
  const other = [...otherCounts.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([kind, value]) => `${kind} ${value}`)
    .join(", ");
  const review = backlog.knipConfig;
  const publicSurface = backlog.surface.public;
  const testSurface = backlog.surface.test;
  const requiredByRule = backlog.surface.requiredByRule;
  const internal = backlog.surface.internal;

  return [
    `dead-code: declared public surface ${publicSurface.findings} (allowed ${publicSurface.allowed} / unallowlisted ${publicSurface.unallowlisted}) — informational, never the fix backlog`,
    `dead-code: test-only exports ${testSurface.findings} (allowed ${testSurface.allowed} / unallowlisted ${testSurface.unallowlisted}) — test-support API, never the fix backlog`,
    `dead-code: required-by-rule exports ${requiredByRule.findings} (allowed ${requiredByRule.allowed} / unallowlisted ${requiredByRule.unallowlisted}) — required by the N-3 roster, never the fix backlog`,
    `dead-code: internal dead exports ${internal.findings} (allowed ${internal.allowed} / unallowlisted ${internal.unallowlisted}) — the fix backlog`,
    `dead-code: ${count("unbacked symbol", backlog.counts.findings)} in ${count("file", backlog.counts.files)}: ${count("export", backlog.byKind.export)}, ${count("type", backlog.byKind.type)}`,
    `dead-code: allowed ${backlog.counts.allowed} / unallowlisted ${backlog.counts.unallowlisted} / expired ${backlog.counts.expired}; allowlist ${count("entry", backlog.counts.allowlistEntries)}, ${count("stale entry", backlog.counts.stale)}`,
    `dead-code: public surface ${count("package", backlog.surface.packages.length)}, ${count("unresolved chain", backlog.surface.problems.length)}; test surface ${count("test root", backlog.surface.testRoots)}, ${count("unresolved chain", backlog.surface.testProblems.length)}`,
    `dead-code: other ${backlog.counts.otherFindings} (allowed ${backlog.counts.otherAllowed} / unallowlisted ${backlog.counts.otherUnallowlisted})${other === "" ? "" : ` (${other})`}`,
    `dead-code: backlog ${backlogPath}`,
    `dead-code: ${knipConfigPath} ${count("exemption", review.entries.length)} reviewed, ${review.unreviewed.length} unreviewed, ${review.missing.length} missing, ${count("entry", review.migrate.length)} to migrate`,
  ];
}

function gateFailures(
  options: DeadCodeRunOptions,
  backlog: DeadCodeBacklog,
  problems: readonly { readonly index: number | null; readonly message: string }[],
): string[] {
  if (!options.gate) {
    return [];
  }
  const failures: string[] = [];
  if (problems.length > 0) {
    failures.push(`malformed allowlist (${count("problem", problems.length)})`);
  }
  if (backlog.counts.expired > 0) {
    failures.push(`${count("expired allowlist entry", backlog.counts.expired)}`);
  }
  if (options.failOnUnallowlisted && backlog.surface.internal.unallowlisted > 0) {
    failures.push(
      `${count("internal dead export", backlog.surface.internal.unallowlisted)} (--fail-on-unallowlisted)`,
    );
  }
  if (options.failOnUnallowlisted && backlog.counts.otherUnallowlisted > 0) {
    failures.push(
      `${count("unallowlisted other finding", backlog.counts.otherUnallowlisted)} (--fail-on-unallowlisted)`,
    );
  }

  return failures;
}

function report(
  options: DeadCodeRunOptions,
  io: DeadCodeIo,
  backlog: DeadCodeBacklog,
  problems: readonly { readonly index: number | null; readonly message: string }[],
): number {
  const backlogText = `${JSON.stringify(backlog, null, 2)}\n`;
  io.writeText(options.backlogPath, backlogText);

  const backlogPath = displayPath(options.repoRoot, options.backlogPath);
  const knipConfigPath = displayPath(options.repoRoot, options.knipConfigPath);
  if (options.json) {
    io.stdout(backlogText);
  } else {
    io.stdout(`${summaryLines(backlog, backlogPath, knipConfigPath).join("\n")}\n`);
  }

  for (const problem of problems) {
    io.stderr(
      `dead-code: allowlist problem: ${problem.index === null ? "" : `entry ${problem.index}: `}${problem.message}\n`,
    );
  }
  for (const entry of backlog.expiredEntries) {
    io.stderr(
      `dead-code: expired entry: ${entry.file} ${entry.symbol} (${entry.surface}) (${entry.finding === "" ? "test-only fixture" : entry.finding}) expired ${entry.expires}\n`,
    );
  }
  for (const entry of backlog.staleEntries) {
    io.stderr(
      `dead-code: stale entry: ${entry.file} ${entry.symbol} (${entry.surface}) matched no finding; delete it when the symbol is gone\n`,
    );
  }
  if (backlog.knipConfig.unreviewed.length > 0) {
    io.stderr(
      `dead-code: ${knipConfigPath} has ${count("exemption", backlog.knipConfig.unreviewed.length)} without a recorded verdict: ${backlog.knipConfig.unreviewed
        .map((ref) => `${ref.workspace} ${ref.pattern}`)
        .join(", ")}\n`,
    );
  }
  if (backlog.knipConfig.missing.length > 0) {
    io.stderr(
      `dead-code: ${knipConfigPath} review names ${count("entry", backlog.knipConfig.missing.length)} the config no longer declares: ${backlog.knipConfig.missing
        .map((ref) => `${ref.workspace} ${ref.pattern}`)
        .join(", ")}\n`,
    );
  }

  const failures = gateFailures(options, backlog, problems);
  if (failures.length > 0) {
    io.stderr(`dead-code: gate failed: ${failures.join("; ")}\n`);
    return 1;
  }
  if (options.gate) {
    io.stderr("dead-code: gate passed (allowlist valid, no expired entries).\n");
    return 0;
  }

  io.stderr(
    "dead-code: report mode does not fail on expiry or findings; use --gate for allowlist integrity and --gate --fail-on-unallowlisted to enforce the backlog.\n",
  );

  return 0;
}

/** The CLI's view of one invocation: paths stay the lane's business, not the caller's. */
export interface DeadCodeCliOptions {
  readonly repoRoot: string;
  /** The invocation's working directory; a relative `--out` resolves against it. */
  readonly cwd: string;
  readonly out: string | null;
  readonly gate: boolean;
  readonly failOnUnallowlisted: boolean;
  readonly json: boolean;
  readonly registry?: ArchRegistry;
  readonly knipConfigReview?: readonly KnipConfigReviewEntry[];
  readonly surfaceConsumers?: SurfaceConsumers;
  readonly allowlistPath?: string;
  readonly knipConfigPath?: string;
  readonly backlogPath?: string;
  readonly packageRoots?: readonly string[];
  readonly runKnip?: KnipRunner;
}

/**
 * Resolves the committed allowlist and the backlog artifact, then runs the
 * lane with the production IO. `run.ts` owns both paths because the lane owns
 * its own inputs; the CLI only forwards its flags.
 */
export function runDeadCodeCli(
  options: DeadCodeCliOptions,
  io: DeadCodeIo = defaultDeadCodeIo(options.repoRoot),
  config: DeadCodePolicyConfig = {},
): number {
  const merged: DeadCodePolicyConfig = {
    registry: options.registry ?? config.registry,
    knipConfigReview: options.knipConfigReview ?? config.knipConfigReview,
    surfaceConsumers: options.surfaceConsumers ?? config.surfaceConsumers,
    allowlistPath: options.allowlistPath ?? config.allowlistPath,
    knipConfigPath: options.knipConfigPath ?? config.knipConfigPath,
    backlogPath: options.backlogPath ?? config.backlogPath,
    packageRoots: options.packageRoots ?? config.packageRoots,
    runKnip: options.runKnip ?? config.runKnip,
  };
  const allowlistPath = path.resolve(
    options.repoRoot,
    merged.allowlistPath ?? DEAD_CODE_ALLOWLIST_PATH,
  );
  const knipConfigPath = path.resolve(options.repoRoot, merged.knipConfigPath ?? KNIP_CONFIG_PATH);
  return runDeadCode(
    {
      repoRoot: options.repoRoot,
      allowlistPath,
      knipConfigPath,
      backlogPath:
        options.out === null
          ? path.resolve(options.repoRoot, merged.backlogPath ?? DEFAULT_DEAD_CODE_BACKLOG_PATH)
          : path.resolve(options.cwd, options.out),
      gate: options.gate,
      failOnUnallowlisted: options.failOnUnallowlisted,
      json: options.json,
    },
    io,
    merged,
  );
}

/** Runs the lane and returns its exit code; never throws for a reporting error. */
function runDeadCode(
  options: DeadCodeRunOptions,
  io: DeadCodeIo,
  config: DeadCodePolicyConfig = {},
): number {
  try {
    const measurement = measure(options, io, config);
    const classified = classifyFindings(
      measurement.findings.findings,
      measurement.publicSurface.sites,
      measurement.testSurface.sites,
      measurement.requiredByRule,
    );
    const evaluation = evaluateDeadCode(
      classified,
      measurement.allowlist.entries,
      measurement.today,
      measurement.findings.other,
    );
    const backlog = buildBacklog({
      allowlistPath: displayPath(options.repoRoot, options.allowlistPath),
      allowlistEntryCount: measurement.allowlist.entries.length,
      trees: measurement.registry.trees,
      evaluation,
      surface: {
        packages: measurement.publicSurface.packages.map((pkg) => pkg.name),
        problems: measurement.publicSurface.problems,
        testRoots: measurement.testSurface.roots.length,
        testProblems: measurement.testSurface.problems,
      },
      allowlistProblems: measurement.allowlist.problems,
      knipConfig: measurement.knipConfig,
    });

    return report(options, io, backlog, measurement.allowlist.problems);
  } catch (error) {
    if (options.json) {
      throw new DeadCodeOperationalError(messageOf(error));
    }
    io.stderr(`dead-code: ${messageOf(error)}\n`);
    return 2;
  }
}
