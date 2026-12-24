import type { CliCommandContext } from "../../../../command-contract/command-contract.js";
import {
  type DeprecationFinding,
  resolveDeprecationScanTargets,
  resolveInstalledTrailStepVersions,
  scanWorkflowSourceForDeprecations,
} from "../../../../notices/deprecations/deprecations.js";
import type {
  TrailStepSelfUpdatePlan,
  UpdateCommandArgs,
  WorkflowPackageUpdatePlan,
} from "../../../../notices/updates/updates.js";
import { projectScope } from "../../../../project/scope/scope.js";

export interface CollectPreflightFindingsOptions {
  readonly args: UpdateCommandArgs;
  readonly context: CliCommandContext;
  readonly selfPlan?: TrailStepSelfUpdatePlan;
  readonly globalProviderPlan?: TrailStepSelfUpdatePlan;
  readonly workflowPlan?: WorkflowPackageUpdatePlan;
}

/**
 * Scans the sources that the planned update would touch for deprecated
 * TrailStep APIs. Findings are advisory except for `blocking` ones, which
 * stop the update unless `--force` is passed.
 */
export async function collectPreflightFindings({
  args,
  context,
  selfPlan,
  globalProviderPlan,
  workflowPlan,
}: CollectPreflightFindingsOptions): Promise<readonly DeprecationFinding[]> {
  const findings: DeprecationFinding[] = [];
  const projectRoot = (await projectScope(context)).projectRoot;
  const installedVersions = await resolveInstalledTrailStepVersions({ cwd: projectRoot });
  const targetTrailStepVersions =
    selfPlan || globalProviderPlan
      ? versionsForPreflight(installedVersions, [selfPlan, globalProviderPlan])
      : installedVersions;

  if (selfPlan || globalProviderPlan) {
    const versionsByPackageName = targetTrailStepVersions;

    const targets = await resolveDeprecationScanTargets({
      cwd: projectRoot,
      homeDir: context.homeDir,
      includeDiscovered: true,
    });
    findings.push(...(await scanTargets(targets, versionsByPackageName, context)));
  }

  if (workflowPlan) {
    const targets = workflowPlan.targets.flatMap((target) =>
      target.sourceFiles.map((sourceFile) => ({ sourceFile })),
    );
    const versionsByPackageName =
      args.scope.kind === "all" ? targetTrailStepVersions : installedVersions;
    findings.push(...(await scanTargets(targets, versionsByPackageName, context)));
  }

  return dedupeFindings(findings);
}

async function scanTargets(
  targets: readonly { readonly sourceFile: string }[],
  versionsByPackageName: ReadonlyMap<
    string,
    { readonly installedVersion?: string; readonly targetVersion: string }
  >,
  context: CliCommandContext,
): Promise<readonly DeprecationFinding[]> {
  const findings: DeprecationFinding[] = [];
  for (const target of targets) {
    try {
      findings.push(
        ...(await scanWorkflowSourceForDeprecations({
          sourceFile: target.sourceFile,
          versionsByPackageName,
          manifest: context.deprecationManifest,
        })),
      );
    } catch {
      // Missing/unreadable targets are non-finding scan skips for update preflight.
    }
  }
  return findings;
}

function versionsForPreflight(
  installedVersions: ReadonlyMap<
    string,
    { readonly installedVersion?: string; readonly targetVersion: string }
  >,
  plans: readonly (TrailStepSelfUpdatePlan | undefined)[],
): Map<string, { readonly installedVersion?: string; readonly targetVersion: string }> {
  const versionsByPackageName = new Map(installedVersions);
  for (const plan of plans) {
    for (const target of plan?.targets ?? []) {
      const installedVersion = installedVersions.get(target.packageName)?.installedVersion;
      versionsByPackageName.set(target.packageName, {
        ...(installedVersion === undefined ? {} : { installedVersion }),
        targetVersion: target.targetVersion,
      });
    }
  }
  return versionsByPackageName;
}

function dedupeFindings(findings: readonly DeprecationFinding[]): readonly DeprecationFinding[] {
  const seen = new Set<string>();
  return findings.filter((finding) => {
    const key = `${finding.sourceFile}\0${finding.packageName}\0${finding.symbol}\0${finding.line}\0${finding.column}\0${finding.targetVersion}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}
