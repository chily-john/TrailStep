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
