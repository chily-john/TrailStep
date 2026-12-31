import { TrailStepFailureError } from "@trailstep/core";
import { describe, expect, it } from "vitest";

import { CliCommandError } from "../../command-contract/command-contract.js";
import { parseMappingReference, resolveMapping, validateMapping } from "./mapping.js";

const FROM = "$from";

function validate(raw: unknown, overrides: Partial<Parameters<typeof validateMapping>[1]> = {}) {
  return validateMapping(raw, {
    basePath: "steps[0].input",
    mode: "input",
    stepIds: ["first", "second"],
    stepIndex: 0,
    selfStepId: "first",
    ...overrides,
  });
}

function captureFailure(run: () => unknown): TrailStepFailureError {
  try {
    run();
  } catch (error) {
    if (error instanceof TrailStepFailureError) {
      return error;
    }
    throw error;
  }
  throw new Error("Expected a TrailStepFailureError.");
}

describe("mapping reference grammar", () => {
  it("parses whole and selected input/step output paths", () => {
    expect(parseMappingReference("input")).toEqual({ kind: "input", path: [] });
    expect(parseMappingReference("input.scope")).toEqual({
      kind: "input",
      path: ["scope"],
    });
    expect(parseMappingReference("input.items[2].name")).toEqual({
      kind: "input",
      path: ["items", 2, "name"],
    });
    expect(parseMappingReference("steps.bug-hunt")).toEqual({
      kind: "step",
      stepId: "bug-hunt",
      path: [],
    });
    expect(parseMappingReference("steps.bug-hunt.findings[0].summary")).toEqual({
      kind: "step",
      stepId: "bug-hunt",
      path: ["findings", 0, "summary"],
    });
  });

  it.each([
    "",
    "inputs.x",
    "input.",
    "input..x",
    "input[abc]",
    "input[-1]",
    "input[x]",
    "steps.",
    "steps.A",
    "steps.a.",
    "steps.a.bad-key?",
    "input[0",
    "foo.bar",
  ])("rejects malformed expression %j", (expression) => {
    expect(parseMappingReference(expression)).toBeUndefined();
  });
});

describe("mapping validation", () => {
  it("normalizes references and deep-copies literals with nested $from kept verbatim", () => {
    const raw = {
      scope: { [FROM]: "input.scope" },
      literal: { nested: { [FROM]: "input.not-read" }, values: [1, "two", null, false] },
    };
    const normalized = validate(raw);
    expect(normalized).toEqual(raw);
    expect(() => validate({ ref: { [FROM]: "input.scope", extra: true } })).toThrowError(
      CliCommandError,
    );
    expect(() => validate({ bad: { [FROM]: "steps.second" } })).toThrowError(CliCommandError);
    expect(() => validate("not-an-object", { basePath: "output", mode: "output" })).toThrowError(
      CliCommandError,
    );
  });
});

describe("runtime mapping resolution", () => {
  const sources = {
    input: {
      scope: "src",
      nested: { count: 3, items: [{ name: "a" }, { name: "b" }] },
    },
    steps: {
      first: {
        summary: "done",
        findings: [{ summary: "first finding" }, { summary: "second finding" }],
        data: { flag: true, optional: null },
      },
    },
  };

  it("resolves whole and field/array paths, all literal types, and nested literal $from", () => {
    const mapping = validate(
      {
        wholeInput: { [FROM]: "input" },
        scope: { [FROM]: "input.scope" },
        nested: { [FROM]: "input.nested" },
        itemName: { [FROM]: "input.nested.items[1].name" },
        wholeStep: { [FROM]: "steps.first" },
        summary: { [FROM]: "steps.first.summary" },
        finding: { [FROM]: "steps.first.findings[0].summary" },
        flag: { [FROM]: "steps.first.data.flag" },
        optional: { [FROM]: "steps.first.data.optional" },
        literalObject: {
          list: [1, "two", true, false, null, { [FROM]: "input.scope" }],
          string: "no interpolation input.scope",
        },
        bareLiteral: 42,
      },
      { stepIndex: 1, selfStepId: "second" },
    );
    const resolved = resolveMapping(mapping, sources, {
      composition: "flow://test",
      stepId: "second",
    });
    expect(resolved).toEqual({
      wholeInput: sources.input,
      scope: "src",
      nested: { count: 3, items: [{ name: "a" }, { name: "b" }] },
      itemName: "b",
      wholeStep: sources.steps.first,
      summary: "done",
      finding: "first finding",
      flag: true,
      optional: null,
      literalObject: {
        list: [1, "two", true, false, null, { [FROM]: "input.scope" }],
        string: "no interpolation input.scope",
      },
      bareLiteral: 42,
    });
  });

  it("deep-copies whole values and literals without aliasing sources", () => {
    const mapping = validate(
      {
        wholeInput: { [FROM]: "input" },
        wholeStep: { [FROM]: "steps.first" },
        literal: { nested: { value: 1 } },
      },
      { stepIndex: 1, selfStepId: "second" },
    );
    const resolved = resolveMapping(mapping, sources, {
      composition: "flow://test",
      stepId: "first",
    });
    (resolved.wholeInput as Record<string, unknown>).scope = "mutated";
    const nested = (resolved.wholeStep as { findings: { summary: string }[] }).findings[0];
    if (nested !== undefined) {
      nested.summary = "mutated";
    }
    (resolved.literal as { nested: { value: number } }).nested.value = 9;
    expect(sources.input.scope).toBe("src");
    expect(sources.steps.first.findings[0]?.summary).toBe("first finding");
  });

  it("throws typed composition_boundary_invalid for missing path or wrong container shape", () => {
    const missing = captureFailure(() =>
      resolveMapping(
        validate(
          { value: { [FROM]: "steps.first.missing.field" } },
          { stepIndex: 1, selfStepId: "second" },
        ),
        sources,
        { composition: "flow://test", stepId: "second" },
      ),
    );
    expect(missing.failure.code).toBe("composition_boundary_invalid");
    expect(missing.failure.details).toMatchObject({
      composition: "flow://test",
      stepId: "second",
      field: "value",
      from: "steps.first.missing.field",
    });

    const wrongShape = captureFailure(() =>
      resolveMapping(validate({ value: { [FROM]: "input.scope.name" } }), sources, {
        composition: "flow://test",
        stepId: "first",
      }),
    );
    expect(wrongShape.failure.code).toBe("composition_boundary_invalid");
    expect(wrongShape.failure.details).toMatchObject({
      field: "value",
      from: "input.scope.name",
    });

    const missingStep = captureFailure(() =>
      resolveMapping(
        validate(
          { value: { [FROM]: "steps.first.summary" } },
          { stepIndex: 1, selfStepId: "second" },
        ),
        { input: sources.input, steps: {} },
        { composition: "flow://test", stepId: "second" },
      ),
    );
    expect(missingStep.failure.code).toBe("composition_boundary_invalid");
    expect(missingStep.failure.message).toContain('step "first" has no recorded output');
  });

  it("marks output mapping failures and bounds long field names/details", () => {
    const longField = "f".repeat(400);
    const failure = captureFailure(() =>
      resolveMapping(
        validate(
          { [longField]: { [FROM]: "input.missing" } },
          { basePath: "output", mode: "output" },
        ),
        sources,
        { composition: "flow://test", output: true },
      ),
    );
    expect(failure.failure.code).toBe("composition_boundary_invalid");
    expect(failure.failure.details).toMatchObject({ output: true });
    const details = failure.failure.details as { field: string };
    expect(details.field.length).toBeLessThanOrEqual(240);
    expect(failure.failure.message.length).toBeLessThanOrEqual(600);
  });
});
