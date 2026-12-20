import { describe, expect, it } from "vitest";

import { delegateTurnPrompt } from "./prompts.js";
import type { DelegateTurnInput } from "./schema.js";

const architecture = `## Project architecture

### Critical product guarantees (architecture/charter.md)

ARCH_TOKEN: run continuity is a disk read.

### Named replaceable boundaries (architecture/charter.md)

BOUNDARY_TOKEN: provider flags stay out of core.`;

function turnInput(overrides: Partial<DelegateTurnInput> = {}): DelegateTurnInput {
  return {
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

describe("delegateTurnPrompt architecture rulings", () => {
  it("renders the supplied architecture text verbatim as its own section before Mode", () => {
    const prompt = delegateTurnPrompt({ input: turnInput({ architecture }) });

    expect(prompt).toContain(architecture);
    expect(prompt.indexOf(architecture)).toBeLessThan(prompt.indexOf("## Mode"));
  });

  it("renders no architecture section when the caller supplies none", () => {
    const prompt = delegateTurnPrompt({ input: turnInput() });

    expect(prompt).not.toContain("## Project architecture");
    expect(prompt).not.toContain("ARCH_TOKEN");
    expect(prompt).not.toContain("BOUNDARY_TOKEN");
  });

  it("renders the supplied architecture text on later turns too", () => {
    const prompt = delegateTurnPrompt({ input: turnInput({ turn: 2, architecture }) });

    expect(prompt).toContain("Turn: 2 of 5");
    expect(prompt).toContain(architecture);
    expect(prompt.indexOf(architecture)).toBeLessThan(prompt.indexOf("## Mode"));
  });
});

describe("delegateTurnPrompt delegated-work sections", () => {
  it("renders Definition of done, Single home for a rule and Caller usability after Architecture discipline and before Mode", () => {
    const prompt = delegateTurnPrompt({ input: turnInput() });

    const discipline = prompt.indexOf("## Architecture discipline");
    const done = prompt.indexOf("## Definition of done");
    const singleHome = prompt.indexOf("## Single home for a rule");
    const caller = prompt.indexOf("## Caller usability");
    const mode = prompt.indexOf("## Mode");

    expect(done).toBeGreaterThan(discipline);
    expect(singleHome).toBeGreaterThan(done);
    expect(caller).toBeGreaterThan(singleHome);
    expect(mode).toBeGreaterThan(caller);
  });

  it("states that a test which cannot fail is not evidence", () => {
    const prompt = delegateTurnPrompt({ input: turnInput() });

    expect(prompt).toContain("A test that cannot fail is not evidence");
    expect(prompt).toContain("expect(true).toBe(true)");
    expect(prompt).toContain("no assertion only on a value whose stub the test itself configured");
  });

  it("requires command evidence in the summary or result when code changed", () => {
    const prompt = delegateTurnPrompt({ input: turnInput() });

    expect(prompt).toContain("include the command you ran and what it printed");
  });
});

describe("delegateTurnPrompt architecture fallback", () => {
  it("states the generic fallback when no architecture section is supplied", () => {
    const prompt = delegateTurnPrompt({ input: turnInput() });

    expect(prompt).toContain("If an architecture section is present above, it is normative");
    expect(prompt).toContain(
      "read the target project's `architecture/README.md` and architecture skill before planning",
    );
    expect(prompt).toContain("do not invent conventions");
  });

  it("names no TrailStep rule IDs, because it targets arbitrary projects", () => {
    const prompt = delegateTurnPrompt({ input: turnInput({ architecture }) });

    expect(prompt).not.toMatch(/\b(?:G|S|V|N|M|T)-?[1-9][0-9]?\b/);
  });
});
