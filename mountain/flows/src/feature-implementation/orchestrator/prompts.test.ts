import { describe, expect, it } from "vitest";

import { AGENT_CELL_PROFILES } from "../../shared/agent-cell/agent-cell.js";
import {
  type ResolvedVerificationContract,
  verificationContractSection,
} from "../../shared/verification-contract/verification-contract.js";
import { EMPTY_ORCHESTRATOR_EVIDENCE } from "./evidence.js";
import { orchestratorDecisionPrompt } from "./prompts.js";
import {
  appendOrchestratorHistory,
  buildOrchestratorDecisionInput,
  type OrchestratorActionHistoryEntry,
  type OrchestratorRunConfig,
  orchestratorProfileCatalog,
} from "./schema.js";

const architecture = `## Project architecture

### Critical product guarantees (.mountain/charter.md)

ARCH_TOKEN: Run continuity is a disk read.
### Named replaceable boundaries (.mountain/charter.md)

BOUNDARY_TOKEN: The provider seam is replaceable.`;

const verificationContract: ResolvedVerificationContract = {
  schemaVersion: 1,
  source: "file",
  commands: {
    edit: "pnpm lint",
    focusedTests: "pnpm test",
    fullGate: "pnpm verify",
    realSurface: "pnpm build",
    generatedSync: "pnpm arch:check --check",
  },
};

const verification = verificationContractSection(verificationContract);

const run: OrchestratorRunConfig = {
  request: "REQUEST_TOKEN: Add CSV export.",
  context: "CONTEXT_TOKEN: Keep changes small.",
  maxActions: 4,
  architecture,
  verification,
  verificationContract,
};

describe("orchestratorDecisionPrompt", () => {
  it("renders the request, context, architecture verbatim, budget, profile catalog and conductor rules", () => {
    const input = buildOrchestratorDecisionInput(
      run,
      {
        actionsTaken: 1,
        dispatchRounds: 1,
        dispatchedCells: 2,
        history: [],
      },
      EMPTY_ORCHESTRATOR_EVIDENCE,
    );
    const prompt = orchestratorDecisionPrompt({ input });

    expect(input.verification).toBe(verification);
    expect(input.verificationContract).toEqual(verificationContract);
    expect(prompt).toContain(run.request);
    expect(prompt).toContain(run.context);
    expect(prompt).toContain(architecture);
    expect(prompt).toContain(verification);
    expect(prompt).toContain("## Project verification contract");
    expect(prompt).toContain("Source: file (.mountain/verification.json)");
    expect(prompt).toContain("- fullGate: `pnpm verify`");
    expect(prompt).toContain("## Project surface contract");
    expect(prompt).toContain("Source: none");
    expect(prompt).toContain("## Real-surface validation");
    expect(prompt).toContain("require a validator dispatch");
    expect(prompt).toContain("never accept an implementer summary");
    expect(prompt).toContain("forward the worktree path or cwd, changedFiles, artifact paths");
    expect(prompt.indexOf("## Architecture discipline")).toBeLessThan(
      prompt.indexOf("## Project verification contract"),
    );
    expect(prompt.indexOf("## Project verification contract")).toBeLessThan(
      prompt.indexOf("## Budget"),
    );
    expect(prompt.indexOf(architecture)).toBeLessThan(prompt.indexOf("## Budget"));
    expect(prompt).toContain("Actions taken: 1 of maxActions 4. Remaining actions");
    expect(prompt).toContain("Remaining actions (including this decision): 3");
    expect(prompt).toContain("Dispatch rounds so far: 1; cells dispatched so far: 2");

    const catalog = orchestratorProfileCatalog();
    // The catalog is derived from the agent-cell profile map; asserting the
    // full catalog reaches the prompt catches a dropped profile.
    expect(catalog.map((profile) => profile.id).sort()).toEqual(
      Object.keys(AGENT_CELL_PROFILES).sort(),
    );
    for (const profile of catalog) {
      expect(prompt).toContain(profile.id);
      expect(prompt).toContain(profile.focus);
      expect(prompt).toContain(profile.description);
    }

    for (const phrase of [
      "never edit files",
      "never review code yourself",
      "dispatch",
      "ask_human",
      "done",
      "orchestrator_action_budget_exhausted",
      "No unsupported actions",
      "genuinely direction-changing decisions",
      "charter as normative",
    ]) {
      expect(prompt).toContain(phrase);
    }
    expect(prompt).toContain("No prior actions, dispatch results or owner answers.");
  });

  it("renders bounded action, dispatch result and owner answer history", () => {
    const input = buildOrchestratorDecisionInput(
      run,
      {
        actionsTaken: 3,
        dispatchRounds: 1,
        dispatchedCells: 2,
        history: [
          {
            kind: "action",
            actionSequence: 1,
            action: {
              type: "dispatch",
              tasks: [
                { id: "implement", profile: "implementer", task: "Implement CSV export" },
                { id: "review", profile: "reviewer", task: "Review CSV export", worktree: true },
              ],
            },
          },
          {
            kind: "dispatch_result",
            actionSequence: 1,
            dispatchSequence: 1,
            results: [
              {
                taskId: "implement",
                profile: "implementer",
                branchId: "branch-implement",
                outcome: "completed",
                output: {
                  status: "completed",
                  summary: "Implemented CSV export.",
                  result: "Added exporter and tests.",
                  changedFiles: ["src/export.ts"],
                  artifacts: [{ name: "Report", path: "artifacts/report.md" }],
                  worktreePath: ".trailstep/worktrees/run/dispatch-1/1-implement",
                  worktreeBranch: "trailstep/orchestrator/run/dispatch-1/1-implement",
                  worktreeCleanup: { requested: "auto", status: "removed" },
                  turns: 2,
                  questionsAsked: 0,
                },
              },
              {
                taskId: "review",
                profile: "reviewer",
                branchId: "branch-review",
                outcome: "failed",
                failure: { code: "provider_error", message: "Review runner failed." },
              },
            ],
          },
          {
            kind: "owner_answer",
            actionSequence: 2,
            question: "Which delimiter should CSV use?",
            answer: "Comma.",
          },
        ],
      },
      EMPTY_ORCHESTRATOR_EVIDENCE,
    );
    const prompt = orchestratorDecisionPrompt({ input });

    expect(prompt).toContain("Action 1: dispatch");
    expect(prompt).toContain("task implement [profile implementer]");
    expect(prompt).toContain("Dispatch 1 results (2 cell(s))");
    expect(prompt).toContain(
      "task implement [profile implementer, branch branch-implement] status completed",
    );
    expect(prompt).toContain("Result: Added exporter and tests.");
    expect(prompt).toContain("Changed files: src/export.ts");
    expect(prompt).toContain("Artifacts: Report (artifacts/report.md)");
    expect(prompt).toContain("Worktree: .trailstep/worktrees/run/dispatch-1/1-implement");
    expect(prompt).toContain("branch trailstep/orchestrator/run/dispatch-1/1-implement");
    expect(prompt).toContain("cleanup removed (auto)");
    expect(prompt).toContain("task review [profile reviewer, branch branch-review] status failed");
    expect(prompt).toContain("Failure: provider_error: Review runner failed.");
    expect(prompt).toContain(
      'Owner answer after action 2: question "Which delimiter should CSV use?" -> answer "Comma."',
    );
  });

  it("renders a supplied surface contract section verbatim and keeps the conductor validator rule", () => {
    const validation = `## Project surface contract

Source: .mountain/validation.json
### Surface \`web\` (web)
- launch: \`node server.mjs\``;
    const input = buildOrchestratorDecisionInput(
      { ...run, validation },
      { actionsTaken: 0, dispatchRounds: 0, dispatchedCells: 0, history: [] },
      EMPTY_ORCHESTRATOR_EVIDENCE,
    );
    const prompt = orchestratorDecisionPrompt({ input });

    expect(prompt).toContain(validation);
    expect(prompt.indexOf("## Project verification contract")).toBeLessThan(
      prompt.indexOf("## Project surface contract"),
    );
    expect(prompt.indexOf("## Project surface contract")).toBeLessThan(prompt.indexOf("## Budget"));
    expect(prompt).toContain("require a validator dispatch");
    expect(prompt).toContain("never accept an implementer summary or unit-test-only claim");
  });

  it("warns the conductor when only the current action remains", () => {
    const input = buildOrchestratorDecisionInput(
      { ...run, maxActions: 2 },
      { actionsTaken: 1, dispatchRounds: 0, dispatchedCells: 0, history: [] },
      EMPTY_ORCHESTRATOR_EVIDENCE,
    );
    const prompt = orchestratorDecisionPrompt({ input });

    expect(prompt).toContain("Only the current action remains in the budget");
  });

  it("renders verify actions, verify results, and bounded cell findings/checks summary lines", () => {
    const input = buildOrchestratorDecisionInput(
      run,
      {
        actionsTaken: 3,
        dispatchRounds: 1,
        dispatchedCells: 1,
        history: [
          {
            kind: "action",
            actionSequence: 1,
            action: { type: "verify", keys: ["edit", "focusedTests"], cwd: "/tmp/project" },
          },
          {
            kind: "verify_result",
            actionSequence: 1,
            keys: ["edit", "focusedTests"],
            allPassed: false,
            checks: [
              {
                command: "pnpm lint",
                passed: true,
                provenance: "runner",
                outputExcerpt: "lint ok",
              },
              { command: "pnpm test", passed: false, provenance: "runner" },
            ],
          },
          {
            kind: "dispatch_result",
            actionSequence: 2,
            dispatchSequence: 1,
            results: [
              {
                taskId: "review",
                profile: "reviewer",
                branchId: "branch-review",
                outcome: "completed",
                output: {
                  status: "completed",
                  summary: "Reviewed.",
                  findings: [
                    { severity: "blocking", summary: "Missing test" },
                    { severity: "advisory", summary: "Naming" },
                  ],
                  checks: [{ command: "pnpm lint", passed: true, provenance: "runner" }],
                  turns: 1,
                  questionsAsked: 0,
                },
              },
            ],
          },
        ],
      },
      EMPTY_ORCHESTRATOR_EVIDENCE,
    );
    const prompt = orchestratorDecisionPrompt({ input });

    expect(prompt).toContain("Action 1: verify keys [edit, focusedTests] in /tmp/project");
    expect(prompt).toContain(
      "Verify action 1 keys [edit, focusedTests]: allPassed=false; 1/2 check(s) passed.",
    );
    expect(prompt).toContain("- pnpm lint [runner]: passed — lint ok");
    expect(prompt).toContain("- pnpm test [runner]: failed");
    expect(prompt).toContain("Findings: 2 (blocking: 1, advisory: 1)");
    expect(prompt).toContain("Checks: 1 (1 passed; 1 runner, 0 cell)");
  });

  it("keeps the durable evidence summary non-empty when history clipping drops early actions", () => {
    let history: readonly OrchestratorActionHistoryEntry[] = [];
    for (let sequence = 1; sequence <= 14; sequence += 1) {
      history = appendOrchestratorHistory(history, {
        kind: "action",
        actionSequence: sequence,
        action: { type: "ask_human", question: `Question ${sequence}` },
      }) as readonly OrchestratorActionHistoryEntry[];
    }
    expect(history).toHaveLength(12);
    expect(history[0]?.actionSequence).toBe(3);

    const store = {
      schemaVersion: 1 as const,
      entries: [
        {
          kind: "dispatch_result" as const,
          actionSequence: 1,
          dispatchRound: 1,
          cells: [
            {
              taskId: "implement",
              profile: "implementer" as const,
              branchId: "branch-1",
              outcome: "completed" as const,
              outputStatus: "completed" as const,
              changedFiles: ["src/a.ts"],
            },
          ],
        },
      ],
    };
    const input = buildOrchestratorDecisionInput(
      run,
      { actionsTaken: 14, dispatchRounds: 1, dispatchedCells: 1, history },
      store,
    );
    const prompt = orchestratorDecisionPrompt({ input });

    expect(input.history).toHaveLength(12);
    expect(prompt).not.toContain("ask_human: Question 1\n");
    expect(input.evidence.evidenceCount).toBe(1);
    expect(input.evidence.lastChangeSequence).toBe(1);
    expect(prompt).toContain("Evidence entries recorded for this decision: 1.");
    expect(prompt).toContain("Last change action sequence: 1.");
    expect(prompt).toContain("Reviewer evidence: missing");
  });
});

describe("orchestrator done gate and waiver prompt documentation", () => {
  it("renders an excluded_key verify summary and the structural gate boundary", () => {
    const input = buildOrchestratorDecisionInput(
      run,
      {
        actionsTaken: 4,
        dispatchRounds: 1,
        dispatchedCells: 1,
        history: [],
      },
      {
        schemaVersion: 1,
        entries: [
          {
            kind: "dispatch_result",
            actionSequence: 2,
            dispatchRound: 1,
            cells: [
              {
                taskId: "review",
                profile: "reviewer",
                branchId: "branch-1",
                outcome: "completed",
                outputStatus: "completed",
                findings: [],
                changedFiles: [],
              },
            ],
          },
          {
            kind: "verify",
            actionSequence: 3,
            keys: ["generatedSync"],
            checks: [{ command: "pnpm arch:sync", passed: true, provenance: "runner" }],
            allPassed: true,
          },
        ],
      },
    );
    const prompt = orchestratorDecisionPrompt({ input });
    expect(input.evidence.verify.status).toBe("excluded_key");
    expect(prompt).toContain("Runner verify evidence: excluded_key");
    expect(prompt).toContain("Done gate: not satisfied; reasons: verify_excluded_key.");
    expect(prompt).toContain(
      "Validator dispatch and real-surface observation remain prompt guidance",
    );
    expect(prompt).toContain("only fresh reviewer evidence plus fresh runner verify evidence");
    expect(prompt).toContain("generatedSync");
  });

  it("documents the enforced gate, freshness, reviewer/runner evidence, verify failure rules, typed waiver and rendering", () => {
    const store = {
      schemaVersion: 1 as const,
      entries: [
        {
          kind: "dispatch_result" as const,
          actionSequence: 1,
          dispatchRound: 1,
          cells: [
            {
              taskId: "implement",
              profile: "implementer" as const,
              branchId: "branch-1",
              outcome: "completed" as const,
              outputStatus: "completed" as const,
              changedFiles: ["src/a.ts"],
            },
          ],
        },
        {
          kind: "dispatch_result" as const,
          actionSequence: 2,
          dispatchRound: 2,
          cells: [
            {
              taskId: "review",
              profile: "reviewer" as const,
              branchId: "branch-2",
              outcome: "completed" as const,
              outputStatus: "completed" as const,
              findings: [],
              changedFiles: [],
            },
          ],
        },
        {
          kind: "verify" as const,
          actionSequence: 3,
          keys: ["fullGate"],
          checks: [{ command: "pnpm verify", passed: true, provenance: "runner" as const }],
          allPassed: true,
        },
        {
          kind: "waiver" as const,
          actionSequence: 4,
          question: "Ship?",
          approve: true,
          reason: "Owner accepts the risk.",
        },
        {
          kind: "gate_rejection" as const,
          actionSequence: 5,
          reasons: ["reviewer_missing" as const, "verify_missing" as const],
          lastChangeSequence: 1,
          summary:
            "Rejected done completed: reviewer_missing, verify_missing; last change sequence 1.",
        },
      ],
    };
    const input = buildOrchestratorDecisionInput(
      run,
      {
        actionsTaken: 6,
        dispatchRounds: 2,
        dispatchedCells: 2,
        history: [
          {
            kind: "action",
            actionSequence: 4,
            action: { type: "ask_human", question: "Ship?", waiver: true },
          },
          {
            kind: "waiver_answer",
            actionSequence: 4,
            question: "Ship?",
            approve: true,
            reason: "Owner accepts the risk.",
          },
          {
            kind: "gate_rejection",
            actionSequence: 5,
            reasons: ["reviewer_missing", "verify_missing"],
            lastChangeSequence: 1,
            summary:
              "Rejected done completed: reviewer_missing, verify_missing; last change sequence 1.",
          },
        ],
      },
      store,
    );
    const prompt = orchestratorDecisionPrompt({ input });

    for (const phrase of [
      "Done gate: satisfied (basis: reviewer_verify).",
      "Last rejected done: action 5 (reviewer_missing, verify_missing).",
      "A waiver ask_human wait answer is typed",
      'ask_human with {"type":"ask_human","question":"...","waiver":true}',
      "Freshness rule: lastChangeSequence",
      "explicit findings array",
      "allPassed true",
      "at least one passing runner-provenance check",
      "empty or invalid keys",
      "excluded writing keys",
      "verify_excluded_key",
      "Structural gate boundary",
      "Validator dispatch and real-surface observation remain prompt guidance",
      "excluded_verify_keys",
      "orchestrator_owner_waiver_answer_invalid",
      "A rejected done completed is not success",
      "remains authoritative for reporting actual evidence state after the bounded history clips earlier entries",
      "Action 4: ask_human (waiver): Ship?",
      'Owner waiver answer after action 4: question "Ship?" -> approve=true; reason "Owner accepts the risk."',
      "Done rejected after action 5: Rejected done completed: reviewer_missing, verify_missing; last change sequence 1.",
    ]) {
      expect(prompt, phrase).toContain(phrase);
    }
  });
});
