import { existsSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { COMMAND_CATALOG } from "../../command-contract/command-contract.js";
import { resolveCommand } from "./command-registry.js";

const COMMANDS_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

const FALLBACK_ENTRY = COMMAND_CATALOG.find((entry) => entry.dispatch === "fallback");
if (FALLBACK_ENTRY === undefined) {
  throw new Error("command catalog must declare a fallback dispatcher");
}
const REGISTERED_COMMANDS = COMMAND_CATALOG.filter((entry) => entry.dispatch !== "fallback");
const REGISTERED_LITERALS: readonly string[] = REGISTERED_COMMANDS.map((entry) => entry.literal);

/**
 * Folder doors that live under `commands/` but are not commands. Their names
 * predict a command or a lookup seam, so they are declared here with the reason
 * instead of adding an arch rule. The recursive scan also covers nested helper
 * bands and dispatch folders, not only band and direct-folder doors.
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
  {
    door: "integrations/agents/flow/flow.ts",
    reason: "agent setup wizard flow helper door, not a command",
  },
  {
    door: "integrations/agents/entry/entry.ts",
    reason: "agent config entry helper door, not a command",
  },
  {
    door: "integrations/providers/listing/listing.ts",
    reason: "provider listing helper door, not a command",
  },
  {
    door: "integrations/providers/package/package.ts",
    reason: "provider package helper door, not a command",
  },
  {
    door: "workflow-library/add/source/source.ts",
    reason: "add source resolution helper door, not a command",
  },
  {
    door: "workflow-library/add/registration/registration.ts",
    reason: "add registration helper door, not a command",
  },
  {
    door: "project-maintenance/update/refresh/refresh.ts",
    reason: "update refresh helper door, not a command",
  },
];

function collectCommandDoors(root: string = COMMANDS_ROOT): readonly string[] {
  const doors: string[] = [];
  const visit = (directory: string, relativeDirectory: string): void => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory()) {
        continue;
      }
      const childDirectory = join(directory, entry.name);
      const childRelative =
        relativeDirectory.length === 0 ? entry.name : `${relativeDirectory}/${entry.name}`;
      if (existsSync(join(childDirectory, `${entry.name}.ts`))) {
        doors.push(`${childRelative}/${entry.name}.ts`);
      }
      visit(childDirectory, childRelative);
    }
  };
  visit(root, "");
  return doors.sort();
}

describe("command placement table", () => {
  it("derives every registered literal from the catalog and resolves its door command", () => {
    const literals = new Set<string>();
    const doorPaths = new Set<string>();
    for (const entry of REGISTERED_COMMANDS) {
      expect(literals.has(entry.literal), `duplicate catalog literal ${entry.literal}`).toBe(false);
      literals.add(entry.literal);
      expect(doorPaths.has(entry.doorPath), `duplicate door ${entry.doorPath}`).toBe(false);
      doorPaths.add(entry.doorPath);
      expect(entry.folder.split("/").at(-1)).toBe(entry.literal);
      expect(existsSync(join(COMMANDS_ROOT, entry.doorPath))).toBe(true);

      const command = resolveCommand([entry.literal]);
      expect(command.name).toBe(entry.commandName);
      expect(typeof command.parseArgs).toBe("function");
      expect(typeof command.run).toBe("function");
      expect(resolveCommand([entry.literal, "extra"]).name).toBe(
        entry.dispatch === "single-token" ? FALLBACK_ENTRY.commandName : entry.commandName,
      );
    }
    expect(resolveCommand([]).name).toBe("open");
  });

  it("accounts for every command-band folder door, including depth-3 dispatch doors", () => {
    const doors = collectCommandDoors();
    expect(doors).toContain("workflow-library/add/dispatch/dispatch.ts");
    expect(doors).toContain("integrations/agents/dispatch/dispatch.ts");
    expect(doors).toContain("integrations/providers/dispatch/dispatch.ts");
    expect(doors).toContain("project-maintenance/update/dispatch/dispatch.ts");

    const registeredDoors = new Set<string>(
      REGISTERED_COMMANDS.map((entry) => entry.doorPath as string),
    );
    const dispatcherDoors = new Set<string>([
      FALLBACK_ENTRY.doorPath,
      ...(FALLBACK_ENTRY.serves ?? []).map((served) => served.doorPath),
    ]);
    const nonCommandDoors = new Set(NON_COMMAND_FOLDERS.map((entry) => entry.door));

    const unaccounted = doors.filter(
      (door) =>
        !registeredDoors.has(door) && !dispatcherDoors.has(door) && !nonCommandDoors.has(door),
    );
    expect(unaccounted).toEqual([]);
  });

  it("declares the fallback dispatcher and the tokens it serves from the catalog", () => {
    expect(FALLBACK_ENTRY.literal).toBe("run");
    expect(resolveCommand(["run"]).name).toBe(FALLBACK_ENTRY.commandName);
    expect(REGISTERED_LITERALS.includes("run")).toBe(false);
    expect(FALLBACK_ENTRY.serves).toEqual([{ token: "run", doorPath: "run-lifecycle/run/run.ts" }]);
    expect(existsSync(join(COMMANDS_ROOT, FALLBACK_ENTRY.doorPath))).toBe(true);
    for (const served of FALLBACK_ENTRY.serves ?? []) {
      expect(existsSync(join(COMMANDS_ROOT, served.doorPath))).toBe(true);
    }
  });

  it("rejects unknown flags with one message shape across commands", () => {
    const cases: readonly {
      readonly command: string;
      readonly argv: readonly string[];
      readonly unknown: string;
    }[] = [
      { command: "cancel", argv: ["cancel", "--bogus"], unknown: "--bogus" },
      { command: "continue", argv: ["continue", "--bogus"], unknown: "--bogus" },
      { command: "watch", argv: ["watch", "run", "--bogus"], unknown: "--bogus" },
      { command: "output", argv: ["output", "run", "--bogus"], unknown: "--bogus" },
      { command: "runs", argv: ["runs", "--bogus"], unknown: "--bogus" },
      { command: "schedule", argv: ["schedule", "list", "--bogus"], unknown: "--bogus" },
      {
        command: "retry",
        argv: ["retry", "project/review", "run", "--bogus"],
        unknown: "--bogus",
      },
      {
        command: "answer",
        argv: ["answer", "run", "wait", "--json", "{}", "--bogus"],
        unknown: "--bogus",
      },
      {
        command: "run",
        argv: ["workflow", "--input", "{}", "extra"],
        unknown: "extra",
      },
    ];

    for (const testCase of cases) {
      let message = "";
      try {
        resolveCommand([testCase.command]).parseArgs(testCase.argv);
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message.split("\n\n")[0]).toBe(
        `Unknown option for trailstep ${testCase.command}: ${testCase.unknown}`,
      );
    }
  });
});
