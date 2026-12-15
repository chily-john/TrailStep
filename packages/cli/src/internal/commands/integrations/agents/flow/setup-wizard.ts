import {
  hasConfiguredAgentEntries,
  runAgentSetupWizard,
} from "../../../../agents/config/config.js";
import type { CliCommandContext } from "../../../../command-contract/command-contract.js";
import { CliUsageError } from "../../../../command-contract/command-contract.js";
import {
  type ConfigScopeLocation,
  configScopePath,
  loadConfigScope,
  mutateConfigScope,
  writeConfigScopeErrors,
} from "../../../../project/config/config.js";
import { projectScope } from "../../../../project/scope/scope.js";

import { buildInteractiveRows, scopeForInteractiveLabel } from "../entry/entry.js";
import { createNamedAgent, editNamedAgent } from "./named-agent.js";
import { PROVIDER_CHOICES } from "./provider-choices.js";
import { editWorkflowRole } from "./workflow-role.js";

const INTERACTIVE_SCOPES = ["local", "project", "global"] as const;

export async function runInteractiveAgents(context: CliCommandContext): Promise<number> {
  if (context.prompts === undefined) {
    throw new CliUsageError("trailstep agents requires prompts for interactive mode.");
  }

  const scopeLabel = await context.prompts.select("Scope", INTERACTIVE_SCOPES);
  const scope = scopeForInteractiveLabel(scopeLabel);
  const location: ConfigScopeLocation = {
    projectRoot: (await projectScope(context)).projectRoot,
    homeDir: context.homeDir,
  };
  const configPath = configScopePath(scope, location);
  const config = (await loadConfigScope(scope, location)).value ?? {};
  if (!hasConfiguredAgentEntries(config)) {
    const nextConfig = await runAgentSetupWizard({
      config,
      agentName: "default",
      prompts: context.prompts,
      providerChoices: PROVIDER_CHOICES,
      cwd: context.cwd,
      io: context.io,
      packageCommandRunner: context.packageCommandRunner,
      env: context.env ?? {},
    });
    const result = await mutateConfigScope(scope, location, () => nextConfig);
    writeConfigScopeErrors(context.io, result.errors);
    context.io.writeLine(`Wrote agent default to ${configPath}.`);
    return 0;
  }

  const rows = await buildInteractiveRows(scope, context);
  const selected = await context.prompts.select(`${scopeLabel} agents`, [
    ...rows.map((row) => row.label),
    "+ Create new agent",
    "Done",
  ]);
  if (selected === "Done") {
    return 0;
  }

  if (selected === "+ Create new agent") {
    await createNamedAgent(scope, context);
    return 0;
  }

  const row = rows.find((candidate) => candidate.label === selected);
  if (row?.kind === "named-agent") {
    await editNamedAgent(row, scope, context);
  } else if (row?.kind === "workflow-role") {
    await editWorkflowRole(row, scope, context);
  }
  return 0;
}
