import type { CliCommand } from "../../command-contract/command-contract.js";
import { agentsCommand } from "../integrations/agents/dispatch/dispatch.js";
import { mcpCommand } from "../integrations/mcp/mcp.js";
import { providersCommand } from "../integrations/providers/dispatch/dispatch.js";
import { skillCheckCommand } from "../integrations/skill-check/skill-check.js";
import { doctorCommand } from "../project-maintenance/doctor/doctor.js";
import { initCommand } from "../project-maintenance/init/init.js";
import { storageCommand } from "../project-maintenance/storage/storage.js";
import { updateCommand } from "../project-maintenance/update/dispatch/dispatch.js";
import { answerCommand } from "../run-control/answer/answer.js";
import { cancelCommand } from "../run-control/cancel/cancel.js";
import { continueCommand } from "../run-control/continue/continue.js";
import { openCommand } from "../run-lifecycle/open/open.js";
import { outputCommand } from "../run-lifecycle/output/output.js";
import { retryCommand } from "../run-lifecycle/retry/retry.js";
import { runOrOpenCommand } from "../run-lifecycle/run-or-open/run-or-open.js";
import { runsCommand } from "../run-lifecycle/runs/runs.js";
import { watchCommand } from "../run-lifecycle/watch/watch.js";
import { addCommand } from "../workflow-library/add/dispatch/dispatch.js";
import { inputTemplateCommand } from "../workflow-library/input-template/input-template.js";
import { removeCommand } from "../workflow-library/remove/remove.js";
import { workflowsCommand } from "../workflow-library/workflows/workflows.js";

/**
 * Resolves the CLI command implementation for a given argv.
 *
 * This is the only file that needs to change to register a new command.
 */
export function resolveCommand(argv: readonly string[]): CliCommand<unknown> {
  if (argv.length === 0) {
    return openCommand;
  }

  if (argv[0] === "add") {
    return addCommand;
  }

  if (argv[0] === "remove") {
    return removeCommand;
  }

  if (argv[0] === "init") {
    return initCommand;
  }

  if (argv[0] === "agents") {
    return agentsCommand;
  }

  if (argv[0] === "answer") {
    return answerCommand;
  }

  if (argv[0] === "providers") {
    return providersCommand;
  }

  if (argv[0] === "mcp") {
    return mcpCommand;
  }

  if (argv[0] === "workflows") {
    return workflowsCommand;
  }

  if (argv[0] === "input-template") {
    return inputTemplateCommand;
  }

  if (argv[0] === "output") {
    return outputCommand;
  }

  if (argv[0] === "retry") {
    return retryCommand;
  }

  if (argv[0] === "runs") {
    return runsCommand;
  }

  if (argv[0] === "storage") {
    return storageCommand;
  }

  if (argv.length === 1 && argv[0] === "skill-check") {
    return skillCheckCommand;
  }

  if (argv[0] === "continue") {
    return continueCommand;
  }

  if (argv[0] === "cancel") {
    return cancelCommand;
  }

  if (argv[0] === "update") {
    return updateCommand;
  }

  if (argv[0] === "doctor") {
    return doctorCommand;
  }

  if (argv[0] === "watch") {
    return watchCommand;
  }

  if (argv[0] === "open") {
    return openCommand;
  }

  return runOrOpenCommand;
}
