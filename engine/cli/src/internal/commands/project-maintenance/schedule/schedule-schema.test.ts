import { describe, expect, it } from "vitest";

import {
  parseScheduleIntervalMs,
  parseSchedulesDocument,
  parseSchedulesStateDocument,
  validateScheduleId,
  validateScheduleInput,
} from "./schedule-schema.js";

function validSchedule(overrides: Record<string, unknown> = {}) {
  return {
    id: "generalization-review",
    workflow: "@mountain/flows#projectReview",
    every: "1d",
    input: { family: "generalization", scope: "Inspect flows." },
    ...overrides,
  };
}

describe("schedule schema validation", () => {
  it("accepts valid definitions, empty schedules, and defaults enabled to true", () => {
    expect(parseSchedulesDocument({ schemaVersion: 1, schedules: [] })).toEqual({
      ok: true,
      value: { schemaVersion: 1, schedules: [] },
    });
    const parsed = parseSchedulesDocument({
      schemaVersion: 1,
      schedules: [validSchedule({ enabled: undefined })],
    });
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value.schedules[0]?.enabled).toBe(true);
      expect(parsed.value.schedules[0]?.every).toBe("1d");
    }
    const disabled = parseSchedulesDocument({
      schemaVersion: 1,
      schedules: [validSchedule({ enabled: false })],
    });
    expect(disabled.ok && disabled.value.schedules[0]?.enabled).toBe(false);
  });

  it("rejects unknown top-level and schedule fields with a path", () => {
    const top = parseSchedulesDocument({ schemaVersion: 1, schedules: [], extra: true });
    expect(top.ok).toBe(false);
    if (!top.ok) {
      expect(top.code).toBe("schedules_invalid");
      expect(top.details.path).toBe("extra");
    }
    const nested = parseSchedulesDocument({
      schemaVersion: 1,
      schedules: [validSchedule({ cron: "* * * * *" })],
    });
    expect(nested.ok).toBe(false);
    if (!nested.ok) {
      expect(nested.details.path).toBe("schedules[0].cron");
    }
  });

  it("rejects unsupported versions and malformed roots", () => {
    const version = parseSchedulesDocument({ schemaVersion: 2, schedules: [] });
    expect(version.ok).toBe(false);
    if (!version.ok) {
      expect(version.code).toBe("schedules_unsupported_version");
    }
    expect(parseSchedulesDocument([]).ok).toBe(false);
    expect(parseSchedulesDocument({ schemaVersion: 1 }).ok).toBe(false);
    expect(parseSchedulesDocument({ schemaVersion: 1, schedules: {} }).ok).toBe(false);
    expect(parseSchedulesDocument({ schemaVersion: "1", schedules: [] }).ok).toBe(false);
  });

  it("rejects invalid ids, duplicates, wrong types, and empty workflows", () => {
    expect(validateScheduleId("")).toBeDefined();
    expect(validateScheduleId("Bad_ID")).toBeDefined();
    expect(validateScheduleId("ok.id_1-x")).toBeUndefined();
    const duplicate = parseSchedulesDocument({
      schemaVersion: 1,
      schedules: [validSchedule(), validSchedule()],
    });
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) {
      expect(duplicate.details.path).toBe("schedules[1].id");
    }
    expect(
      parseSchedulesDocument({ schemaVersion: 1, schedules: [validSchedule({ id: "" })] }).ok,
    ).toBe(false);
    expect(
      parseSchedulesDocument({ schemaVersion: 1, schedules: [validSchedule({ workflow: "  " })] })
        .ok,
    ).toBe(false);
    expect(
      parseSchedulesDocument({ schemaVersion: 1, schedules: [validSchedule({ enabled: "yes" })] })
        .ok,
    ).toBe(false);
    expect(
      parseSchedulesDocument({ schemaVersion: 1, schedules: [validSchedule({ input: [] })] }).ok,
    ).toBe(false);
  });

  it("bounds interval durations and rejects non-durations", () => {
    expect(parseScheduleIntervalMs("1m")).toEqual({ ok: true, ms: 60_000 });
    expect(parseScheduleIntervalMs("1d")).toEqual({ ok: true, ms: 86_400_000 });
    expect(parseScheduleIntervalMs("1w")).toEqual({ ok: true, ms: 7 * 86_400_000 });
    expect(parseScheduleIntervalMs("30s").ok).toBe(false);
    expect(parseScheduleIntervalMs("367d").ok).toBe(false);
    expect(parseScheduleIntervalMs("every day").ok).toBe(false);
    expect(parseScheduleIntervalMs("").ok).toBe(false);
    expect(
      parseSchedulesDocument({ schemaVersion: 1, schedules: [validSchedule({ every: "30s" })] }).ok,
    ).toBe(false);
  });

  it("bounds input size and plain-object shape", () => {
    expect(validateScheduleInput({}, "input").ok).toBe(true);
    expect(validateScheduleInput([], "input").ok).toBe(false);
    expect(validateScheduleInput("text", "input").ok).toBe(false);
    const oversized = { value: "x".repeat(17 * 1024) };
    const result = validateScheduleInput(oversized, "input");
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe("schedules_invalid");
    }
  });

  it("validates runtime state and rejects corrupt or unsupported shapes", () => {
    const valid = parseSchedulesStateDocument({
      schemaVersion: 1,
      schedules: {
        "generalization-review": {
          lastStartedAt: "2026-01-01T00:00:00.000Z",
          lastRunId: "review-20260101-000000-aabbccdd",
        },
      },
    });
    expect(valid.ok).toBe(true);
    for (const corrupt of [
      null,
      { schemaVersion: 2, schedules: {} },
      { schemaVersion: 1, schedules: [] },
      { schemaVersion: 1, schedules: { a: { lastStartedAt: "nope", lastRunId: "r" } } },
      {
        schemaVersion: 1,
        schedules: { a: { lastStartedAt: "2026-01-01T00:00:00Z", lastRunId: "" } },
      },
      {
        schemaVersion: 1,
        schedules: { a: { lastStartedAt: "2026-01-01T00:00:00Z", lastRunId: "r", extra: 1 } },
      },
    ]) {
      expect(parseSchedulesStateDocument(corrupt).ok).toBe(false);
    }
  });
});
