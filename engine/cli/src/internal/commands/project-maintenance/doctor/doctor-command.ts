import { spawn } from "node:child_process";
import { access } from "node:fs/promises";
import { join } from "node:path";

import { isRecord } from "@trailstep/core";

import {
  type CliCommand,
  type CliCommandContext,
  CliUsageError,
} from "../../../command-contract/command-contract.js";
import {
  type DeprecationFinding,
  formatDeprecationFinding,
  resolveDeprecationScanTargets,
  resolveInstalledTrailStepVersions,
  scanWorkflowSourceForDeprecations,
} from "../../../notices/deprecations/deprecations.js";
import {
  installedPackageDirectoryPath,
  packageInstallRootForMetadata,
} from "../../../packages/installer/installer.js";
import { hasErrorCode, loadConfigScope } from "../../../project/config/config.js";
import {
  diffRecommendedConfig,
  readRecommendedConfigPlanFromPackageJsonFile,
} from "../../../project/recommended-config/recommended-config.js";
import { projectScopeLocation } from "../../../project/scope/scope.js";
import { listRegisteredWorkflowEntries } from "../../../workflows/registry/registry.js";

interface DoctorCommandArgs {
  readonly includeDiscovered: boolean;
}

export const doctorCommand: CliCommand<DoctorCommandArgs> = {
  name: "doctor",
  parseArgs(argv) {
    if (argv[0] !== "doctor") {
      throw new CliUsageError("Expected doctor command.");
    }
    if (argv.length > 1) {
      throw new CliUsageError(`Unknown option: ${argv[1] ?? ""}`);
    }
    return { includeDiscovered: true };
  },
  async run(args, context) {
    const location = await projectScopeLocation(context);
    const projectRoot = location.projectRoot;
    const versionsByPackageName = await resolveInstalledTrailStepVersions({ cwd: projectRoot });
    const targets = await resolveDeprecationScanTargets({
      cwd: projectRoot,
      homeDir: context.homeDir,
      includeDiscovered: args.includeDiscovered,
    });
    const findings: DeprecationFinding[] = [];
    const failedScans: Array<{ readonly sourceFile: string; readonly message: string }> = [];

    for (const target of targets) {
      try {
        findings.push(
          ...(await scanWorkflowSourceForDeprecations({
            sourceFile: target.sourceFile,
            versionsByPackageName,
            manifest: context.deprecationManifest,
          })),
        );
      } catch (error) {
        failedScans.push({
          sourceFile: target.sourceFile,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }

    const recommendedConfigWarnings = await findRecommendedConfigWarnings(context);
    const archLines = await reportArchChanged(projectRoot);

    for (const line of archLines) {
      context.io.writeLine(line);
    }
    for (const finding of findings) {
      context.io.writeLine(formatDeprecationFinding(finding));
    }
    for (const warning of recommendedConfigWarnings) {
      context.io.writeLine(warning);
    }
    for (const failure of failedScans) {
      context.io.writeError(`Doctor could not scan ${failure.sourceFile}: ${failure.message}`);
    }

    if (
      findings.length === 0 &&
      recommendedConfigWarnings.length === 0 &&
      failedScans.length === 0
    ) {
      context.io.writeLine("No TrailStep deprecation findings.");
      return 0;
    }

    if (findings.some((finding) => finding.severity === "blocking")) {
      context.io.writeError("Doctor found blocking deprecation findings.");
      return 2;
    }

    if (failedScans.length > 0) {
      context.io.writeError("Doctor could not complete all deprecation scans.");
      return 1;
    }

    if (recommendedConfigWarnings.length > 0 && findings.length === 0) {
      context.io.writeError("Doctor found recommended config warnings.");
      return 1;
    }

    context.io.writeError("Doctor found deprecation warnings.");
    return 1;
  },
};

async function findRecommendedConfigWarnings(
  context: CliCommandContext,
): Promise<readonly string[]> {
  const warnings: string[] = [];
  const seenPackages = new Set<string>();
  const registryContext = await projectScopeLocation(context);

  for (const entry of await listRegisteredWorkflowEntries(registryContext)) {
    const metadata = entry.packageMetadata;
    if (metadata === undefined) {
      continue;
    }

    const key = `${metadata.installScope}:${metadata.packageName}`;
    if (seenPackages.has(key)) {
      continue;
    }
    seenPackages.add(key);

    const packageJsonPath = join(
      installedPackageDirectoryPath(
        packageInstallRootForMetadata(metadata, registryContext),
        metadata.packageName,
      ),
      "package.json",
    );
    const plan = await readRecommendedConfigPlanFromPackageJsonFile(
      packageJsonPath,
      metadata.packageName,
    );
    if (plan === undefined) {
      continue;
    }

    const config = (await loadConfigScope(metadata.installScope, registryContext)).value ?? {};
    warnings.push(...diffRecommendedConfig(metadata.installScope, config, plan));
  }

  return warnings;
}

/**
 * The architecture seam (Story 110 AC 3).
 *
 * Doctor reports the same verdict the CI gate has — `arch:check --changed` —
 * and never gates on it: the exit code below is only ever cosmetic text, and a
 * missing or failing checker degrades to one line instead of failing doctor.
 *
 * Availability is looked up at the invocation's own project root and never in
 * an ancestor: doctor reports on the project it was pointed at, and a parent
 * repository's gate must never be run against a nested project. A project with
 * no `mountains/arch` at all (every installed-user project) gets no line: there
 * is nothing for that project to check, so silence is the correct report.
 */
const ARCH_CLI_SEGMENTS = ["mountains", "arch", "dist", "cli.js"] as const;
const ARCH_PACKAGE_SEGMENTS = ["mountains", "arch", "package.json"] as const;
const ARCH_CHECK_TIMEOUT_MS = 30_000;

interface ArchCheckOutcome {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

type ArchCheckSpawn = (input: {
  readonly cliPath: string;
  readonly cwd: string;
}) => Promise<ArchCheckOutcome>;

type ArchCliAvailability =
  | { readonly status: "ready"; readonly cliPath: string }
  | { readonly status: "unbuilt" }
  | { readonly status: "absent" };

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch (error) {
    if (hasErrorCode(error) && (error.code === "ENOENT" || error.code === "ENOTDIR")) {
      return false;
    }
    // Unreadable is not absent: let the spawn attempt report the real reason.
    return true;
  }
}

/** Classifies the project root: a built arch CLI, an unbuilt one, or neither. */
export async function locateArchCli(cwd: string): Promise<ArchCliAvailability> {
  const cliPath = join(cwd, ...ARCH_CLI_SEGMENTS);
  if (await pathExists(cliPath)) {
    return { status: "ready", cliPath };
  }
  if (await pathExists(join(cwd, ...ARCH_PACKAGE_SEGMENTS))) {
    return { status: "unbuilt" };
  }
  return { status: "absent" };
}

const NO_ARCH_VIOLATIONS = "arch:check --changed: no strict violations in touched files.";
const ARCH_REPORTING_NOTE =
  "arch:check --changed: reporting only; the CI gate is the blocking caller.";

/**
 * One arch violation, in doctor's own style: the same fields the CI gate prints,
 * including the diagnostic's one-line `Fix:` recipe. That recipe is the
 * remediation (the arch contract calls it the most valuable part), so dropping
 * it would leave a reader with the symptom and no remediation — doctor's
 * `formatDeprecationFinding` already appends `Replacement: …` for the same
 * reason. A diagnostic without a `fix` degrades to the bare line.
 */
function archViolationLine(diagnostic: Record<string, unknown>): string | null {
  // Manifest diagnostics carry `rule`; operational findings (an unresolved
  // import) carry a stable `code` instead. Accept both so doctor always shows
  // the file, position, message, and fix recipe.
  const rule =
    typeof diagnostic.rule === "string"
      ? diagnostic.rule
      : typeof diagnostic.code === "string"
        ? diagnostic.code
        : null;
  const file = typeof diagnostic.file === "string" ? diagnostic.file : null;
  if (rule === null || file === null) {
    return null;
  }
  const line = typeof diagnostic.line === "number" ? `:${diagnostic.line}` : "";
  const message = typeof diagnostic.message === "string" ? diagnostic.message : "";
  const fix =
    typeof diagnostic.fix === "string" && diagnostic.fix.length > 0
      ? `  Fix: ${diagnostic.fix}`
      : "";
  return `  ${rule}  ${file}${line}  ${message}${fix}`;
}

function firstLine(text: string): string {
  const line = text.split("\n").find((candidate) => candidate.trim().length > 0);
  return line === undefined ? "" : line.trim();
}

/**
 * Renders one arch verdict. `--changed --json` is machine-read so a reworded
 * human rendering cannot change doctor's report; anything unreadable becomes a
 * single explicit line rather than a stack trace or a gating failure.
 */
export function summarizeArchCheck(
  availability: ArchCliAvailability,
  outcome: ArchCheckOutcome | { readonly error: string } | null,
): readonly string[] {
  if (availability.status === "absent") {
    return [];
  }
  if (availability.status === "unbuilt") {
    return [
      "arch:check --changed: not available (mountains/arch is not built; run `pnpm --filter @trailstep/factory-arch build`).",
    ];
  }
  if (outcome === null) {
    return ["arch:check --changed: not run."];
  }
  if ("error" in outcome) {
    return [`arch:check --changed: not available (${outcome.error}).`];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(outcome.stdout);
  } catch {
    const detail =
      firstLine(outcome.stderr) || firstLine(outcome.stdout) || `exit ${outcome.exitCode}`;
    return [`arch:check --changed: no readable report (${detail}).`];
  }
  if (!Array.isArray(parsed)) {
    return ["arch:check --changed: no readable report (unexpected JSON shape)."];
  }

  const violationLines = parsed
    .filter((diagnostic): diagnostic is Record<string, unknown> => isRecord(diagnostic))
    .map(archViolationLine)
    .filter((line): line is string => line !== null);

  if (violationLines.length === 0) {
    return [NO_ARCH_VIOLATIONS];
  }
  return [
    `arch:check --changed: ${violationLines.length} strict violation(s) in touched files.`,
    ...violationLines,
    ARCH_REPORTING_NOTE,
  ];
}

const defaultArchCheckSpawn: ArchCheckSpawn = async ({ cliPath, cwd }) =>
  new Promise<ArchCheckOutcome>((resolve, reject) => {
    const child = spawn(process.execPath, [cliPath, "--changed", "--json"], {
      cwd,
      shell: false,
      windowsHide: true,
      timeout: ARCH_CHECK_TIMEOUT_MS,
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8");
    child.stderr?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk: string) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ exitCode: code ?? 1, stdout, stderr }));
  });

/** The doctor's arch lines; empty when the project has no arch checker. */
async function reportArchChanged(
  projectRoot: string,
  spawnArchCheck: ArchCheckSpawn = defaultArchCheckSpawn,
): Promise<readonly string[]> {
  const availability = await locateArchCli(projectRoot);
  if (availability.status !== "ready") {
    return summarizeArchCheck(availability, null);
  }
  try {
    const outcome = await spawnArchCheck({ cliPath: availability.cliPath, cwd: projectRoot });
    return summarizeArchCheck(availability, outcome);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return summarizeArchCheck(availability, { error: message });
  }
}
