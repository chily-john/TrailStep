import { describe, expect, it } from "vitest";

import { normalizeAgentCellInput } from "./profiles.js";
import { agentCellInputShape } from "./schema.js";

const architecture = `## Project architecture

### Critical product guarantees (.mountain/charter.md)

ARCH_TOKEN: run continuity is a disk read.`;

const inputSchemaProperties = (
  agentCellInputShape.jsonSchema as {
    readonly properties?: Record<string, { readonly description?: string }>;
  }
).properties;

describe("agent-cell architecture input", () => {
  it("accepts a string architecture and documents it as normative", () => {
    expect(agentCellInputShape.diagnostics({ task: "Fix parser", architecture })).toEqual([]);
    expect(inputSchemaProperties?.architecture?.description).toContain("normative");
    expect(inputSchemaProperties?.architecture?.description).toContain("Pre-rendered markdown");
  });

  it("rejects a non-string architecture", () => {
    const diagnostics = agentCellInputShape.diagnostics({ task: "Fix parser", architecture: 42 });

    expect(diagnostics.length).toBeGreaterThan(0);
    expect(diagnostics.some((diagnostic) => diagnostic.path.includes("architecture"))).toBe(true);
  });

  it("normalizes the architecture text without paraphrasing and drops blank values", () => {
    expect(normalizeAgentCellInput({ task: "Fix parser", architecture }).architecture).toBe(
      architecture,
    );
    expect(
      normalizeAgentCellInput({ task: "Fix parser", architecture: "  \n\t " }).architecture,
    ).toBeUndefined();
  });
});

describe("agent-cell input contract", () => {
  it("requires task and accepts the documented optional fields", () => {
    expect(agentCellInputShape.diagnostics({ task: "Do the work" })).toEqual([]);
    expect(
      agentCellInputShape.diagnostics({
        task: "Do the work",
        profile: "plan-reviewer",
        context: "Background",
        architecture,
        mode: "review",
        cwd: "/tmp/project",
        maxTurns: 3,
        summarize: false,
        worktree: { enabled: true, path: "wt", branch: "cell/work", cleanup: "auto" },
      }),
    ).toEqual([]);
  });

  it("rejects missing task and unknown profiles", () => {
    expect(agentCellInputShape.diagnostics({}).length).toBeGreaterThan(0);
    expect(
      agentCellInputShape.diagnostics({ task: "Do the work", profile: "not-a-profile" }).length,
    ).toBeGreaterThan(0);
  });
});
