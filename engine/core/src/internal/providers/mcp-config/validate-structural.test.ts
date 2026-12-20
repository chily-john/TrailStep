import { describe, expect, it } from "vitest";

import {
  MCP_TOOL_JSON_SUPPORTED_SCHEMA_VERSION,
  validateStructural,
} from "./validate-structural.js";

function validPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    schemaVersion: "1.0.0",
    name: "trst_demo",
    workflowRef: "flows/demo",
    description: "Demo tool.",
    generatedBy: "trailstep",
    ...overrides,
  };
}

describe("validateStructural", () => {
  it("pins schemaVersion to the supported constant", () => {
    expect(MCP_TOOL_JSON_SUPPORTED_SCHEMA_VERSION).toBe("1.0.0");
    expect(validateStructural(validPayload())).toBe(true);
    expect(
      validateStructural(validPayload({ schemaVersion: MCP_TOOL_JSON_SUPPORTED_SCHEMA_VERSION })),
    ).toBe(true);
  });

  it("rejects any other schemaVersion string", () => {
    expect(validateStructural(validPayload({ schemaVersion: "2.0.0" }))).toBe(false);
    expect(validateStructural(validPayload({ schemaVersion: "" }))).toBe(false);
    expect(validateStructural(validPayload({ schemaVersion: 1 }))).toBe(false);
  });

  it("rejects payloads missing required structural fields", () => {
    expect(validateStructural(validPayload({ name: "demo" }))).toBe(false);
    expect(validateStructural(validPayload({ workflowRef: undefined }))).toBe(false);
    expect(validateStructural(validPayload({ description: 42 }))).toBe(false);
    expect(validateStructural(validPayload({ generatedBy: undefined }))).toBe(false);
    expect(validateStructural(null)).toBe(false);
  });
});
