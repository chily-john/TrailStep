import { describe, expect, it } from "vitest";

import { CliUsageError } from "../../../command-contract/command-contract.js";
import { scheduleCommand } from "./schedule.js";

describe("schedule command door", () => {
  it("exposes the schedule command and parses list/due forms", () => {
    expect(scheduleCommand.name).toBe("schedule");
    expect(scheduleCommand.parseArgs(["schedule", "list", "--json"])).toMatchObject({
      subcommand: "list",
      json: true,
    });
    expect(
      scheduleCommand.parseArgs([
        "schedule",
        "due",
        "--dry-run",
        "--now",
        "2026-01-01T00:00:00Z",
        "--json",
      ]),
    ).toMatchObject({
      subcommand: "due",
      dryRun: true,
      now: "2026-01-01T00:00:00Z",
      json: true,
    });
  });

  it("rejects missing subcommands and invalid flag combinations with usage", () => {
    expect(() => scheduleCommand.parseArgs(["schedule"])).toThrow(CliUsageError);
    expect(() => scheduleCommand.parseArgs(["schedule", "bogus"])).toThrow(CliUsageError);
    expect(() => scheduleCommand.parseArgs(["schedule", "list", "--dry-run"])).toThrow(
      CliUsageError,
    );
    expect(() => scheduleCommand.parseArgs(["schedule", "add", "id"])).toThrow(CliUsageError);
    expect(() => scheduleCommand.parseArgs(["schedule", "remove"])).toThrow(CliUsageError);
    expect(() => scheduleCommand.parseArgs(["schedule", "due", "extra"])).toThrow(CliUsageError);
  });
});
