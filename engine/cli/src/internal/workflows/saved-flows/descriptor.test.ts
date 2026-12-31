import { readFile } from "node:fs/promises";

import { authoring as coreAuthoring } from "@trailstep/core";
import { describe, expect, it } from "vitest";

import { CliCommandError } from "../../command-contract/command-contract.js";
import { compileSavedFlowComposition, validateCompositionRunInput } from "./composition.js";
import { parseSavedFlowDescriptor, validateSavedFlowDescriptor } from "./descriptor.js";
import type { SavedFlowDescriptor } from "./saved-flow-types.js";

const FROM = "$from";

async function captureError(run: () => unknown): Promise<CliCommandError> {
  try {
    await run();
  } catch (error) {
    if (error instanceof CliCommandError) {
      return error;
    }
    throw error;
  }
  throw new Error("Expected a CliCommandError.");
}

function minimal(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: 1,
    steps: [{ id: "first", use: "./workflow.mjs" }],
    ...overrides,
  };
}

describe("saved flow descriptor validation", () => {
  it("validates a minimal descriptor and defaults description to empty", () => {
    const descriptor = validateSavedFlowDescriptor(minimal());
    expect(descriptor).toEqual({
      schemaVersion: 1,
      description: "",
      steps: [{ id: "first", use: "./workflow.mjs" }],
    });
  });

  it("validates a full descriptor with trimmed description, schema, mappings and output", () => {
    const descriptor = validateSavedFlowDescriptor({
      schemaVersion: 1,
      description: "  Runs architecture and bug review.  ",
      inputSchema: {
        type: "object",
        properties: { scope: { type: "string" } },
        required: ["scope"],
        additionalProperties: false,
      },
      steps: [
        {
          id: "architecture",
          use: "@mountain/flows#projectReview",
          input: {
            family: "architecture",
            scope: { [FROM]: "input.scope" },
            literal: { type: "string", items: [1, true, null] },
            nested: { inner: { [FROM]: "input.not-a-reference" } },
          },
        },
        {
          id: "bug-hunt",
          use: "@mountain/flows#projectReview",
          input: {
            previous: { [FROM]: "steps.architecture" },
            selected: { [FROM]: "steps.architecture.items[0].summary" },
          },
        },
      ],
      output: {
        summary: { [FROM]: "steps.bug-hunt.summary" },
        copied: { [FROM]: "input.scope" },
      },
    });
    expect(descriptor.description).toBe("Runs architecture and bug review.");
    expect(descriptor.steps[1]?.input?.previous).toEqual({ [FROM]: "steps.architecture" });
    expect(descriptor.output).toEqual({
      summary: { [FROM]: "steps.bug-hunt.summary" },
      copied: { [FROM]: "input.scope" },
    });
  });

  it("parses JSON text and reports malformed JSON with the file path", async () => {
    const error = await captureError(() =>
      parseSavedFlowDescriptor("{not-json", { name: "broken", filePath: "/tmp/broken.json" }),
    );
    expect(error.code).toBe("saved_flow_invalid");
    expect(error.details).toMatchObject({
      reason: "malformed_json",
      name: "broken",
      file: "/tmp/broken.json",
    });
  });

  it.each([
    ["non-object root", [], "non_object_root", "$"],
    ["unknown top-level field", minimal({ extra: true }), "unknown_field", "extra"],
    [
      "missing schemaVersion",
      { steps: [{ id: "a", use: "x" }] },
      "missing_schema_version",
      "schemaVersion",
    ],
    [
      "schemaVersion 0",
      minimal({ schemaVersion: 0 }),
      "unsupported_schema_version",
      "schemaVersion",
    ],
    [
      "schemaVersion 2",
      minimal({ schemaVersion: 2 }),
      "unsupported_schema_version",
      "schemaVersion",
    ],
    [
      "schemaVersion string",
      minimal({ schemaVersion: "1" }),
      "unsupported_schema_version",
      "schemaVersion",
    ],
    ["blank description", minimal({ description: "   " }), "invalid_description", "description"],
    [
      "long description",
      minimal({ description: "x".repeat(4001) }),
      "invalid_description",
      "description",
    ],
    [
      "non-object inputSchema",
      minimal({ inputSchema: "schema" }),
      "invalid_input_schema",
      "inputSchema",
    ],
    [
      "uncompilable inputSchema",
      minimal({ inputSchema: { type: "object", properties: { x: { type: "bogus" } } } }),
      "invalid_input_schema",
      "inputSchema",
    ],
    ["missing steps", { schemaVersion: 1 }, "invalid_steps", "steps"],
    ["non-array steps", minimal({ steps: {} }), "invalid_steps", "steps"],
    ["empty steps", minimal({ steps: [] }), "empty_steps", "steps"],
    [
      "too many steps",
      minimal({ steps: Array.from({ length: 65 }, (_, index) => ({ id: `s${index}`, use: "x" })) }),
      "too_many_steps",
      "steps",
    ],
    ["non-object step", minimal({ steps: ["x"] }), "invalid_step", "steps[0]"],
    [
      "unknown step field",
      minimal({ steps: [{ id: "a", use: "x", prompt: "hi" }] }),
      "unknown_field",
      "steps[0].prompt",
    ],
    [
      "uppercase step id",
      minimal({ steps: [{ id: "bugHunt", use: "x" }] }),
      "invalid_step_id",
      "steps[0].id",
    ],
    [
      "dotted step id",
      minimal({ steps: [{ id: "a.b", use: "x" }] }),
      "invalid_step_id",
      "steps[0].id",
    ],
    [
      "duplicate step id",
      minimal({
        steps: [
          { id: "a", use: "x" },
          { id: "a", use: "y" },
        ],
      }),
      "duplicate_step_id",
      "steps[1].id",
    ],
    [
      "empty use",
      minimal({ steps: [{ id: "a", use: "   " }] }),
      "invalid_step_use",
      "steps[0].use",
    ],
    [
      "pipe use rejected",
      minimal({ steps: [{ id: "a", use: "pipe://e30" }] }),
      "pipe_ref_in_use",
      "steps[0].use",
    ],
    [
      "non-object mapping",
      minimal({ steps: [{ id: "a", use: "x", input: [] }] }),
      "invalid_mapping",
      "steps[0].input",
    ],
    [
      "reference object extra key",
      minimal({
        steps: [{ id: "a", use: "x", input: { scope: { [FROM]: "input.scope", extra: 1 } } }],
      }),
      "invalid_reference_object",
      "steps[0].input.scope",
    ],
    [
      "non-string $from",
      minimal({ steps: [{ id: "a", use: "x", input: { scope: { [FROM]: 1 } } }] }),
      "invalid_reference_expression",
      "steps[0].input.scope.$from",
    ],
    [
      "malformed $from",
      minimal({ steps: [{ id: "a", use: "x", input: { scope: { [FROM]: "steps.A" } } }] }),
      "invalid_reference_expression",
      "steps[0].input.scope.$from",
    ],
    [
      "self reference",
      minimal({
        steps: [{ id: "a", use: "x", input: { value: { [FROM]: "steps.a" } } }],
      }),
      "self_reference",
      "steps[0].input.value.$from",
    ],
    [
      "forward reference",
      minimal({
        steps: [
          { id: "a", use: "x", input: { value: { [FROM]: "steps.b" } } },
          { id: "b", use: "y" },
        ],
      }),
      "forward_reference",
      "steps[0].input.value.$from",
    ],
    [
      "unknown step reference",
      minimal({
        steps: [{ id: "a", use: "x", input: { value: { [FROM]: "steps.missing" } } }],
      }),
      "unknown_step_reference",
      "steps[0].input.value.$from",
    ],
    ["non-object output", minimal({ output: "answer" }), "invalid_mapping", "output"],
    [
      "unknown output step reference",
      minimal({ output: { summary: { [FROM]: "steps.missing.summary" } } }),
      "unknown_step_reference",
      "output.summary.$from",
    ],
  ])("rejects %s", async (_label, raw, reason, path) => {
    const error = await captureError(() => validateSavedFlowDescriptor(raw));
    expect(error.code).toBe("saved_flow_invalid");
    expect(error.details).toMatchObject({ reason, path });
  });

  it("copies nested literal $from objects verbatim while interpreting direct references", () => {
    const descriptor: SavedFlowDescriptor = validateSavedFlowDescriptor(
      minimal({
        steps: [
          {
            id: "a",
            use: "x",
            input: {
              mapped: { [FROM]: "input.scope" },
              literal: { nested: { [FROM]: "input.nested" }, list: [{ [FROM]: "steps.missing" }] },
            },
          },
        ],
      }),
    );
    expect(descriptor.steps[0]?.input).toEqual({
      mapped: { [FROM]: "input.scope" },
      literal: { nested: { [FROM]: "input.nested" }, list: [{ [FROM]: "steps.missing" }] },
    });
  });
});

function directReferenceExpressions(
  mapping: Readonly<Record<string, unknown>> | undefined,
): readonly string[] {
  if (mapping === undefined) {
    return [];
  }
  const expressions: string[] = [];
  for (const value of Object.values(mapping)) {
    if (
      typeof value === "object" &&
      value !== null &&
      !Array.isArray(value) &&
      Object.keys(value).length === 1 &&
      typeof (value as Record<string, unknown>)[FROM] === "string"
    ) {
      expressions.push((value as Record<string, string>)[FROM] ?? "");
    }
  }
  return expressions;
}

describe("TrailStep project saved flow", () => {
  it("loads and validates the real .mountain/flows/review-suite.json descriptor", async () => {
    const text = await readFile(
      new URL("../../../../../../.mountain/flows/review-suite.json", import.meta.url),
      "utf8",
    );
    const descriptor = parseSavedFlowDescriptor(text, { name: "review-suite" });

    expect(descriptor.schemaVersion).toBe(1);
    expect(descriptor.description.length).toBeGreaterThan(0);
    expect(descriptor.steps.map((step) => step.id)).toEqual(["architecture", "docs", "bug-hunt"]);
    expect(new Set(descriptor.steps.map((step) => step.id)).size).toBe(descriptor.steps.length);
    expect(descriptor.steps.map((step) => step.use)).toEqual([
      "@mountain/flows#projectReview",
      "@mountain/flows#projectReview",
      "@mountain/flows#projectReview",
    ]);
    expect(descriptor.steps.map((step) => step.input?.family)).toEqual([
      "architecture",
      "docs",
      "bug-hunt",
    ]);
    expect(descriptor.output).toBeUndefined();

    const schema = descriptor.inputSchema as
      | { readonly properties?: Readonly<Record<string, unknown>> }
      | undefined;
    const advertised = Object.keys(schema?.properties ?? {});
    expect(advertised).toEqual(["scope"]);
    const properties = schema?.properties as
      | Readonly<Record<string, Record<string, unknown>>>
      | undefined;
    expect(properties?.scope).toMatchObject({ type: "string", pattern: "\\S" });
    for (const step of descriptor.steps) {
      expect(directReferenceExpressions(step.input)).toContain("input.scope");
    }

    const compiled = await compileSavedFlowComposition({
      compositionId: "flow://review-suite",
      descriptor,
      resolveStage: (ref) => ({
        id: ref,
        workflow: coreAuthoring.defineWorkflow({
          id: `stub:${ref}`,
          start: () => coreAuthoring.done({}),
        }),
      }),
    });
    const whitespaceError = await captureError(() =>
      validateCompositionRunInput(compiled.workflow, { scope: "   " }),
    );
    expect(whitespaceError.code).toBe("validation_failed");
    expect(() =>
      validateCompositionRunInput(compiled.workflow, { scope: "audit src" }),
    ).not.toThrow();
  });
});
