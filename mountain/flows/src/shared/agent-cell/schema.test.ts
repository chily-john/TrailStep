import { describe, expect, it } from "vitest";
import {
  AGENT_CELL_CHECK_COMMAND_MAX_LENGTH,
  AGENT_CELL_FINDING_SUMMARY_MAX_LENGTH,
  agentCellFindingJsonSchema,
  agentCellFindingsJsonSchema,
  MAX_AGENT_CELL_CHECKS,
  MAX_AGENT_CELL_FINDINGS,
  normalizeAgentCellChecks,
  normalizeAgentCellFindings,
} from "./agent-cell.js";
import { normalizeAgentCellInput } from "./profiles.js";
import { agentCellInputShape, agentCellOutputShape, agentCellTurnOutputShape } from "./schema.js";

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

const verification = `## Project verification contract

Source: file (.mountain/verification.json)
- edit: \`pnpm lint\`
- fullGate: \`pnpm verify\``;

describe("agent-cell verification input", () => {
  it("accepts a string verification section and documents it as caller-supplied and verbatim", () => {
    expect(agentCellInputShape.diagnostics({ task: "Fix parser", verification })).toEqual([]);
    const properties = (
      agentCellInputShape.jsonSchema as {
        readonly properties?: Record<
          string,
          { readonly description?: string; readonly default?: unknown }
        >;
      }
    ).properties;
    expect(properties?.verification?.description).toContain("Pre-rendered markdown");
    expect(properties?.verification?.description).toContain("verification contract");
    expect(properties?.verification?.default).toBeUndefined();
  });

  it("rejects a non-string verification and normalizes without paraphrasing while dropping blanks", () => {
    const diagnostics = agentCellInputShape.diagnostics({ task: "Fix parser", verification: 42 });
    expect(diagnostics.length).toBeGreaterThan(0);
    expect(diagnostics.some((diagnostic) => diagnostic.path.includes("verification"))).toBe(true);

    expect(normalizeAgentCellInput({ task: "Fix parser", verification }).verification).toBe(
      verification,
    );
    expect(
      normalizeAgentCellInput({ task: "Fix parser", verification: "  \n\t " }).verification,
    ).toBeUndefined();
  });
});

const validation = `## Project surface contract

Source: .mountain/validation.json
### Surface \`web\` (web)
- launch: \`node server.mjs\``;

describe("agent-cell validation input", () => {
  it("accepts a string validation section and documents it as caller-supplied and verbatim", () => {
    expect(agentCellInputShape.diagnostics({ task: "Fix parser", validation })).toEqual([]);
    const properties = (
      agentCellInputShape.jsonSchema as {
        readonly properties?: Record<
          string,
          { readonly description?: string; readonly default?: unknown }
        >;
      }
    ).properties;
    expect(properties?.validation?.description).toContain("Pre-rendered markdown");
    expect(properties?.validation?.description).toContain("surface contract");
    expect(properties?.validation?.description).toContain("agent-cell never reads `.mountain/`");
    expect(properties?.validation?.default).toBeUndefined();
  });

  it("rejects a non-string validation and normalizes without paraphrasing while dropping blanks", () => {
    const diagnostics = agentCellInputShape.diagnostics({ task: "Fix parser", validation: 42 });
    expect(diagnostics.length).toBeGreaterThan(0);
    expect(diagnostics.some((diagnostic) => diagnostic.path.includes("validation"))).toBe(true);

    expect(normalizeAgentCellInput({ task: "Fix parser", validation }).validation).toBe(validation);
    expect(
      normalizeAgentCellInput({ task: "Fix parser", validation: "  \n\t " }).validation,
    ).toBeUndefined();
  });
});

describe("agent-cell required-only input template", () => {
  it('keeps required at [task], gives verification no default, and validates {task:""} without verification', () => {
    const schema = agentCellInputShape.jsonSchema as {
      readonly properties?: Record<string, { readonly default?: unknown }>;
      readonly required?: readonly string[];
    };
    expect(schema.required).toEqual(["task"]);
    expect(schema.properties?.verification).toBeDefined();
    expect(schema.properties?.verification?.default).toBeUndefined();
    expect(schema.properties?.validation).toBeDefined();
    expect(schema.properties?.validation?.default).toBeUndefined();
    const template = { task: "" };
    expect(agentCellInputShape.diagnostics(template)).toEqual([]);
    const normalized = normalizeAgentCellInput(template);
    expect("verification" in normalized).toBe(false);
    expect("validation" in normalized).toBe(false);
  });
});

describe("shared finding schema fragments", () => {
  it("uses one bounded finding fragment in cell outputs and exposes the shared limits", () => {
    const turnSchema = agentCellTurnOutputShape.jsonSchema as {
      readonly properties?: Record<string, unknown>;
    };
    const finalSchema = agentCellOutputShape.jsonSchema as {
      readonly properties?: Record<string, unknown>;
    };

    expect(turnSchema.properties?.findings).toEqual(agentCellFindingsJsonSchema);
    expect(finalSchema.properties?.findings).toEqual(agentCellFindingsJsonSchema);
    expect(agentCellFindingsJsonSchema.items).toBe(agentCellFindingJsonSchema);
    expect(agentCellFindingsJsonSchema.maxItems).toBe(MAX_AGENT_CELL_FINDINGS);
    expect(agentCellFindingJsonSchema.required).toEqual(["severity", "summary"]);
    expect(agentCellFindingJsonSchema.additionalProperties).toBe(false);
    expect(agentCellFindingJsonSchema.properties.severity.enum).toEqual(["blocking", "advisory"]);
    expect(agentCellFindingJsonSchema.properties.summary.maxLength).toBe(
      AGENT_CELL_FINDING_SUMMARY_MAX_LENGTH,
    );
  });
});

describe("agent-cell findings and checks output shapes", () => {
  const validTurn = {
    status: "completed",
    summary: "Done.",
    findings: [
      { severity: "blocking", summary: "Missing test", file: "src/a.ts", requiredFix: "Add it." },
    ],
    checks: [
      {
        command: "pnpm exec vitest run src/a.test.ts",
        passed: true,
        provenance: "cell",
        outputExcerpt: "1 passed",
      },
    ],
  };

  it("accepts bounded findings and checks on turn and final outputs", () => {
    expect(agentCellTurnOutputShape.diagnostics(validTurn)).toEqual([]);
    expect(agentCellOutputShape.diagnostics({ ...validTurn, questionsAsked: 0, turns: 1 })).toEqual(
      [],
    );
    expect(
      agentCellTurnOutputShape.diagnostics({
        ...validTurn,
        findings: [{ severity: "advisory", summary: "Consider naming." }],
        checks: [],
      }),
    ).toEqual([]);
  });

  it("rejects missing required nested fields, unknown properties, bad enums and over-length strings", () => {
    const turnWith = (overrides: Record<string, unknown>) =>
      agentCellTurnOutputShape.diagnostics({ ...validTurn, ...overrides });

    expect(turnWith({ findings: [{ summary: "No severity" }] }).length).toBeGreaterThan(0);
    expect(
      turnWith({ findings: [{ severity: "critical", summary: "Bad enum" }] }).length,
    ).toBeGreaterThan(0);
    expect(
      turnWith({ findings: [{ severity: "blocking", summary: "Extra", unknown: true }] }).length,
    ).toBeGreaterThan(0);
    expect(turnWith({ checks: [{ command: "pnpm lint", passed: true }] }).length).toBeGreaterThan(
      0,
    );
    expect(
      turnWith({ checks: [{ command: "pnpm lint", passed: true, provenance: "other" }] }).length,
    ).toBeGreaterThan(0);
    expect(
      turnWith({
        findings: [
          { severity: "blocking", summary: "x".repeat(AGENT_CELL_FINDING_SUMMARY_MAX_LENGTH + 1) },
        ],
      }).length,
    ).toBeGreaterThan(0);
    expect(
      turnWith({
        checks: [
          {
            command: "x".repeat(AGENT_CELL_CHECK_COMMAND_MAX_LENGTH + 1),
            passed: true,
            provenance: "cell",
          },
        ],
      }).length,
    ).toBeGreaterThan(0);
  });

  it("enforces maxItems of 20 findings and 20 checks", () => {
    const manyFindings = Array.from({ length: MAX_AGENT_CELL_FINDINGS + 1 }, () => ({
      severity: "advisory",
      summary: "Finding",
    }));
    const manyChecks = Array.from({ length: MAX_AGENT_CELL_CHECKS + 1 }, () => ({
      command: "pnpm lint",
      passed: true,
      provenance: "cell",
    }));
    expect(
      agentCellTurnOutputShape.diagnostics({
        status: "completed",
        summary: "Done.",
        findings: manyFindings,
      }).length,
    ).toBeGreaterThan(0);
    expect(
      agentCellTurnOutputShape.diagnostics({
        status: "completed",
        summary: "Done.",
        checks: manyChecks,
      }).length,
    ).toBeGreaterThan(0);
  });
});

describe("agent-cell finding and check normalizers", () => {
  it("drops invalid items, clips bounded strings, keeps provenance and caps the array", () => {
    const findings = normalizeAgentCellFindings([
      {
        severity: "blocking",
        summary: "x".repeat(AGENT_CELL_FINDING_SUMMARY_MAX_LENGTH + 10),
        file: "",
      },
      { severity: "critical", summary: "dropped enum" },
      { summary: "dropped missing severity" },
      "not-an-object",
    ]);
    expect(findings).toHaveLength(1);
    expect(findings[0]?.summary).toHaveLength(AGENT_CELL_FINDING_SUMMARY_MAX_LENGTH);
    expect(findings[0]?.file).toBeUndefined();

    const many = normalizeAgentCellChecks(
      Array.from({ length: MAX_AGENT_CELL_CHECKS + 5 }, () => ({
        command: "pnpm lint",
        passed: true,
        provenance: "cell",
      })),
    );
    expect(many).toHaveLength(MAX_AGENT_CELL_CHECKS);

    const checks = normalizeAgentCellChecks([
      { command: "pnpm lint", passed: true, provenance: "runner", outputExcerpt: "" },
      { command: "pnpm test", passed: "yes", provenance: "cell" },
      { command: "pnpm build", passed: false, provenance: "other" },
      { command: "pnpm typecheck", passed: false, provenance: "cell" },
    ]);
    expect(checks).toEqual([
      { command: "pnpm lint", passed: true, provenance: "runner" },
      { command: "pnpm typecheck", passed: false, provenance: "cell" },
    ]);
  });

  it("fails closed on unknown nested keys and wrong optional field types", () => {
    const findings = normalizeAgentCellFindings([
      { severity: "blocking", summary: "Known", unknown: true },
      { severity: "blocking", summary: "Bad file type", file: 42 },
      {
        severity: "blocking",
        summary: "Bad requiredFix type",
        requiredFix: null,
      },
      { severity: "advisory", summary: "Known", file: "src/a.ts" },
    ]);
    expect(findings).toEqual([{ severity: "advisory", summary: "Known", file: "src/a.ts" }]);

    const checks = normalizeAgentCellChecks([
      { command: "pnpm lint", passed: true, provenance: "cell", extra: 1 },
      { command: "pnpm lint", passed: true, provenance: "cell", outputExcerpt: 7 },
      { command: "pnpm lint", passed: true },
      { command: "pnpm verify", passed: true, provenance: "runner" },
    ]);
    expect(checks).toEqual([{ command: "pnpm verify", passed: true, provenance: "runner" }]);
  });
});
