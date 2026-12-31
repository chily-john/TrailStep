import { describe, expect, it } from "vitest";
import {
  AGENT_CELL_PROFILES,
  DEFAULT_AGENT_CELL_PROFILE,
  normalizeAgentCellInput,
} from "./profiles.js";
import { cellTurnPrompt } from "./prompts.js";
import type { AgentCellMode, AgentCellProfileId, AgentCellTurnInput } from "./schema.js";

const REQUIRED_PROFILE_IDS = [
  "general",
  "explorer",
  "planner",
  "plan-reviewer",
  "implementer",
  "reviewer",
  "validator",
] as const satisfies readonly AgentCellProfileId[];

const EXPECTED_MODES: Readonly<Record<AgentCellProfileId, AgentCellMode>> = {
  general: "general",
  explorer: "explore",
  planner: "explore",
  "plan-reviewer": "review",
  implementer: "implement",
  reviewer: "review",
  validator: "implement",
};

const READ_ONLY_PROFILES: readonly AgentCellProfileId[] = [
  "explorer",
  "planner",
  "plan-reviewer",
  "reviewer",
];

function turnInput(profile: AgentCellProfileId): AgentCellTurnInput {
  const catalog = AGENT_CELL_PROFILES[profile];
  return {
    profile,
    task: "Check profile",
    mode: catalog.defaultMode,
    executionCwd: "/tmp/project",
    memory: "",
    questionsAndAnswers: [],
    turn: 1,
    maxTurns: catalog.defaultMaxTurns,
    summarize: catalog.defaultSummarize,
  };
}

describe("agent-cell profile catalog", () => {
  it("contains exactly the required profile ids with complete defaults and focus", () => {
    expect(Object.keys(AGENT_CELL_PROFILES).sort()).toEqual([...REQUIRED_PROFILE_IDS].sort());

    for (const id of REQUIRED_PROFILE_IDS) {
      const profile = AGENT_CELL_PROFILES[id];
      expect(profile.id).toBe(id);
      expect(profile.defaultMode).toBe(EXPECTED_MODES[id]);
      expect(profile.defaultMaxTurns).toBeGreaterThanOrEqual(1);
      expect(typeof profile.defaultSummarize).toBe("boolean");
      expect(profile.description.length).toBeGreaterThan(0);
      expect(profile.focus.length).toBeGreaterThan(0);
    }
  });

  it("gives only the validator extra capabilities and keeps other profiles lean", () => {
    expect(AGENT_CELL_PROFILES.validator.capabilities).toEqual({ mcp: true });
    for (const id of REQUIRED_PROFILE_IDS) {
      if (id === "validator") continue;
      expect(AGENT_CELL_PROFILES[id].capabilities).toBeUndefined();
    }
  });

  it("marks exactly the read-only profiles and defaults them to no managed worktree", () => {
    const readOnly = Object.values(AGENT_CELL_PROFILES)
      .filter((profile) => profile.readOnly)
      .map((profile) => profile.id)
      .sort();
    expect(readOnly).toEqual([...READ_ONLY_PROFILES].sort());

    for (const id of READ_ONLY_PROFILES) {
      const normalized = normalizeAgentCellInput({ task: "Inspect", profile: id });
      expect(normalized.worktree.enabled).toBe(false);
      expect(normalized.worktree.path).toBeUndefined();
      expect(normalized.worktree.branch).toBeUndefined();
    }
  });

  it("uses general as the fallback profile and applies its defaults", () => {
    expect(DEFAULT_AGENT_CELL_PROFILE).toBe("general");
    const general = AGENT_CELL_PROFILES.general;
    const normalized = normalizeAgentCellInput({ task: "Fallback" });

    expect(normalized.profile).toBe("general");
    expect(normalized.mode).toBe(general.defaultMode);
    expect(normalized.maxTurns).toBe(general.defaultMaxTurns);
    expect(normalized.summarize).toBe(general.defaultSummarize);
  });

  it("keeps general profile and worktree defaults for the required-only template input", () => {
    const normalized = normalizeAgentCellInput({ task: "" });

    expect(normalized.profile).toBe("general");
    expect(normalized.mode).toBe("general");
    expect(normalized.maxTurns).toBe(10);
    expect(normalized.summarize).toBe(true);
    expect(normalized.worktree).toEqual({
      enabled: false,
      cleanup: "auto",
      forceCleanup: false,
    });
  });

  it("applies profile defaults and honors explicit mode, maxTurns and summarize overrides", () => {
    for (const id of REQUIRED_PROFILE_IDS) {
      const profile = AGENT_CELL_PROFILES[id];
      const defaults = normalizeAgentCellInput({ task: "Use defaults", profile: id });
      expect(defaults.mode).toBe(profile.defaultMode);
      expect(defaults.maxTurns).toBe(profile.defaultMaxTurns);
      expect(defaults.summarize).toBe(profile.defaultSummarize);

      const overridden = normalizeAgentCellInput({
        task: "Override",
        profile: id,
        mode: "review",
        maxTurns: 3,
        summarize: !profile.defaultSummarize,
      });
      expect(overridden.mode).toBe("review");
      expect(overridden.maxTurns).toBe(3);
      expect(overridden.summarize).toBe(!profile.defaultSummarize);
    }
  });

  it("normalizes maxTurns to a positive integer", () => {
    expect(normalizeAgentCellInput({ task: "Floor", maxTurns: 2.9 }).maxTurns).toBe(2);
    expect(normalizeAgentCellInput({ task: "Minimum", maxTurns: 0 }).maxTurns).toBe(1);
    expect(normalizeAgentCellInput({ task: "Non-finite", maxTurns: Number.NaN }).maxTurns).toBe(10);
  });

  it("renders each profile's id, description and focus guidance into the turn prompt", () => {
    for (const id of REQUIRED_PROFILE_IDS) {
      const profile = AGENT_CELL_PROFILES[id];
      const prompt = cellTurnPrompt({ input: turnInput(id) });

      expect(prompt).toContain(`Profile: ${profile.id}`);
      expect(prompt).toContain(profile.description);
      expect(prompt).toContain(`Focus: ${profile.focus}`);
      if (profile.readOnly) {
        expect(prompt).toContain(
          "Read-only profile: inspect and report; do not edit project files.",
        );
      } else {
        expect(prompt).toContain("This profile may edit project files within the bounded task.");
      }
    }
  });

  it("renders each profile's required focus guidance", () => {
    expect(cellTurnPrompt({ input: turnInput("explorer") })).toContain(
      "map the relevant files, behavior, and constraints",
    );
    expect(cellTurnPrompt({ input: turnInput("planner") })).toContain(
      "file ownership, ordered steps, risks, and the tests",
    );
    expect(cellTurnPrompt({ input: turnInput("plan-reviewer") })).toContain(
      "separate blocking findings from advisory findings",
    );
    expect(cellTurnPrompt({ input: turnInput("implementer") })).toContain(
      "smallest safe implementation progress",
    );
    expect(cellTurnPrompt({ input: turnInput("reviewer") })).toContain(
      "implementation or diff against the task, architecture charter, and tests",
    );
    expect(cellTurnPrompt({ input: turnInput("validator") })).toContain(
      "using and breaking the change through its real interface",
    );
    expect(cellTurnPrompt({ input: turnInput("validator") })).toContain(
      "state honestly when a surface could not be observed",
    );
    expect(cellTurnPrompt({ input: turnInput("implementer") })).toContain(
      "no done claim from unit tests alone",
    );
    expect(cellTurnPrompt({ input: turnInput("reviewer") })).toContain(
      "never accept a unit-test-only or implementer-summary-only claim",
    );
  });
});
