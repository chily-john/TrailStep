import { authoring } from "@trailstep/core";
import { describe, expect, it } from "vitest";

import { inputTemplateForWorkflow, workflowInputValidator } from "./overrides.js";

const { jsonSchema } = authoring;

type Workflow = Parameters<typeof inputTemplateForWorkflow>[0];

function workflowWithInput(input: unknown): Workflow {
  return { id: "template-test", input } as unknown as Workflow;
}

describe("inputTemplateForWorkflow", () => {
  it("emits only required agentCell fields, omitting profile/mode/maxTurns/summarize/worktree", () => {
    const workflow = workflowWithInput(
      jsonSchema({
        type: "object",
        properties: {
          task: { type: "string" },
          profile: { type: "string", enum: ["general", "explorer"] },
          context: { type: "string" },
          mode: { type: "string", enum: ["explore", "implement", "review", "general"] },
          cwd: { type: "string" },
          maxTurns: { type: "number" },
          summarize: { type: "boolean" },
          worktree: {
            type: "object",
            properties: {
              enabled: { type: "boolean" },
              cleanup: { type: "string", enum: ["auto", "never", "always"] },
            },
            additionalProperties: false,
          },
        },
        required: ["task"],
        additionalProperties: false,
      }),
    );

    const template = inputTemplateForWorkflow(workflow);
    expect(template).toEqual({ task: "" });
    expect(workflowInputValidator(workflow)?.diagnostics(template)).toEqual([]);
  });

  it("omits schema-defaulted optional properties such as orchestrator maxActions", () => {
    const workflow = workflowWithInput(
      jsonSchema({
        type: "object",
        properties: {
          request: { type: "string" },
          context: { type: "string" },
          maxActions: { type: "integer", minimum: 1, default: 16 },
        },
        required: ["request"],
        additionalProperties: false,
      }),
    );

    const template = inputTemplateForWorkflow(workflow);
    expect(template).toEqual({ request: "" });
    expect(workflowInputValidator(workflow)?.diagnostics(template)).toEqual([]);
  });

  it("includes required nested objects, arrays and constraints while omitting optional children", () => {
    const workflow = workflowWithInput(
      jsonSchema({
        type: "object",
        properties: {
          count: { type: "integer", minimum: 2 },
          nested: {
            type: "object",
            properties: {
              requiredChild: { type: "string", minLength: 3 },
              optionalChild: { type: "number", default: 7 },
            },
            required: ["requiredChild"],
            additionalProperties: false,
          },
          tags: { type: "array", items: { type: "string" }, minItems: 2 },
          mode: { type: "string", default: "general" },
        },
        required: ["count", "nested", "tags", "mode"],
        additionalProperties: false,
      }),
    );

    const template = inputTemplateForWorkflow(workflow);
    expect(template).toEqual({
      count: 2,
      nested: { requiredChild: "aaa" },
      tags: ["", ""],
      mode: "general",
    });
    expect(workflowInputValidator(workflow)?.diagnostics(template)).toEqual([]);
  });

  it("falls back to {} only when no schema or valid candidate exists", () => {
    expect(inputTemplateForWorkflow(undefined)).toEqual({});
    expect(inputTemplateForWorkflow({ id: "no-input" } as unknown as Workflow)).toEqual({});
    expect(
      inputTemplateForWorkflow(workflowWithInput(jsonSchema({ type: "string" } as never))),
    ).toEqual({});
  });
});
