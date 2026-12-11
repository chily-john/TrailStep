import { describe, expect, it } from "vitest";

import { findCheckpointAnswer, parseCheckpointAnswer } from "./answer.js";

describe("architecture checkpoint answers", () => {
  it("finds the latest checkpoint wait and ignores unrelated waits", () => {
    const found = findCheckpointAnswer({
      "other-wait": { action: "accept" },
      "architecture-checkpoint": { action: "revise", notes: "First" },
      "architecture-checkpoint-2": { action: "revise", notes: "Second" },
    });

    expect(found).toEqual({
      waitId: "architecture-checkpoint-2",
      value: { action: "revise", notes: "Second" },
    });
    expect(findCheckpointAnswer({ "other-wait": { action: "accept" } })).toBeUndefined();
    expect(findCheckpointAnswer({})).toBeUndefined();
  });

  it("selects the newest checkpoint by numeric suffix, not lexicographic order", () => {
    const waits = Object.fromEntries(
      Array.from({ length: 11 }, (_, index) => {
        const sequence = index + 1;
        const waitId =
          sequence === 1 ? "architecture-checkpoint" : `architecture-checkpoint-${sequence}`;
        return [waitId, { action: "revise", notes: `Checkpoint ${sequence}` }];
      }),
    );

    expect(findCheckpointAnswer(waits)).toEqual({
      waitId: "architecture-checkpoint-11",
      value: { action: "revise", notes: "Checkpoint 11" },
    });

    const withoutNewest = { ...waits };
    delete withoutNewest["architecture-checkpoint-11"];
    expect(findCheckpointAnswer(withoutNewest)).toEqual({
      waitId: "architecture-checkpoint-10",
      value: { action: "revise", notes: "Checkpoint 10" },
    });
  });

  it("ignores prefixed wait ids that do not match the checkpoint pattern", () => {
    expect(
      findCheckpointAnswer({
        "architecture-checkpoint-2": { action: "accept" },
        "architecture-checkpoint-draft": { action: "abort" },
        "architecture-checkpoint-2-extra": { action: "abort" },
      }),
    ).toEqual({ waitId: "architecture-checkpoint-2", value: { action: "accept" } });
  });

  it("accepts each documented action with optional string notes", () => {
    expect(parseCheckpointAnswer({ action: "accept" })).toEqual({ action: "accept" });
    expect(parseCheckpointAnswer({ action: "accept", notes: "Approved." })).toEqual({
      action: "accept",
      notes: "Approved.",
    });
    expect(parseCheckpointAnswer({ action: "revise", notes: "Name the owner." })).toEqual({
      action: "revise",
      notes: "Name the owner.",
    });
    expect(parseCheckpointAnswer({ action: "abort" })).toEqual({ action: "abort" });
  });

  it("rejects malformed answers instead of silently accepting them", () => {
    expect(parseCheckpointAnswer(undefined)).toBeUndefined();
    expect(parseCheckpointAnswer(null)).toBeUndefined();
    expect(parseCheckpointAnswer("accept")).toBeUndefined();
    expect(parseCheckpointAnswer([])).toBeUndefined();
    expect(parseCheckpointAnswer({})).toBeUndefined();
    expect(parseCheckpointAnswer({ action: "approve" })).toBeUndefined();
    expect(parseCheckpointAnswer({ action: "revise", notes: 3 })).toBeUndefined();
    expect(parseCheckpointAnswer({ action: "accept", approved: true })).toBeUndefined();
  });
});
