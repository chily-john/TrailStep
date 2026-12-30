import { describe, expect, it } from "vitest";

import { compileSchema } from "./ajv-schema.js";
import { schemaExampleForSchema } from "./schema.js";

function expectValidExample(
  schema: Record<string, unknown>,
  example: Record<string, unknown> | undefined,
): Record<string, unknown> {
  expect(example).toBeDefined();
  const value = example as Record<string, unknown>;
  expect(compileSchema(schema).diagnostics(value)).toEqual([]);
  return value;
}

describe("schemaExampleForSchema", () => {
  it("includes required properties recursively and omits every optional property", () => {
    const schema = {
      type: "object",
      properties: {
        task: { type: "string" },
        profile: { type: "string", enum: ["general", "explorer"], default: "general" },
        mode: { type: "string", default: "explore" },
        nested: {
          type: "object",
          properties: {
            requiredChild: { type: "string" },
            optionalChild: { type: "number", default: 3 },
          },
          required: ["requiredChild"],
          additionalProperties: false,
        },
      },
      required: ["task", "nested"],
      additionalProperties: false,
    };

    const example = expectValidExample(schema, schemaExampleForSchema(schema));
    expect(example).toEqual({ task: "", nested: { requiredChild: "" } });
  });

  it("emits minimal valid primitive values respecting const, enum, defaults and constraints", () => {
    const schema = {
      type: "object",
      properties: {
        count: { type: "integer", minimum: 3 },
        flag: { type: "boolean" },
        label: { type: "string", minLength: 4, maxLength: 4 },
        choice: { type: "string", enum: ["beta", "alpha"] },
        fixed: { const: "yes" },
        defaulted: { type: "string", default: "kept" },
        ratio: { type: "number", exclusiveMinimum: 0, multipleOf: 0.5 },
      },
      required: ["count", "flag", "label", "choice", "fixed", "defaulted", "ratio"],
      additionalProperties: false,
    };

    const example = expectValidExample(schema, schemaExampleForSchema(schema));
    expect(example.count).toBe(3);
    expect(example.flag).toBe(false);
    expect(example.label).toHaveLength(4);
    expect(example.choice).toBe("beta");
    expect(example.fixed).toBe("yes");
    expect(example.defaulted).toBe("kept");
    expect(example.ratio).toBe(0.5);
  });

  it("honors pattern, array minItems, tuple items and uniqueItems", () => {
    const schema = {
      type: "object",
      properties: {
        code: { type: "string", pattern: "^[A-Z]{2}[0-9]+$" },
        tags: { type: "array", items: { type: "string" }, minItems: 2 },
        uniqueTags: {
          type: "array",
          items: { type: "string", enum: ["a", "b"] },
          minItems: 2,
          uniqueItems: true,
        },
        tuple: {
          type: "array",
          items: [{ const: "head" }, { type: "integer", minimum: 2 }],
          minItems: 2,
        },
      },
      required: ["code", "tags", "uniqueTags", "tuple"],
      additionalProperties: false,
    };

    const example = expectValidExample(schema, schemaExampleForSchema(schema));
    expect(example.code).toMatch(/^[A-Z]{2}[0-9]+$/u);
    expect(example.tags).toEqual(["", ""]);
    expect(example.uniqueTags).toEqual(["a", "b"]);
    expect(example.tuple).toEqual(["head", 2]);
  });

  it("produces a valid candidate for oneOf, anyOf and allOf schemas", () => {
    const oneOfSchema = {
      type: "object",
      properties: {
        action: {
          oneOf: [
            {
              type: "object",
              properties: {
                type: { const: "dispatch" },
                tasks: {
                  type: "array",
                  minItems: 1,
                  items: {
                    type: "object",
                    properties: {
                      id: { type: "string" },
                      profile: { type: "string", enum: ["general", "reviewer"] },
                      task: { type: "string" },
                    },
                    required: ["id", "profile", "task"],
                    additionalProperties: false,
                  },
                },
              },
              required: ["type", "tasks"],
              additionalProperties: false,
            },
            {
              type: "object",
              properties: {
                type: { const: "done" },
                summary: { type: "string" },
              },
              required: ["type", "summary"],
              additionalProperties: false,
            },
          ],
        },
      },
      required: ["action"],
      additionalProperties: false,
    };
    const oneOfExample = expectValidExample(oneOfSchema, schemaExampleForSchema(oneOfSchema));
    expect(oneOfExample).toEqual({
      action: { type: "dispatch", tasks: [{ id: "", profile: "general", task: "" }] },
    });

    const allOfSchema = {
      allOf: [
        {
          type: "object",
          properties: { left: { type: "string", minLength: 2 } },
          required: ["left"],
        },
        {
          type: "object",
          properties: { right: { type: "integer", minimum: 1 } },
          required: ["right"],
        },
      ],
    };
    const allOfExample = expectValidExample(allOfSchema, schemaExampleForSchema(allOfSchema));
    expect(allOfExample).toEqual({ left: "aa", right: 1 });

    const anyOfSchema = {
      type: "object",
      properties: {
        value: {
          anyOf: [
            { type: "string", const: "text" },
            { type: "number", minimum: 2 },
          ],
        },
      },
      required: ["value"],
      additionalProperties: false,
    };
    const anyOfExample = expectValidExample(anyOfSchema, schemaExampleForSchema(anyOfSchema));
    expect(anyOfExample).toEqual({ value: "text" });
  });

  it("returns an empty object for an unconstrained object schema", () => {
    expect(schemaExampleForSchema({ type: "object", additionalProperties: false })).toEqual({});
    expect(schemaExampleForSchema({})).toEqual({});
  });

  it("returns undefined when no valid plain-object candidate exists", () => {
    expect(schemaExampleForSchema()).toBeUndefined();
    expect(schemaExampleForSchema({ type: "string" })).toBeUndefined();
    expect(
      schemaExampleForSchema({
        type: "object",
        properties: { task: { type: "string", minLength: 5, maxLength: 2 } },
        required: ["task"],
        additionalProperties: false,
      }),
    ).toBeUndefined();
    expect(
      schemaExampleForSchema({
        type: "object",
        properties: { task: { type: "string" } },
        required: ["missing"],
        additionalProperties: false,
      }),
    ).toBeUndefined();
    expect(
      schemaExampleForSchema({
        type: "object",
        properties: { task: { type: "string" } },
        minProperties: 2,
      }),
    ).toBeUndefined();
  });
});
