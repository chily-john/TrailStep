import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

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
import { runCommand } from "../run-lifecycle/run/run.js";
import { runOrOpenCommand } from "../run-lifecycle/run-or-open/run-or-open.js";
import { runsCommand } from "../run-lifecycle/runs/runs.js";
import { watchCommand } from "../run-lifecycle/watch/watch.js";
import { addCommand } from "../workflow-library/add/dispatch/dispatch.js";
import { inputTemplateCommand } from "../workflow-library/input-template/input-template.js";
import { removeCommand } from "../workflow-library/remove/remove.js";
import { workflowsCommand } from "../workflow-library/workflows/workflows.js";
import { resolveCommand } from "./command-registry.js";

interface RegisteredCommandEntry {
  readonly literal: string;
  readonly folder: string;
  readonly doorPath: string;
  readonly command: CliCommand<unknown>;
}

const REGISTERED_COMMANDS: readonly RegisteredCommandEntry[] = [
  {
    literal: "add",
    folder: "workflow-library/add",
    doorPath: "workflow-library/add/dispatch/dispatch.ts",
    command: addCommand as CliCommand<unknown>,
  },
  {
    literal: "remove",
    folder: "workflow-library/remove",
    doorPath: "workflow-library/remove/remove.ts",
    command: removeCommand as CliCommand<unknown>,
  },
  {
    literal: "init",
    folder: "project-maintenance/init",
    doorPath: "project-maintenance/init/init.ts",
    command: initCommand as CliCommand<unknown>,
  },
  {
    literal: "agents",
    folder: "integrations/agents",
    doorPath: "integrations/agents/dispatch/dispatch.ts",
    command: agentsCommand as CliCommand<unknown>,
  },
  {
    literal: "answer",
    folder: "run-control/answer",
    doorPath: "run-control/answer/answer.ts",
    command: answerCommand as CliCommand<unknown>,
  },
  {
    literal: "providers",
    folder: "integrations/providers",
    doorPath: "integrations/providers/dispatch/dispatch.ts",
    command: providersCommand as CliCommand<unknown>,
  },
  {
    literal: "mcp",
    folder: "integrations/mcp",
    doorPath: "integrations/mcp/mcp.ts",
    command: mcpCommand as CliCommand<unknown>,
  },
  {
    literal: "workflows",
    folder: "workflow-library/workflows",
    doorPath: "workflow-library/workflows/workflows.ts",
    command: workflowsCommand as CliCommand<unknown>,
  },
  {
    literal: "input-template",
    folder: "workflow-library/input-template",
    doorPath: "workflow-library/input-template/input-template.ts",
    command: inputTemplateCommand as CliCommand<unknown>,
  },
  {
    literal: "output",
    folder: "run-lifecycle/output",
    doorPath: "run-lifecycle/output/output.ts",
    command: outputCommand as CliCommand<unknown>,
  },
  {
    literal: "retry",
    folder: "run-lifecycle/retry",
    doorPath: "run-lifecycle/retry/retry.ts",
    command: retryCommand as CliCommand<unknown>,
  },
  {
    literal: "runs",
    folder: "run-lifecycle/runs",
    doorPath: "run-lifecycle/runs/runs.ts",
    command: runsCommand as CliCommand<unknown>,
  },
  {
    literal: "storage",
    folder: "project-maintenance/storage",
    doorPath: "project-maintenance/storage/storage.ts",
    command: storageCommand as CliCommand<unknown>,
  },
  {
    literal: "skill-check",
    folder: "integrations/skill-check",
    doorPath: "integrations/skill-check/skill-check.ts",
    command: skillCheckCommand as CliCommand<unknown>,
  },
  {
    literal: "continue",
    folder: "run-control/continue",
    doorPath: "run-control/continue/continue.ts",
    command: continueCommand as CliCommand<unknown>,
  },
  {
    literal: "cancel",
    folder: "run-control/cancel",
    doorPath: "run-control/cancel/cancel.ts",
    command: cancelCommand as CliCommand<unknown>,
  },
  {
    literal: "update",
    folder: "project-maintenance/update",
    doorPath: "project-maintenance/update/dispatch/dispatch.ts",
    command: updateCommand as CliCommand<unknown>,
  },
  {
    literal: "doctor",
    folder: "project-maintenance/doctor",
    doorPath: "project-maintenance/doctor/doctor.ts",
    command: doctorCommand as CliCommand<unknown>,
  },
  {
    literal: "watch",
    folder: "run-lifecycle/watch",
    doorPath: "run-lifecycle/watch/watch.ts",
    command: watchCommand as CliCommand<unknown>,
  },
  {
    literal: "open",
    folder: "run-lifecycle/open",
    doorPath: "run-lifecycle/open/open.ts",
    command: openCommand as CliCommand<unknown>,
  },
];

/**
 * Folder doors that live under `commands/` but are not commands. Their names
 * predict a command (observe/input) or a lookup seam (registry), so they are
 * declared here with the reason instead of adding an arch rule.
 */
const NON_COMMAND_FOLDERS: readonly { readonly door: string; readonly reason: string }[] = [
  {
    door: "observe/observe.ts",
    reason: "shared terminal-event and wait-run helpers seam, not a command",
  },
  {
    door: "input/input.ts",
    reason: "shared run-input and override helpers seam, not a command",
  },
  {
    door: "registry/registry.ts",
    reason: "command lookup door, not a command",
  },
];

const FALLBACK_DISPATCHER = {
  name: "run-or-open",
  doorPath: "run-lifecycle/run-or-open/run-or-open.ts",
  serves: [{ token: "run", doorPath: "run-lifecycle/run/run.ts" }],
} as const;

const COMMANDS_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function collectCommandDoors(): readonly string[] {
  const doors: string[] = [];
  for (const band of readdirSync(COMMANDS_ROOT, { withFileTypes: true })) {
    if (!band.isDirectory()) {
      continue;
    }
    const bandRoot = join(COMMANDS_ROOT, band.name);
    if (existsSync(join(bandRoot, `${band.name}.ts`))) {
      doors.push(`${band.name}/${band.name}.ts`);
    }
    for (const folder of readdirSync(bandRoot, { withFileTypes: true })) {
      if (!folder.isDirectory()) {
        continue;
      }
      if (existsSync(join(bandRoot, folder.name, `${folder.name}.ts`))) {
        doors.push(`${band.name}/${folder.name}/${folder.name}.ts`);
      }
    }
  }
  return doors.sort();
}

describe("command placement table", () => {
  it("maps every registered literal to a door exporting a CliCommand with that name", () => {
    for (const entry of REGISTERED_COMMANDS) {
      expect(entry.command.name).toBe(entry.literal);
      expect(typeof entry.command.parseArgs).toBe("function");
      expect(typeof entry.command.run).toBe("function");
      expect(entry.folder.split("/").at(-1)).toBe(entry.literal);
      expect(existsSync(join(COMMANDS_ROOT, entry.doorPath))).toBe(true);
      expect(resolveCommand([entry.literal])).toBe(entry.command);
    }
    expect(resolveCommand([])).toBe(openCommand);
  });

  it("accounts for every command-band folder door", () => {
    const registeredDoors = new Set(REGISTERED_COMMANDS.map((entry) => entry.doorPath));
    const dispatcherDoors = new Set<string>([
      FALLBACK_DISPATCHER.doorPath,
      ...FALLBACK_DISPATCHER.serves.map((served) => served.doorPath),
    ]);
    const nonCommandDoors = new Set(NON_COMMAND_FOLDERS.map((entry) => entry.door));

    const unaccounted = collectCommandDoors().filter(
      (door) =>
        !registeredDoors.has(door) && !dispatcherDoors.has(door) && !nonCommandDoors.has(door),
    );
    expect(unaccounted).toEqual([]);
  });

  it("declares the fallback dispatcher and the tokens it serves", () => {
    expect(runOrOpenCommand.name).toBe(FALLBACK_DISPATCHER.name);
    expect(runCommand.name).toBe("run");
    expect(FALLBACK_DISPATCHER.serves).toEqual([
      { token: "run", doorPath: "run-lifecycle/run/run.ts" },
    ]);
    expect(REGISTERED_COMMANDS.some((entry) => entry.literal === "run")).toBe(false);
    expect(resolveCommand(["run"])).toBe(runOrOpenCommand);
    expect(existsSync(join(COMMANDS_ROOT, FALLBACK_DISPATCHER.doorPath))).toBe(true);
  });

  it("rejects unknown flags with one message shape across commands", () => {
    const cases: readonly { readonly command: string; readonly parse: () => unknown }[] = [
      { command: "cancel", parse: () => cancelCommand.parseArgs(["cancel", "--bogus"]) },
      { command: "continue", parse: () => continueCommand.parseArgs(["continue", "--bogus"]) },
      { command: "watch", parse: () => watchCommand.parseArgs(["watch", "run", "--bogus"]) },
      { command: "output", parse: () => outputCommand.parseArgs(["output", "run", "--bogus"]) },
      { command: "runs", parse: () => runsCommand.parseArgs(["runs", "--bogus"]) },
      {
        command: "retry",
        parse: () => retryCommand.parseArgs(["retry", "project/review", "run", "--bogus"]),
      },
      {
        command: "answer",
        parse: () => answerCommand.parseArgs(["answer", "run", "wait", "--json", "{}", "--bogus"]),
      },
      {
        command: "run",
        parse: () => runOrOpenCommand.parseArgs(["workflow", "--input", "{}", "extra"]),
      },
    ];

    for (const testCase of cases) {
      let message = "";
      try {
        testCase.parse();
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message.split("\n\n")[0]).toBe(
        `Unknown option for trailstep ${testCase.command}: ${
          testCase.command === "run" ? "extra" : "--bogus"
        }`,
      );
    }
  });
});
