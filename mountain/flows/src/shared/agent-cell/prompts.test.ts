import { describe, expect, it } from "vitest";

import { cellTurnPrompt } from "./prompts.js";
import type { AgentCellTurnInput } from "./schema.js";

const architecture = `## Project architecture

### Critical product guarantees (.mountain/charter.md)

ARCH_TOKEN: run continuity is a disk read.

### Named replaceable boundaries (.mountain/charter.md)

BOUNDARY_TOKEN: provider flags stay out of core.`;

function turnInput(overrides: Partial<AgentCellTurnInput> = {}): AgentCellTurnInput {
  return {
    profile: "implementer",
    task: "Fix parser path normalization",
    mode: "implement",
    executionCwd: "/tmp/project",
    memory: "",
    questionsAndAnswers: [],
    turn: 1,
    maxTurns: 5,
    summarize: true,
    ...overrides,
  };
}

describe("cellTurnPrompt architecture rulings", () => {
  it("renders the supplied architecture text verbatim as its own section before Profile and Mode", () => {
    const prompt = cellTurnPrompt({ input: turnInput({ architecture }) });

    expect(prompt).toContain(architecture);
    expect(prompt.indexOf(architecture)).toBeLessThan(prompt.indexOf("## Profile"));
    expect(prompt.indexOf(architecture)).toBeLessThan(prompt.indexOf("## Mode"));
  });

  it("renders no architecture section when the caller supplies none", () => {
    const prompt = cellTurnPrompt({ input: turnInput() });

    expect(prompt).not.toContain("## Project architecture");
    expect(prompt).not.toContain("ARCH_TOKEN");
    expect(prompt).not.toContain("BOUNDARY_TOKEN");
  });

  it("renders the supplied architecture text on later turns too", () => {
    const prompt = cellTurnPrompt({ input: turnInput({ turn: 2, architecture }) });

    expect(prompt).toContain("Turn: 2 of 5");
    expect(prompt).toContain(architecture);
    expect(prompt.indexOf(architecture)).toBeLessThan(prompt.indexOf("## Mode"));
  });
});

describe("cellTurnPrompt delegated-work sections", () => {
  it("renders Definition of done, Single home for a rule and Caller usability after Architecture discipline and before Profile and Mode", () => {
    const prompt = cellTurnPrompt({ input: turnInput() });

    const discipline = prompt.indexOf("## Architecture discipline");
    const done = prompt.indexOf("## Definition of done");
    const singleHome = prompt.indexOf("## Single home for a rule");
    const caller = prompt.indexOf("## Caller usability");
    const profile = prompt.indexOf("## Profile");
    const mode = prompt.indexOf("## Mode");

    expect(done).toBeGreaterThan(discipline);
    expect(singleHome).toBeGreaterThan(done);
    expect(caller).toBeGreaterThan(singleHome);
    expect(profile).toBeGreaterThan(caller);
    expect(mode).toBeGreaterThan(profile);
  });

  it("states that a test which cannot fail is not evidence", () => {
    const prompt = cellTurnPrompt({ input: turnInput() });

    expect(prompt).toContain("A test that cannot fail is not evidence");
    expect(prompt).toContain("expect(true).toBe(true)");
    expect(prompt).toContain("no assertion only on a value whose stub the test itself configured");
  });

  it("requires command evidence in the summary or result when code changed", () => {
    const prompt = cellTurnPrompt({ input: turnInput() });

    expect(prompt).toContain("include the command you ran and what it printed");
  });
});

describe("cellTurnPrompt architecture fallback", () => {
  it("states the generic fallback when no architecture section is supplied", () => {
    const prompt = cellTurnPrompt({ input: turnInput() });

    expect(prompt).toContain("If an architecture section is present above, it is normative");
    expect(prompt).toContain(
      "read the target project's `.mountain/README.md` and architecture skill before planning",
    );
    expect(prompt).toContain("do not invent conventions");
  });

  it("names no TrailStep rule IDs, because it targets arbitrary projects", () => {
    const prompt = cellTurnPrompt({ input: turnInput({ architecture }) });

    expect(prompt).not.toMatch(/\b(?:G|S|V|N|M|T)-?[1-9][0-9]?\b/);
  });
});

const validation = `## Project surface contract

Source: .mountain/validation.json
### Surface \`web\` (web)
- launch: \`node server.mjs\`
- drive: \`play\`: \`node drive.mjs\``;

const verification = `## Project verification contract

Source: file (.mountain/verification.json)
- edit: \`pnpm lint\`
- focusedTests: \`pnpm test\``;

describe("cellTurnPrompt verification contract", () => {
  it("renders the supplied verification section verbatim after Architecture discipline and before Verification discipline", () => {
    const prompt = cellTurnPrompt({ input: turnInput({ verification }) });

    expect(prompt).toContain(verification);
    expect(prompt.indexOf("## Architecture discipline")).toBeLessThan(
      prompt.indexOf("## Project verification contract"),
    );
    expect(prompt.indexOf("## Project verification contract")).toBeLessThan(
      prompt.indexOf("## Verification discipline"),
    );
    expect(prompt.indexOf("## Project verification contract")).toBeLessThan(
      prompt.indexOf("## Definition of done"),
    );
  });

  it("renders no verification section when the caller supplies none", () => {
    const prompt = cellTurnPrompt({ input: turnInput() });

    expect(prompt).not.toContain("## Project verification contract");
  });

  it("requires typed findings and checks arrays, cell provenance, and role-appropriate verification guidance", () => {
    const prompt = cellTurnPrompt({ input: turnInput({ verification }) });

    expect(prompt).toContain("`findings` and `checks` arrays");
    expect(prompt).toContain("empty arrays when there are none");
    expect(prompt).toContain('provenance: "cell"');
    expect(prompt).toContain(
      '`provenance: "runner"` is reserved for the deterministic verify runner',
    );
    expect(prompt).toContain("do not run the full gate or real-surface suite by default");
    expect(prompt).toContain("Implementers: run the edit loop and focused checks");
    expect(prompt).toContain("Reviewers verify recorded evidence");
    expect(prompt).toContain("validators run the declared full-gate and real-surface checks");
  });
});

describe("cellTurnPrompt surface contract and observation guidance", () => {
  it("renders the supplied validation section verbatim after verification and before Verification discipline", () => {
    const prompt = cellTurnPrompt({ input: turnInput({ verification, validation }) });

    expect(prompt).toContain(validation);
    expect(prompt.indexOf("## Project verification contract")).toBeLessThan(
      prompt.indexOf("## Project surface contract"),
    );
    expect(prompt.indexOf("## Project surface contract")).toBeLessThan(
      prompt.indexOf("## Verification discipline"),
    );
  });

  it("renders no validation section when the caller supplies none", () => {
    const prompt = cellTurnPrompt({ input: turnInput() });

    expect(prompt).not.toContain("## Project surface contract");
  });

  it("renders profile-aware real-surface observation guidance", () => {
    const validator = cellTurnPrompt({ input: turnInput({ profile: "validator" }) });
    for (const phrase of [
      "## Real-surface validation",
      "launch",
      "render or see",
      "drive it like a user",
      "bot, simulation, or fuzz batches",
      "declared sizes and seeds",
      "smallest failing size or seed",
      "metrics and the top sampled failures",
      "exact reproduction command",
      "Unit tests alone never prove that a user-facing surface works",
      "State honestly when a surface could not be observed",
      "report findings, checks, and artifacts",
    ]) {
      expect(validator).toContain(phrase);
    }

    const implementer = cellTurnPrompt({ input: turnInput({ profile: "implementer" }) });
    expect(implementer).toContain("## Real-surface validation");
    expect(implementer).toContain("no done claim from unit tests alone");

    const reviewer = cellTurnPrompt({ input: turnInput({ profile: "reviewer" }) });
    expect(reviewer).toContain("## Real-surface validation");
    expect(reviewer).toContain("inspect recorded surface evidence");

    const general = cellTurnPrompt({ input: turnInput({ profile: "general" }) });
    expect(general).toContain("## Real-surface validation");

    for (const profile of ["explorer", "planner", "plan-reviewer"] as const) {
      expect(cellTurnPrompt({ input: turnInput({ profile }) })).not.toContain(
        "## Real-surface validation",
      );
    }
  });
});

describe("cellTurnPrompt run-local continuity", () => {
  it("renders the empty-memory fallback and previous questions/answers", () => {
    const empty = cellTurnPrompt({ input: turnInput() });
    expect(empty).toContain("No prior agent cell memory.");
    expect(empty).toContain("No parent/human questions have been asked in this run.");

    const answered = cellTurnPrompt({
      input: turnInput({
        memory: "Durable fact from the previous turn.",
        questionsAndAnswers: [{ question: "Update snapshots?", answer: "Yes." }],
      }),
    });
    expect(answered).toContain("Durable fact from the previous turn.");
    expect(answered).toContain("1. Question: Update snapshots?");
    expect(answered).toContain("   Answer: Yes.");
  });
});
