import { describe, expect, it } from "vitest";
import { compileSchema } from "./ajv-schema.js";

describe("compileSchema non-plain object agreement", () => {
  it("makes validate, diagnostics and assert agree on plain and non-plain values", () => {
    const schema = compileSchema<{ a?: string }>({
      type: "object",
      properties: { a: { type: "string" } },
    });
    class Instance {
      a = "class";
    }
    const nullPrototype = Object.assign(Object.create(null) as Record<string, unknown>, {
      a: "null-prototype",
    });
    const rejected: readonly { readonly label: string; readonly value: unknown }[] = [
      { label: "Date", value: new Date() },
      { label: "class instance", value: new Instance() },
      { label: "array", value: [] },
    ];

    for (const { label, value } of rejected) {
      expect(schema.validate(value), label).toBe(false);
      expect(schema.diagnostics(value), label).toEqual([
        { path: "/", message: "must be a plain object" },
      ]);
      expect(() => schema.assert(value, label), label).toThrow(/must be a plain object/u);
    }

    expect(schema.validate(nullPrototype)).toBe(true);
    expect(schema.diagnostics(nullPrototype)).toEqual([]);
    expect(schema.assert(nullPrototype)).toBe(nullPrototype);
  });

  it("rejects arrays even for an unconstrained schema", () => {
    const schema = compileSchema<Record<string, unknown>>({});

    expect(schema.validate([])).toBe(false);
    expect(schema.diagnostics([])).toEqual([{ path: "/", message: "must be a plain object" }]);
    expect(() => schema.assert([])).toThrow(/must be a plain object/u);
  });

  it("still reports AJV property diagnostics for plain objects that violate the schema", () => {
    const schema = compileSchema<{ a?: string }>({
      type: "object",
      properties: { a: { type: "string" } },
      additionalProperties: false,
    });

    expect(schema.validate({ a: 3 })).toBe(false);
    expect(schema.diagnostics({ a: 3 }).length).toBeGreaterThan(0);
    expect(() => schema.assert({ a: 3 }, "input")).toThrow(/input failed schema validation/u);
    expect(schema.validate({ a: "ok" })).toBe(true);
    expect(schema.diagnostics({ a: "ok" })).toEqual([]);
  });
});
