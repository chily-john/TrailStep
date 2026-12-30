import { describe, expect, it } from "vitest";

import { isBlockedWorkflowOutput } from "./lifecycle-cycle.js";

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
