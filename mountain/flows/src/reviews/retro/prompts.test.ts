import { describe, expect, it } from "vitest";

import { retroPrompt } from "./prompts.js";
import type { RetroPromptInput } from "./schema.js";

function retroContracts(
  overrides: {
    readonly architectureAvailability?: "present" | "absent" | "degraded";
    readonly architectureSection?: string;
    readonly verificationSection?: string;
  } = {},
): RetroPromptInput["contracts"] {
  const architectureAvailability = overrides.architectureAvailability ?? "absent";
  return {
    schemaVersion: 1,
    consumer: "retro",
    snapshot: {
      schemaVersion: 1,
      consumer: "retro",
      architecture: {
        mode: "optional",
        context: {
          availability: architectureAvailability,
          ...(overrides.architectureSection === undefined
            ? {}
            : { section: overrides.architectureSection }),
        },
      },
      verification: {
        ok: true,
        contract: { schemaVersion: 1, source: "none", commands: {} },
      },
      surface: { ok: true, present: false },
    },
    sections: {
      ...(overrides.architectureSection === undefined
        ? {}
        : { architecture: overrides.architectureSection }),
      verification:
        overrides.verificationSection ??
        "## Project verification contract\n\nSource: none (no declaration)\nNo verification commands are available for this project.",
      surface: "## Project surface contract\n\nSource: none",
    },
  };
}

function preparedInput(overrides: Partial<RetroPromptInput> = {}): RetroPromptInput {
  return {
    input: { limit: 20 },
    contracts: retroContracts(),
    evidence: {
      digest:
        "## Recent run evidence\n\nCoverage: complete (truncated: no, entries: 0)\nNo runs matched the bounded evidence query.",
      coverage: { entries: 0, truncated: false, coverage: "complete" },
    },
    projectFlows: {
      digest:
        "## Project flow store (.mountain/flows)\n\nAvailability: absent\nNo project flow store yet (.mountain/flows is absent).",
      availability: "absent",
    },
    ...overrides,
  };
}

describe("retroPrompt", () => {
  it("renders the evidence digest, project flow store instructions and read-only guardrails", () => {
    const prompt = retroPrompt({
      input: preparedInput({
        evidence: {
          digest: "## Recent run evidence\n\nEVIDENCE_TOKEN_MARKER",
          coverage: { entries: 0, truncated: false, coverage: "complete" },
        },
      }),
    });

    expect(prompt).toContain("## Recent run evidence");
    expect(prompt).toContain("EVIDENCE_TOKEN_MARKER");
    expect(prompt).toContain("no project flow store yet");
    expect(prompt).toContain("promotion");
    expect(prompt).toContain("trailleap`/`mountain");
    expect(prompt).toMatch(/Never modify, create, delete, move, or commit files/i);
    expect(prompt).toMatch(
      /Never activate flows, edit project flows, merge, push, or open pull requests/i,
    );
    expect(prompt).toMatch(/Never auto-edit, auto-activate, commit, merge, or push/i);
    expect(prompt).toMatch(/proposals are advisory typed output only/i);
    expect(prompt).toMatch(/workflow-refinement/);
    expect(prompt).toMatch(/prompt-refinement/);
    expect(prompt).toMatch(/open-issue/);
    expect(prompt).toMatch(/process-change/);
    expect(prompt).toMatch(/evidenceCoverage/);
    expect(prompt).toMatch(/projectFlowStore/);
  });

  it("injects prepared optional context, query bounds and focus verbatim", () => {
    const prompt = retroPrompt({
      input: preparedInput({
        input: {
          since: "2026-01-01T00:00:00.000Z",
          limit: 5,
          workflowId: "project-review",
          focus: "FOCUS_TOKEN",
          scope: "SCOPE_TOKEN",
        },
        contracts: retroContracts({
          architectureAvailability: "present",
          architectureSection: "## Project architecture context\n\nARCH_TOKEN",
          verificationSection: "## Project verification contract\n\nVERIFY_TOKEN",
        }),
        evidence: {
          digest: "## Recent run evidence\n\nEVIDENCE_TOKEN",
          coverage: { entries: 1, truncated: false, coverage: "complete" },
        },
        projectFlows: {
          digest: "## Project flow store (.mountain/flows)\n\nSTORE_TOKEN",
          availability: "present",
        },
      }),
    });

    expect(prompt).toContain("ARCH_TOKEN");
    expect(prompt).toContain("VERIFY_TOKEN");
    expect(prompt).toContain("EVIDENCE_TOKEN");
    expect(prompt).toContain("STORE_TOKEN");
    expect(prompt).toContain("FOCUS_TOKEN");
    expect(prompt).toContain("SCOPE_TOKEN");
    expect(prompt).toContain("limit=5");
    expect(prompt).toContain("since=2026-01-01T00:00:00.000Z");
    expect(prompt).toContain("workflowId=project-review");
  });

  it("notes architecture absence explicitly and avoids TrailStep-specific commands", () => {
    const prompt = retroPrompt({
      input: preparedInput({
        contracts: retroContracts({
          architectureAvailability: "degraded",
          verificationSection:
            "## Project verification contract\n\nSource: none (no declaration)\nNo verification commands are available for this project.",
        }),
      }),
    });

    expect(prompt).toContain("## Project architecture context");
    expect(prompt).toContain("availability: degraded");
    expect(prompt).toContain("without assuming charter rulings");
    expect(prompt).not.toContain("pnpm lint");
    expect(prompt).not.toContain("pnpm verify");
    expect(prompt).not.toContain("arch:check");
  });
  it("integrates shared observation guidance and flags unobserved surfaces with refinements", () => {
    const prompt = retroPrompt({ input: preparedInput() });

    expect(prompt).toContain("## Real-surface validation");
    expect(prompt).toMatch(/Use the real product surface when one is declared/i);
    expect(prompt).toMatch(/State honestly when a surface could not be observed/i);
    expect(prompt).toMatch(/inspect recorded surface evidence/i);
    expect(prompt).toMatch(/flag any declared surface that was not observed/i);
    expect(prompt).toMatch(
      /flag any declared surface that was not observed or lacks recorded evidence/i,
    );
    expect(prompt).toMatch(/prompt-refinement or workflow-refinement proposals/i);
    expect(prompt).toMatch(/Never modify, create, delete, move, or commit files/i);
  });
});
