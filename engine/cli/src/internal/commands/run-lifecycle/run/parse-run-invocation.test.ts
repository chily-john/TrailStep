import { describe, expect, it } from "vitest";

import { CliUsageError } from "../../../command-contract/command-contract.js";
import { parseRunInvocation } from "./parse-run-invocation.js";

describe("parseRunInvocation", () => {
  it("parses a workflow ref without an explicit run name and inline input", () => {
    const invocation = parseRunInvocation([
      "@acme/trailstep-workflows:reviewFeature",
      "--input",
      '{"ok":true}',
    ]);

    expect(invocation).toMatchObject({
      workflowId: "@acme/trailstep-workflows:reviewFeature",
      input: { kind: "inline", json: '{"ok":true}' },
    });
    expect(invocation).not.toHaveProperty("workflowRunName");
  });

  it("parses a direct workflow file ref without requiring package-qualified syntax", () => {
    const invocation = parseRunInvocation(["./workflows/review.mjs", "--input", "{}"]);

    expect(invocation).toMatchObject({
      workflowId: "./workflows/review.mjs",
      input: { kind: "inline", json: "{}" },
    });
    expect(invocation).not.toHaveProperty("workflow");
  });

  it("does not retain a discarded workflow reference or pre-validate package ids at parse time (AS5-12)", () => {
    const invocation = parseRunInvocation(["@acme/trailstep-workflows:reviewFeature"]);
    expect(invocation).toEqual({ workflowId: "@acme/trailstep-workflows:reviewFeature" });
    expect(() =>
      parseRunInvocation(["@acme/trailstep-workflows:not a valid export"]),
    ).not.toThrow();
  });

  it("parses a workflow ref with an explicit run name and input file", () => {
    expect(
      parseRunInvocation([
        "@acme/trailstep-workflows:reviewFeature",
        "my-run",
        "--input-file",
        "input.json",
      ]),
    ).toMatchObject({
      workflowId: "@acme/trailstep-workflows:reviewFeature",
      workflowRunName: "my-run",
      input: { kind: "file", path: "input.json" },
    });
  });

  it("parses dash as stdin input-file", () => {
    expect(
      parseRunInvocation(["@acme/trailstep-workflows:reviewFeature", "--input-file", "-"]),
    ).toMatchObject({
      workflowId: "@acme/trailstep-workflows:reviewFeature",
      input: { kind: "file", path: "-" },
    });
  });

  it("rejects legacy resume syntax and points users to retry", () => {
    for (const flag of ["--resume", "--resume=1"]) {
      expect(() => parseRunInvocation(["@acme/trailstep-workflows:reviewFeature", flag])).toThrow(
        CliUsageError,
      );
      expect(() => parseRunInvocation(["@acme/trailstep-workflows:reviewFeature", flag])).toThrow(
        /trailstep retry/i,
      );
    }
  });

  it("parses generated input flags and --set assignments", () => {
    expect(
      parseRunInvocation([
        "@acme/trailstep-workflows:reviewFeature",
        "--task",
        "Investigate",
        "--set",
        "nested.value=true",
      ]),
    ).toMatchObject({
      workflowId: "@acme/trailstep-workflows:reviewFeature",
      inputOverrides: [
        { kind: "flag", path: "task", rawValue: "Investigate", source: "--task" },
        { kind: "set", path: "nested.value", rawValue: "true", source: "--set nested.value" },
      ],
    });
  });

  it("keeps clear usage errors for input flags without values", () => {
    expect(() =>
      parseRunInvocation(["@acme/trailstep-workflows:reviewFeature", "--bogus"]),
    ).toThrow(/Missing value for --bogus/);
  });

  it("keeps clear usage errors for conflicting input options", () => {
    expect(() =>
      parseRunInvocation([
        "@acme/trailstep-workflows:reviewFeature",
        "my-run",
        "--input",
        "{}",
        "--input-file",
        "input.json",
      ]),
    ).toThrow(/Choose either --input or --input-file/);
  });
});
