import {
  type CatalogCommandLiteral,
  type CliCommand,
  COMMAND_CATALOG,
} from "../../command-contract/command-contract.js";
import { agentsCommand } from "../integrations/agents/dispatch/dispatch.js";
import { mcpCommand } from "../integrations/mcp/mcp.js";
import { providersCommand } from "../integrations/providers/dispatch/dispatch.js";
import { skillCheckCommand } from "../integrations/skill-check/skill-check.js";
import { doctorCommand } from "../project-maintenance/doctor/doctor.js";
import { initCommand } from "../project-maintenance/init/init.js";
import { scheduleCommand } from "../project-maintenance/schedule/schedule.js";
import { storageCommand } from "../project-maintenance/storage/storage.js";
import { updateCommand } from "../project-maintenance/update/dispatch/dispatch.js";
import { answerCommand } from "../run-control/answer/answer.js";
import { cancelCommand } from "../run-control/cancel/cancel.js";
import { continueCommand } from "../run-control/continue/continue.js";
import { openCommand } from "../run-lifecycle/open/open.js";
import { outputCommand } from "../run-lifecycle/output/output.js";
import { pipeCommand } from "../run-lifecycle/pipe/pipe.js";
import { psCommand } from "../run-lifecycle/ps/ps.js";
import { retryCommand } from "../run-lifecycle/retry/retry.js";
import { runOrOpenCommand } from "../run-lifecycle/run-or-open/run-or-open.js";
import { runsCommand } from "../run-lifecycle/runs/runs.js";
import { watchCommand } from "../run-lifecycle/watch/watch.js";
import { addCommand } from "../workflow-library/add/dispatch/dispatch.js";
import { inputTemplateCommand } from "../workflow-library/input-template/input-template.js";
import { removeCommand } from "../workflow-library/remove/remove.js";
import { workflowsCommand } from "../workflow-library/workflows/workflows.js";

const COMMAND_IMPLEMENTATIONS: Record<CatalogCommandLiteral, CliCommand<unknown>> = {
  open: openCommand as CliCommand<unknown>,
  add: addCommand as CliCommand<unknown>,
  remove: removeCommand as CliCommand<unknown>,
  init: initCommand as CliCommand<unknown>,
  agents: agentsCommand as CliCommand<unknown>,
  providers: providersCommand as CliCommand<unknown>,
  workflows: workflowsCommand as CliCommand<unknown>,
  "input-template": inputTemplateCommand as CliCommand<unknown>,
  output: outputCommand as CliCommand<unknown>,
  watch: watchCommand as CliCommand<unknown>,
  continue: continueCommand as CliCommand<unknown>,
  answer: answerCommand as CliCommand<unknown>,
  cancel: cancelCommand as CliCommand<unknown>,
  doctor: doctorCommand as CliCommand<unknown>,
  update: updateCommand as CliCommand<unknown>,
  run: runOrOpenCommand as CliCommand<unknown>,
  pipe: pipeCommand as CliCommand<unknown>,
  retry: retryCommand as CliCommand<unknown>,
  ps: psCommand as CliCommand<unknown>,
  runs: runsCommand as CliCommand<unknown>,
  mcp: mcpCommand as CliCommand<unknown>,
  "skill-check": skillCheckCommand as CliCommand<unknown>,
  storage: storageCommand as CliCommand<unknown>,
  schedule: scheduleCommand as CliCommand<unknown>,
};

/**
 * Resolves the CLI command implementation for a given argv.
 *
 * Dispatch shapes and placements come from the command catalog. This file
 * maps each catalog literal to its implementation; the exhaustive
 * `Record<CatalogCommandLiteral, ...>` makes an added/removed catalog entry a
 * type error here.
 */
export function resolveCommand(argv: readonly string[]): CliCommand<unknown> {
  if (argv.length === 0) {
    return COMMAND_IMPLEMENTATIONS.open;
  }

  const token = argv[0];
  const entry = COMMAND_CATALOG.find(
    (candidate) =>
      candidate.literal === token && (candidate.dispatch !== "single-token" || argv.length === 1),
  );
  if (entry !== undefined) {
    return COMMAND_IMPLEMENTATIONS[entry.literal];
  }

  return COMMAND_IMPLEMENTATIONS.run;
}
