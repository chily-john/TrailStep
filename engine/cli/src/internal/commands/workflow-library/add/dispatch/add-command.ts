import { offerMcpRegistration } from "../../../../agents/mcp/registration/registration.js";
import type {
  CliCommand,
  CliCommandContext,
} from "../../../../command-contract/command-contract.js";
import { promptSelect } from "../../../../project/prompts/prompts.js";
import { projectScopeLocation } from "../../../../project/scope/scope.js";
import { WorkflowPackageInstallError } from "../../../../workflows/packages/packages.js";
import { writeWorkflowRegistryEntries } from "../../../../workflows/registry/registry.js";
import {
  type AddRegistrationPlan,
  applyRecommendedConfigForPreparedSource,
  buildAddRegistrationPlan,
  generateMcpToolJsonForRegistration,
  promptForUncoveredWorkflowRolesForRegistrations,
} from "../registration/registration.js";
import {
  type PreparedAddSource,
  prepareAddSource,
  reportPackageAddInstallCleanup,
} from "../source/source.js";
import type { AddCommandArgs } from "./add-command.types.js";
import { parseAddCommandArgs } from "./argv.js";
import { runPackageAddDryRun } from "./dry-run.js";

/**
 * Default registration scope when `--scope` is omitted.
 *
 * One answer for interactive and headless alike: `local`. An automated/agent invocation must
 * never silently commit to the team's shared `project` config. Callers who want the shared
 * config pass `--scope project` explicitly.
 */
const DEFAULT_ADD_SCOPE = "local" as const;

const SCOPE_PROMPT_LABEL =
  "Where should this workflow be registered? (local = just you on this repo [default], " +
  "project = shared with your team, global = across all your projects)";

export const addCommand: CliCommand<AddCommandArgs> = {
  name: "add",
  parseArgs(argv: readonly string[]): AddCommandArgs {
    return parseAddCommandArgs(argv);
  },
  async run(args: AddCommandArgs, context: CliCommandContext): Promise<number> {
    const scope =
      args.scope ??
      (args.yes
        ? DEFAULT_ADD_SCOPE
        : await promptSelect(
            SCOPE_PROMPT_LABEL,
            ["local", "project", "global"] as const,
            context.prompts,
            "trailstep add requires --scope <local|project|global>.",
          ));

    if (args.dryRun) {
      return runPackageAddDryRun(args, scope, context);
    }

    let preparedSource: PreparedAddSource;
    try {
      preparedSource = await prepareAddSource(args.source, scope, context, { headless: args.yes });
    } catch (error) {
      if (error instanceof WorkflowPackageInstallError) {
        context.io.writeError(error.message);
        return 1;
      }
      throw error;
    }
    if (preparedSource.status === "cancelled") {
      return 0;
    }
    let registrationPlan: AddRegistrationPlan;
    try {
      registrationPlan = await buildAddRegistrationPlan({ args, scope, preparedSource, context });
    } catch (error) {
      await reportPackageAddInstallCleanup(preparedSource, context);
      throw error;
    }
    if (registrationPlan.status === "cancelled") {
      await reportPackageAddInstallCleanup(preparedSource, context);
      return 0;
    }

    const {
      namespace,
      registrations,
      registrationConflicts,
      successfulRegistrations,
      skippedConflicts,
    } = registrationPlan;

    const registryContext = await projectScopeLocation(context);
    const projectRoot = registryContext.projectRoot;
    if (successfulRegistrations.length > 0) {
      try {
        await writeWorkflowRegistryEntries(
          scope,
          successfulRegistrations.map((registration) => ({
            namespace,
            name: registration.name,
            targetRef: registration.registryTarget.targetRef,
            ...(registration.registryTarget.metadata === undefined
              ? {}
              : { metadata: registration.registryTarget.metadata }),
          })),
          registryContext,
        );
      } catch (error) {
        await reportPackageAddInstallCleanup(preparedSource, context);
        throw error;
      }
    } else {
      await reportPackageAddInstallCleanup(preparedSource, context);
    }

    for (const registration of successfulRegistrations) {
      context.io.writeLine(
        `Registered ${namespace}/${registration.name} -> ${registration.registryTarget.targetRef} in ${scope} config.`,
      );
    }

    for (const registration of successfulRegistrations) {
      await generateMcpToolJsonForRegistration(namespace, registration, projectRoot, context);
    }

    if (successfulRegistrations.length > 0) {
      await applyRecommendedConfigForPreparedSource(preparedSource, scope, context);
    }

    if (!args.yes) {
      await promptForUncoveredWorkflowRolesForRegistrations(
        { scope, registrations: successfulRegistrations },
        context,
      );
    }

    if (registrations.length > 1 || skippedConflicts > 0 || registrationConflicts.length > 0) {
      context.io.writeLine(
        `Summary: registered ${successfulRegistrations.length}, skipped conflicts ${skippedConflicts}.`,
      );
    }

    await offerMcpRegistration({
      projectDir: projectRoot,
      io: context.io,
      assumeYes: args.yes,
      scope,
      ...(context.prompts === undefined ? {} : { prompts: context.prompts }),
      ...(context.env === undefined ? {} : { env: context.env }),
      ...(context.homeDir === undefined ? {} : { homeDir: context.homeDir }),
    });

    return 0;
  },
};
