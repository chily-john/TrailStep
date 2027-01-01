import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { isBlockedWorkflowOutput } from "./lifecycle-cycle.js";

describe("LifecycleTerminalState single home and routing", () => {
  it("declares the union at rank 0 and routes events.ts through lifecycle-cycle.ts", () => {
    const eventsTypes = readFileSync(
      join(import.meta.dirname, "../../../contracts/events/events.types.ts"),
      "utf8",
    );
    const cycle = readFileSync(join(import.meta.dirname, "lifecycle-cycle.ts"), "utf8");
    const events = readFileSync(join(import.meta.dirname, "events.ts"), "utf8");

    expect(eventsTypes).toContain(
      'export type LifecycleTerminalState = "completed" | "failed" | "cancelled";',
    );
    expect(cycle).toContain(
      'export type { LifecycleTerminalState } from "../../../contracts/events/events.types.js";',
    );
    expect(cycle).not.toMatch(/export\s+type\s+LifecycleTerminalState\s*=/u);
    expect(events).toMatch(
      /export type \{[^}]*LifecycleTerminalState[^}]*\} from "\.\/lifecycle-cycle\.js";/u,
    );
  });
});

describe("isBlockedWorkflowOutput", () => {
  it("accepts a plain object whose status is blocked", () => {
    expect(isBlockedWorkflowOutput({ status: "blocked", summary: "stopped" })).toBe(true);
    expect(isBlockedWorkflowOutput(Object.assign(Object.create(null), { status: "blocked" }))).toBe(
      true,
    );
  });

  it("rejects non-plain values and non-blocked statuses", () => {
    const arrayWithStatus: unknown[] & { status?: string } = [];
    arrayWithStatus.status = "blocked";
    class BlockedOutput {
      readonly status = "blocked";
    }

    for (const value of [
      undefined,
      null,
      "blocked",
      42,
      [],
      arrayWithStatus,
      new Date(),
      new BlockedOutput(),
    ]) {
      expect(isBlockedWorkflowOutput(value)).toBe(false);
    }

    expect(isBlockedWorkflowOutput({})).toBe(false);
    expect(isBlockedWorkflowOutput({ status: "completed" })).toBe(false);
    expect(isBlockedWorkflowOutput({ status: 1 })).toBe(false);
  });
});
