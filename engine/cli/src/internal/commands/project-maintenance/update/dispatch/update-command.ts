import { findStaleTrackedPackagedTrailStepSkillInstallations } from "../../../../agents/trailstep-skill/trailstep-skill.js";
import {
  type CliCommand,
  type CliCommandContext,
  CliUsageError,
} from "../../../../command-contract/command-contract.js";
import { formatDeprecationFinding } from "../../../../notices/deprecations/deprecations.js";
import type { UpdateCommandArgs } from "../../../../notices/updates/updates.js";
import {
  type GlobalCliUpdatePlan,
  resolveGlobalCliUpdateTarget,
  resolveTrailStepSelfUpdateTargets,
  resolveWorkflowPackageUpdateTargets,
  type TrailStepSelfUpdatePlan,
  UpdateTargetResolutionError,
  type WorkflowPackageUpdatePlan,
} from "../../../../notices/updates/updates.js";
import {
  defaultPackageCommandRunner,
  NpmRegistryError,
} from "../../../../packages/installer/installer.js";
import { projectWorkspace, scopeLayout } from "../../../../project/scope/scope.js";
import {
  applyRecommendedConfigApplications,
  confirmRecommendedConfigAdditions,
  planRecommendedConfigApplications,
  type RecommendedConfigApplication,
  recommendedConfigPackagesWithAdditions,
  refreshTrailStepSkillsAfterUpdate,
} from "../refresh/refresh.js";
import { createDependencyUpdateGroups, isChangedDependencyUpdate } from "./dependency-groups.js";
import { installDependencyUpdateGroups } from "./dependency-install.js";
import { parseUpdateInvocation } from "./parse-update-invocation.js";
import { collectPreflightFindings } from "./preflight.js";

export const updateCommand: CliCommand<UpdateCommandArgs> = {
  name: "update",
  parseArgs: parseUpdateInvocation,
  async run(args, context) {
    try {
      const workspace = await projectWorkspace(context);
      const projectRoot = workspace.projectRoot;
      const globalPackageLayout = scopeLayout("global", {
        projectRoot,
        homeDir: workspace.homeDir,
      });
      const globalCliPlan =
        args.scope.kind === "global" || args.scope.kind === "all"
          ? await resolveGlobalCliUpdateTarget({
              cwd: projectRoot,
              packageCommandRunner: context.packageCommandRunner,
            })
          : undefined;
      const selfPlan =
        args.scope.kind === "project" || args.scope.kind === "all"
          ? await resolveTrailStepSelfUpdateTargets({
              cwd: projectRoot,
              packageCommandRunner: context.packageCommandRunner,
            })
          : undefined;
      const globalProviderPlan =
        args.scope.kind === "all"
          ? await resolveTrailStepSelfUpdateTargets({
              cwd: globalPackageLayout.packageInstallRoot,
              packageCommandRunner: context.packageCommandRunner,
            })
          : undefined;
      const workflowPlan =
        args.scope.kind === "all" ||
        args.scope.kind === "workflows" ||
        args.scope.kind === "workflow"
          ? await resolveWorkflowPackageUpdateTargets({
              cwd: projectRoot,
              homeDir: context.homeDir,
              scope: args.scope,
              packageCommandRunner: context.packageCommandRunner,
            })
          : undefined;

      const workflowTargetsToApply = (workflowPlan?.targets ?? []).filter(
        isChangedDependencyUpdate,
      );
      const workflowPlanToApply =
        workflowPlan === undefined
          ? undefined
          : { ...workflowPlan, targets: workflowTargetsToApply };

      const findings = await collectPreflightFindings({
        args,
        context,
        selfPlan,
        globalProviderPlan,
        workflowPlan: workflowPlanToApply,
      });
      const blocked = findings.some((finding) => finding.severity === "blocking");
      for (const finding of findings) {
        context.io.writeLine(formatDeprecationFinding(finding));
      }
      if (blocked && !args.force) {
        context.io.writeError(
          "Update blocked: blocking deprecation findings found. Re-run with --force to continue.",
        );
        return 1;
      }
      if (blocked && args.force) {
        context.io.writeLine(
          "Warning: --force set; continuing despite blocking deprecation findings.",
        );
      }

      for (const skip of workflowPlan?.skips ?? []) {
        context.io.writeLine(skip.message);
      }

      let recommendedConfigApplications = await planRecommendedConfigApplications(
        context,
        args.scope,
      );
      const hasRecommendedConfigAdditions = recommendedConfigApplicationsHaveAdditions(
        recommendedConfigApplications,
      );
      for (const application of recommendedConfigApplications) {
        if (application.addedAgents.length > 0 || application.addedWorkflowRoles.length > 0) {
          context.io.writeLine(
            `Planned recommended config additions from ${application.packageName}: add ${application.addedAgents.length} agent(s), ${application.addedWorkflowRoles.length} workflow role mapping(s).`,
          );
        }
        for (const conflict of application.conflicts) {
          context.io.writeError(`Warning: recommended config conflict: ${conflict}`);
        }
      }

      const staleSkillInstallations =
        await findStaleTrackedPackagedTrailStepSkillInstallations(context);
      const hasGlobalCliChanges = (globalCliPlan?.targets.length ?? 0) > 0;
      const hasSelfChanges = (selfPlan?.targets.length ?? 0) > 0;
      const hasGlobalProviderChanges = (globalProviderPlan?.targets.length ?? 0) > 0;
      const hasWorkflowChanges = workflowTargetsToApply.length > 0;
      const hasSkillChanges = staleSkillInstallations.length > 0;
      const hasPackageChanges =
        hasGlobalCliChanges || hasSelfChanges || hasGlobalProviderChanges || hasWorkflowChanges;
      if (!hasPackageChanges && !hasSkillChanges && !hasRecommendedConfigAdditions) {
        context.io.writeLine(noChangesMessage(args, globalCliPlan, selfPlan, workflowPlan));
        return 0;
      }

      if (hasGlobalCliChanges && globalCliPlan) {
        context.io.writeLine("Planned global TrailStep CLI update:");
        for (const target of globalCliPlan.targets) {
          context.io.writeLine(
            `${target.packageName}: ${target.currentVersion} -> ${target.targetVersion} (${target.command} ${target.args.join(" ")})`,
          );
        }
      }

      if (hasSelfChanges && selfPlan) {
        context.io.writeLine("Planned TrailStep package updates:");
        for (const target of selfPlan.targets) {
          context.io.writeLine(
            `${target.packageName}: ${target.currentRange} -> ${target.targetVersion}`,
          );
        }
      }

      if (hasGlobalProviderChanges && globalProviderPlan) {
        context.io.writeLine(
          `Planned global TrailStep provider package updates (install root: ${globalPackageLayout.packageInstallRoot}):`,
        );
        for (const target of globalProviderPlan.targets) {
          context.io.writeLine(
            `  ${target.packageName}: ${target.currentRange} -> ${target.targetVersion}`,
          );
        }
      }

      if (hasWorkflowChanges) {
        context.io.writeLine("Planned workflow package updates:");
        for (const target of workflowTargetsToApply) {
          context.io.writeLine(
            `  ${target.packageName} (${target.installScope} install root: ${target.installRoot}): ${target.currentRange} -> ${target.targetVersion}`,
          );
        }
      }

      if (hasSkillChanges) {
        context.io.writeLine("Planned TrailStep packaged skill refresh:");
        for (const staleSkill of staleSkillInstallations) {
          context.io.writeLine(`  ${staleSkill.target} skills tracked in ${staleSkill.configPath}`);
        }
      }

      const updateGroups = createDependencyUpdateGroups({
        selfUpdates: [...(selfPlan?.targets ?? []), ...(globalProviderPlan?.targets ?? [])],
        workflowUpdates: workflowTargetsToApply,
      });
      const hasOtherChanges = hasPackageChanges || hasSkillChanges;
      const confirmed = await confirmUpdate(args, context, {
        hasPackageChanges,
        hasSkillChanges,
        hasRecommendedConfigAdditions,
      });
      if (!confirmed) {
        context.io.writeLine("Update cancelled.");
        return 0;
      }

      // Split consent: when recommended config additions ride along with other
      // changes, ask separately so accepting package/skill updates does not force
      // config additions. With --yes the blanket confirm already applies everything.
      let applyRecommendedConfig = hasRecommendedConfigAdditions;
      if (
        hasRecommendedConfigAdditions &&
        hasOtherChanges &&
        !args.assumeYes &&
        context.prompts?.confirm !== undefined
      ) {
        applyRecommendedConfig = await confirmRecommendedConfigAdditions(
          context.prompts.confirm,
          recommendedConfigApplications,
        );
        if (!applyRecommendedConfig) {
          context.io.writeLine(
            `Skipped recommended config additions from ${recommendedConfigPackagesWithAdditions(
              recommendedConfigApplications,
            ).join(", ")} (declined); applying the remaining updates.`,
          );
        }
      }

      const runPackageCommand = context.packageCommandRunner ?? defaultPackageCommandRunner;
      if (globalCliPlan) {
        for (const target of globalCliPlan.targets) {
          const installResult = await runPackageCommand({
            command: target.command,
            args: target.args,
            cwd: projectRoot,
          });
          if (installResult.exitCode !== 0) {
            context.io.writeError(
              `Global TrailStep CLI update failed with exit code ${installResult.exitCode}.`,
            );
            if (installResult.stderr) {
              context.io.writeError(installResult.stderr);
            }
            return 1;
          }
          context.io.writeLine(
            "Updated global TrailStep CLI. The updated binary will be used by the next trailstep process.",
          );
        }
      }

      const installFailure = await installDependencyUpdateGroups(
        updateGroups,
        context,
        runPackageCommand,
      );
      if (installFailure !== undefined) {
        context.io.writeError(
          `Install failed with exit code ${installFailure.exitCode} in ${installFailure.installRoot}.`,
        );
        if (installFailure.stderr) {
          context.io.writeError(installFailure.stderr);
        }
        return 1;
      }
      if (hasSkillChanges || hasGlobalCliChanges) {
        await refreshTrailStepSkillsAfterUpdate(context);
      }
      if (hasPackageChanges) {
        // Package installs may have changed each workflow package's
        // `trailstep.recommendedConfig`; re-read it now so newly published
        // recommendations drive the prompt/apply decision instead of the
        // pre-update version's plan. This also covers a package gaining its
        // first-ever recommendation in the updated version.
        const refreshedApplications = await planRecommendedConfigApplications(context, args.scope);
        if (
          !applyRecommendedConfig &&
          !hasRecommendedConfigAdditions &&
          recommendedConfigApplicationsHaveAdditions(refreshedApplications)
        ) {
          if (args.assumeYes) {
            applyRecommendedConfig = true;
          } else if (context.prompts?.confirm !== undefined) {
            applyRecommendedConfig = await confirmRecommendedConfigAdditions(
              context.prompts.confirm,
              refreshedApplications,
            );
            if (!applyRecommendedConfig) {
              context.io.writeLine(
                `Skipped recommended config additions from ${recommendedConfigPackagesWithAdditions(
                  refreshedApplications,
                ).join(", ")} (declined); applying the remaining updates.`,
              );
            }
          }
        }
        recommendedConfigApplications = refreshedApplications;
      }
      if (applyRecommendedConfig) {
        await applyRecommendedConfigApplications(recommendedConfigApplications, context);
      }
      context.io.writeLine("Update complete.");
      return 0;
    } catch (error) {
      if (error instanceof NpmRegistryError || error instanceof UpdateTargetResolutionError) {
        context.io.writeError(error.message);
        return 1;
      }
      throw error;
    }
  },
};

function recommendedConfigApplicationsHaveAdditions(
  applications: readonly RecommendedConfigApplication[],
): boolean {
  return applications.some(
    (application) =>
      application.addedAgents.length > 0 || application.addedWorkflowRoles.length > 0,
  );
}

function noChangesMessage(
  args: UpdateCommandArgs,
  globalCliPlan: GlobalCliUpdatePlan | undefined,
  selfPlan: TrailStepSelfUpdatePlan | undefined,
  workflowPlan: WorkflowPackageUpdatePlan | undefined,
): string {
  if (args.scope.kind === "global" && globalCliPlan) {
    return `Global TrailStep CLI is already current (@trailstep/cli ${globalCliPlan.currentVersion}).`;
  }
  if (args.scope.kind === "workflows" || args.scope.kind === "workflow") {
    return "No workflow package updates are available.";
  }
  if (args.scope.kind === "project" && (selfPlan?.currentPackageNames.length ?? 0) === 0) {
    return "No TrailStep package dependencies found in package.json; add @trailstep/cli to this project or update a global CLI install with your package manager.";
  }
  return (workflowPlan?.skips.length ?? 0) > 0
    ? "No package updates to apply."
    : "No changes needed.";
}

async function confirmUpdate(
  args: UpdateCommandArgs,
  context: CliCommandContext,
  plan: {
    readonly hasPackageChanges: boolean;
    readonly hasSkillChanges: boolean;
    readonly hasRecommendedConfigAdditions: boolean;
  },
): Promise<boolean> {
  if (args.assumeYes) {
    return true;
  }
  if (!context.prompts?.confirm) {
    throw new CliUsageError(
      "Update requires --yes, --assume-yes, or an interactive confirm prompt before writing.",
    );
  }
  return context.prompts.confirm(
    plan.hasPackageChanges
      ? "Apply package updates and run install?"
      : plan.hasSkillChanges
        ? "Refresh tracked TrailStep skills?"
        : "Apply recommended config additions?",
  );
}
