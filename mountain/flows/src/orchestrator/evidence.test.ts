import { beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => {
  const store = new Map<string, unknown>();
  let setCalls = 0;
  const globalState = {
    get: async <T>(key: string): Promise<T | undefined> => store.get(key) as T | undefined,
    set: async (key: string, value: unknown): Promise<void> => {
      setCalls += 1;
      store.set(key, value);
    },
  };
  return {
    store,
    globalState,
    getSetCalls: () => setCalls,
    resetSetCalls: () => {
      setCalls = 0;
    },
  };
});

vi.mock("@trailstep/authoring", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@trailstep/authoring")>();
  return { ...actual, globalState: fake.globalState };
});

import { createWaiverEvidenceEntry } from "./action-validation.js";
import { createGateRejectionEvidenceEntry } from "./cell-mapping.js";
import {
  appendOrchestratorEvidence,
  buildOrchestratorEvidenceSummary,
  EMPTY_ORCHESTRATOR_EVIDENCE,
  evaluateOrchestratorDoneGate,
  evidenceEntryKey,
  ORCHESTRATOR_EVIDENCE_SCHEMA_VERSION,
  ORCHESTRATOR_EVIDENCE_STATE_KEY,
  ORCHESTRATOR_GATE_REASONS,
  type OrchestratorDispatchEvidenceEntry,
  type OrchestratorEvidenceCellResult,
  type OrchestratorEvidenceEntry,
  type OrchestratorEvidenceStore,
  type OrchestratorVerifyEvidenceEntry,
  readOrchestratorEvidence,
  recordOrchestratorEvidence,
} from "./evidence.js";
import { createVerifyEvidenceEntry } from "./verification-step.js";

beforeEach(() => {
  fake.store.clear();
  fake.resetSetCalls();
});

function cellResult(
  overrides: Partial<OrchestratorEvidenceCellResult> = {},
): OrchestratorEvidenceCellResult {
  return {
    taskId: "task-1",
    profile: "reviewer",
    branchId: "branch-1",
    outcome: "completed",
    outputStatus: "completed",
    findings: [],
    checks: [],
    changedFiles: [],
    ...overrides,
  };
}

function dispatchEntry(
  actionSequence: number,
  results: readonly OrchestratorEvidenceCellResult[],
  dispatchSequence = 1,
): OrchestratorDispatchEvidenceEntry {
  return {
    kind: "dispatch_result",
    actionSequence,
    dispatchRound: dispatchSequence,
    cells: results,
  };
}

function verifyEntry(
  actionSequence: number,
  overrides: Partial<OrchestratorVerifyEvidenceEntry> = {},
): OrchestratorVerifyEvidenceEntry {
  return {
    kind: "verify",
    actionSequence,
    keys: ["fullGate"],
    checks: [{ command: "pnpm verify", passed: true, provenance: "runner" }],
    allPassed: true,
    ...overrides,
  };
}

function storeWith(entries: readonly OrchestratorEvidenceEntry[]): OrchestratorEvidenceStore {
  return { schemaVersion: ORCHESTRATOR_EVIDENCE_SCHEMA_VERSION, entries };
}

const passingReviewer = dispatchEntry(2, [cellResult()]);
const passingVerify = verifyEntry(3);

describe("orchestrator evidence store", () => {
  it("appends idempotently by action/dispatch key and keeps the first entry", async () => {
    const first = dispatchEntry(1, [cellResult({ taskId: "first" })], 1);
    const duplicate = dispatchEntry(1, [cellResult({ taskId: "second" })], 1);
    const verifyFirst = verifyEntry(2);
    const verifyDuplicate = verifyEntry(2, { allPassed: false });

    expect(evidenceEntryKey(first)).toBe("dispatch_result:1:1");
    expect(evidenceEntryKey(verifyFirst)).toBe("verify:2");

    const appended = appendOrchestratorEvidence(EMPTY_ORCHESTRATOR_EVIDENCE, [
      first,
      duplicate,
      verifyFirst,
      verifyDuplicate,
    ]);
    expect(appended.entries).toEqual([first, verifyFirst]);
    expect(appendOrchestratorEvidence(appended, [duplicate])).toBe(appended);

    const recorded = await recordOrchestratorEvidence(first);
    expect(recorded.entries).toEqual([first]);
    expect(fake.getSetCalls()).toBe(1);
    const replayed = await recordOrchestratorEvidence(duplicate);
    expect(replayed.entries).toEqual([first]);
    expect(fake.getSetCalls()).toBe(1);
    expect(await readOrchestratorEvidence()).toEqual(recorded);
  });

  it("fails closed to empty for absent, unsupported or corrupt persisted stores", async () => {
    expect(await readOrchestratorEvidence()).toEqual(EMPTY_ORCHESTRATOR_EVIDENCE);
    for (const corrupt of [
      "not-an-object",
      { schemaVersion: 2, entries: [] },
      { schemaVersion: 1, entries: "not-an-array" },
      { schemaVersion: 1, entries: [{ kind: "verify" }] },
      {
        schemaVersion: 1,
        entries: [
          {
            kind: "dispatch_result",
            actionSequence: 1,
            dispatchRound: 1,
            cells: [{ taskId: "missing-fields" }],
          },
        ],
      },
    ]) {
      fake.store.set(ORCHESTRATOR_EVIDENCE_STATE_KEY, corrupt);
      expect(await readOrchestratorEvidence()).toEqual(EMPTY_ORCHESTRATOR_EVIDENCE);
    }
    const gate = evaluateOrchestratorDoneGate(await readOrchestratorEvidence(), 5);
    expect(gate.satisfied).toBe(false);
    expect(gate.reasons).toEqual(["reviewer_missing", "verify_missing"]);

    const fresh = await recordOrchestratorEvidence(verifyEntry(1));
    expect(fresh.entries).toHaveLength(1);
    expect(await readOrchestratorEvidence()).toEqual(fresh);
  });

  it("fails closed to empty for malformed nested dispatch and verify fields", async () => {
    const reviewerCell = {
      taskId: "task-1",
      profile: "reviewer",
      branchId: "branch-1",
      outcome: "completed",
      outputStatus: "completed",
      findings: [],
      checks: [],
      changedFiles: [],
    };
    const validDispatch = {
      kind: "dispatch_result",
      actionSequence: 1,
      dispatchRound: 1,
      cells: [reviewerCell],
    };
    const validVerify = {
      kind: "verify",
      actionSequence: 2,
      keys: ["fullGate"],
      checks: [{ command: "pnpm verify", passed: true, provenance: "runner" }],
      allPassed: true,
    };
    const malformedStores: readonly unknown[] = [
      {
        schemaVersion: 1,
        entries: [
          {
            ...validDispatch,
            cells: [{ ...reviewerCell, findings: "corrupt-not-an-array" }],
          },
          validVerify,
        ],
      },
      {
        schemaVersion: 1,
        entries: [
          { ...validDispatch, cells: [{ ...reviewerCell, findings: ["not-a-finding", 42] }] },
          validVerify,
        ],
      },
      {
        schemaVersion: 1,
        entries: [
          {
            ...validDispatch,
            cells: [
              { ...reviewerCell, findings: [{ severity: "advisory", summary: "ok", extra: 1 }] },
            ],
          },
          validVerify,
        ],
      },
      {
        schemaVersion: 1,
        entries: [
          {
            ...validDispatch,
            cells: [{ ...reviewerCell, findings: [{ severity: "critical", summary: "bad" }] }],
          },
          validVerify,
        ],
      },
      {
        schemaVersion: 1,
        entries: [
          { ...validDispatch, cells: [{ ...reviewerCell, checks: "corrupt-not-an-array" }] },
          validVerify,
        ],
      },
      {
        schemaVersion: 1,
        entries: [
          {
            ...validDispatch,
            cells: [
              {
                ...reviewerCell,
                checks: [{ command: "pnpm lint", passed: true, provenance: "other" }],
              },
            ],
          },
          validVerify,
        ],
      },
      {
        schemaVersion: 1,
        entries: [
          { ...validDispatch, cells: [{ ...reviewerCell, outputStatus: "unknown" }] },
          validVerify,
        ],
      },
      {
        schemaVersion: 1,
        entries: [
          { ...validDispatch, actionSequence: 2 },
          {
            ...validVerify,
            checks: [{ passed: true, provenance: "runner" }],
          },
        ],
      },
      {
        schemaVersion: 1,
        entries: [
          { ...validDispatch, actionSequence: 2 },
          {
            ...validVerify,
            checks: [{ command: "pnpm verify", passed: "yes", provenance: "runner" }],
          },
        ],
      },
      {
        schemaVersion: 1,
        entries: [
          { ...validDispatch, actionSequence: 2 },
          {
            ...validVerify,
            checks: [{ command: "pnpm verify", passed: true, provenance: "other" }],
          },
        ],
      },
      {
        schemaVersion: 1,
        entries: [
          { ...validDispatch, actionSequence: 2 },
          { ...validVerify, keys: [42] },
        ],
      },
      {
        schemaVersion: 1,
        entries: [
          { ...validDispatch, actionSequence: 2 },
          { ...validVerify, keys: ["  "] },
        ],
      },
      {
        schemaVersion: 1,
        entries: [
          { ...validDispatch, actionSequence: 2 },
          { ...validVerify, allPassed: "yes" },
        ],
      },
      {
        schemaVersion: 1,
        entries: [
          { ...validDispatch, actionSequence: 2 },
          { ...validVerify, cwd: 42 },
        ],
      },
      {
        schemaVersion: 1,
        entries: [
          { kind: "waiver", actionSequence: 1, question: "q", approve: "yes", reason: "r" },
        ],
      },
      {
        schemaVersion: 1,
        entries: [
          {
            kind: "gate_rejection",
            actionSequence: 1,
            reasons: ["not_a_gate_reason"],
            lastChangeSequence: 0,
            summary: "Rejected.",
          },
        ],
      },
      {
        schemaVersion: 1,
        entries: [
          {
            kind: "gate_rejection",
            actionSequence: 1,
            reasons: ["verify_missing"],
            lastChangeSequence: "zero",
            summary: "Rejected.",
          },
        ],
      },
    ];

    for (const corrupt of malformedStores) {
      fake.store.set(ORCHESTRATOR_EVIDENCE_STATE_KEY, corrupt);
      expect(await readOrchestratorEvidence()).toEqual(EMPTY_ORCHESTRATOR_EVIDENCE);
      const gate = evaluateOrchestratorDoneGate(await readOrchestratorEvidence(), 3);
      expect(gate.satisfied).toBe(false);
      expect(gate.basis).toBeNull();
    }

    const hostileStore = {
      schemaVersion: 1,
      get entries(): never {
        throw new Error("corrupt getter");
      },
    };
    fake.store.set(ORCHESTRATOR_EVIDENCE_STATE_KEY, hostileStore);
    expect(await readOrchestratorEvidence()).toEqual(EMPTY_ORCHESTRATOR_EVIDENCE);
  });

  it("does not treat malformed findings or checks as passing evidence even when evaluated directly", () => {
    const malformedFindings = storeWith([
      dispatchEntry(1, [cellResult({ findings: "corrupt-not-an-array" as never })]),
      passingVerify,
    ]);
    const findingsVerdict = evaluateOrchestratorDoneGate(malformedFindings, 4);
    expect(findingsVerdict.satisfied).toBe(false);
    expect(findingsVerdict.reasons).toContain("reviewer_findings_missing");

    const malformedChecks = storeWith([
      passingReviewer,
      {
        ...passingVerify,
        checks: [{ passed: true, provenance: "runner" }],
      } as unknown as OrchestratorVerifyEvidenceEntry,
    ]);
    const checksVerdict = evaluateOrchestratorDoneGate(malformedChecks, 4);
    expect(checksVerdict.satisfied).toBe(false);
    expect(checksVerdict.reasons).toContain("verify_not_passed");
    expect(checksVerdict.reasons).toContain("verify_no_runner_check");
  });

  it("accepts a valid persisted store with all entry kinds and nested findings and checks", async () => {
    fake.store.set(ORCHESTRATOR_EVIDENCE_STATE_KEY, {
      schemaVersion: 1,
      entries: [
        dispatchEntry(1, [
          cellResult({
            profile: "implementer",
            changedFiles: ["src/a.ts"],
            findings: undefined,
            checks: undefined,
          }),
        ]),
        dispatchEntry(2, [
          cellResult({
            findings: [
              {
                severity: "advisory",
                summary: "Consider naming",
                file: "src/a.ts",
                requiredFix: "Rename helper",
              },
            ],
            checks: [
              {
                command: "pnpm lint",
                passed: true,
                provenance: "cell",
                outputExcerpt: "ok",
              },
            ],
          }),
        ]),
        verifyEntry(3),
        {
          kind: "waiver",
          actionSequence: 4,
          question: "Ship without verification?",
          approve: false,
          reason: "Run the gate first.",
        },
        {
          kind: "gate_rejection",
          actionSequence: 5,
          reasons: ["verify_missing"],
          lastChangeSequence: 2,
          summary: "Rejected done completed: verify_missing; last change sequence 2.",
        },
      ],
    });
    const persisted = await readOrchestratorEvidence();
    expect(persisted.entries).toHaveLength(5);
    expect(persisted.entries.every((entry) => entry.kind !== "dispatch_result")).toBe(false);
  });

  it("bounds constructors at write time and computes a deterministic gate-rejection summary", () => {
    const verify = createVerifyEvidenceEntry({
      actionSequence: 2,
      keys: ["edit", " edit ", "focusedTests", "fullGate", "realSurface", "generatedSync"],
      cwd: "x".repeat(2000),
      allPassed: false,
      checks: [
        {
          command: "c".repeat(600),
          passed: false,
          provenance: "runner",
          outputExcerpt: "e".repeat(2000),
        },
      ],
    });
    expect(verify.keys).toEqual(["edit", "edit", "focusedTests", "fullGate", "realSurface"]);
    expect(verify.cwd?.length).toBe(500);
    expect(verify.checks[0]?.command.length).toBe(500);
    expect(verify.checks[0]?.outputExcerpt?.length).toBe(1000);

    const waiver = createWaiverEvidenceEntry({
      actionSequence: 3,
      question: "q".repeat(3000),
      approve: true,
      reason: "r".repeat(3000),
    });
    expect(waiver.question.length).toBeLessThan(2100);
    expect(waiver.reason.length).toBeLessThan(2100);

    const verdict = evaluateOrchestratorDoneGate(storeWith([passingReviewer]), 4);
    const first = createGateRejectionEvidenceEntry(4, verdict);
    const second = createGateRejectionEvidenceEntry(4, verdict);
    expect(first).toEqual(second);
    expect(first.summary).toBe("Rejected done completed: verify_missing; last change sequence 0.");
    expect(first.entry.summary).toBe(first.summary);
    expect(first.entry.reasons).toEqual(["verify_missing"]);
    expect(first.entry.actionSequence).toBe(4);
  });
});

describe("orchestrator evidence summary and gate evaluation", () => {
  it("applies the strict action-sequence cutoff and keeps summary.gate aligned with the gate verdict", () => {
    const store = storeWith([
      dispatchEntry(1, [
        cellResult({ profile: "implementer", changedFiles: ["src/a.ts"], findings: undefined }),
      ]),
      passingReviewer,
      passingVerify,
    ]);
    const beforeReviewer = buildOrchestratorEvidenceSummary(store, { beforeActionSequence: 2 });
    expect(beforeReviewer.evidenceCount).toBe(1);
    expect(beforeReviewer.lastChangeSequence).toBe(1);
    expect(beforeReviewer.reviewer.status).toBe("missing");
    expect(beforeReviewer.verify.status).toBe("missing");

    const profileImplementer = buildOrchestratorEvidenceSummary(store, {
      beforeActionSequence: 3,
    });
    expect(profileImplementer.evidenceCount).toBe(2);
    expect(profileImplementer.lastChangeSequence).toBe(1);
    expect(profileImplementer.reviewer.status).toBe("passed");
    expect(profileImplementer.verify.status).toBe("missing");

    const all = buildOrchestratorEvidenceSummary(store);
    expect(all.evidenceCount).toBe(3);
    expect(all.reviewer.status).toBe("passed");
    expect(all.verify.status).toBe("passed");
    expect(all.gate).toEqual({ satisfied: true, basis: "reviewer_verify", reasons: [] });

    for (const cutoff of [1, 2, 3, 4]) {
      const summary = buildOrchestratorEvidenceSummary(store, { beforeActionSequence: cutoff });
      const verdict = evaluateOrchestratorDoneGate(store, cutoff);
      expect(summary.gate.satisfied).toBe(verdict.satisfied);
      expect(summary.gate.basis).toBe(verdict.basis);
      expect(summary.gate.reasons).toEqual(verdict.reasons);
      expect(summary.lastChangeSequence).toBe(verdict.lastChangeSequence);
    }

    const sameActionStore = storeWith([
      dispatchEntry(1, [
        cellResult({ profile: "implementer", changedFiles: ["src/a.ts"], findings: undefined }),
        cellResult({ taskId: "review", profile: "reviewer" }),
      ]),
      { ...passingVerify, actionSequence: 1 },
    ]);
    const stale = evaluateOrchestratorDoneGate(sameActionStore, 2);
    expect(stale.satisfied).toBe(false);
    expect(stale.reasons).toEqual(["reviewer_missing", "verify_missing"]);
  });

  it("aggregates reviewer freshness, findings and blocking/advisory counts", () => {
    const incomplete = dispatchEntry(2, [
      cellResult({ outcome: "blocked", outputStatus: "blocked", findings: undefined }),
    ]);
    const incompleteSummary = buildOrchestratorEvidenceSummary(storeWith([incomplete]));
    expect(incompleteSummary.reviewer.status).toBe("incomplete");
    expect(incompleteSummary.reviewer.freshCount).toBe(1);
    expect(incompleteSummary.gate.reasons).toEqual([
      "reviewer_incomplete",
      "reviewer_findings_missing",
      "verify_missing",
    ]);

    const findingsMissing = dispatchEntry(1, [cellResult({ findings: undefined })]);
    expect(buildOrchestratorEvidenceSummary(storeWith([findingsMissing])).gate.reasons).toEqual([
      "reviewer_findings_missing",
      "verify_missing",
    ]);

    const blocking = dispatchEntry(1, [
      cellResult({
        findings: [
          { severity: "blocking", summary: "Broken test" },
          { severity: "advisory", summary: "Naming" },
        ],
      }),
    ]);
    const blockingSummary = buildOrchestratorEvidenceSummary(storeWith([blocking]));
    expect(blockingSummary.reviewer).toMatchObject({
      status: "blocking_findings",
      blockingFindings: 1,
      advisoryFindings: 1,
      freshCount: 1,
    });
    expect(blockingSummary.gate.reasons).toEqual(["reviewer_blocking_findings", "verify_missing"]);

    const advisory = dispatchEntry(1, [
      cellResult({ findings: [{ severity: "advisory", summary: "Naming" }] }),
    ]);
    const advisoryPass = buildOrchestratorEvidenceSummary(storeWith([advisory, passingVerify]));
    expect(advisoryPass.gate).toEqual({
      satisfied: true,
      basis: "reviewer_verify",
      reasons: [],
    });
    expect(advisoryPass.reviewer.blockingFindings).toBe(0);
    expect(advisoryPass.reviewer.advisoryFindings).toBe(1);

    const staleAfterChange = buildOrchestratorEvidenceSummary(
      storeWith([
        passingReviewer,
        passingVerify,
        dispatchEntry(3, [
          cellResult({ profile: "validator", findings: undefined, changedFiles: ["src/b.ts"] }),
        ]),
      ]),
    );
    expect(staleAfterChange.lastChangeSequence).toBe(3);
    expect(staleAfterChange.reviewer.status).toBe("missing");
    expect(staleAfterChange.verify.status).toBe("missing");
    expect(staleAfterChange.gate.reasons).toEqual(["reviewer_missing", "verify_missing"]);
  });

  it("keeps legacy persisted verify entries with excluded keys and fails the gate with verify_excluded_key", async () => {
    fake.store.set(ORCHESTRATOR_EVIDENCE_STATE_KEY, {
      schemaVersion: 1,
      entries: [passingReviewer, verifyEntry(3, { keys: ["generatedSync"], allPassed: true })],
    });
    const persisted = await readOrchestratorEvidence();
    expect(persisted.entries).toHaveLength(2);
    const summary = buildOrchestratorEvidenceSummary(persisted);
    expect(summary.verify.status).toBe("excluded_key");
    expect(summary.gate).toEqual({
      satisfied: false,
      basis: null,
      reasons: ["verify_excluded_key"],
    });
  });

  it("aggregates verify precedence and all applicable reasons in order", () => {
    expect(ORCHESTRATOR_GATE_REASONS.indexOf("verify_excluded_key")).toBe(
      ORCHESTRATOR_GATE_REASONS.indexOf("verify_empty_keys") + 1,
    );
    expect(ORCHESTRATOR_GATE_REASONS.indexOf("verify_not_passed")).toBe(
      ORCHESTRATOR_GATE_REASONS.indexOf("verify_excluded_key") + 1,
    );
    expect(ORCHESTRATOR_GATE_REASONS.indexOf("verify_no_runner_check")).toBe(
      ORCHESTRATOR_GATE_REASONS.indexOf("verify_not_passed") + 1,
    );
    const withReviewer = (verify: OrchestratorEvidenceEntry) =>
      buildOrchestratorEvidenceSummary(storeWith([passingReviewer, verify]));

    const emptyKeys = withReviewer(verifyEntry(2, { keys: [] }));
    expect(emptyKeys.verify.status).toBe("empty_keys");
    expect(emptyKeys.gate.reasons).toEqual(["verify_empty_keys"]);

    const excluded = withReviewer(verifyEntry(2, { keys: ["generatedSync"] }));
    expect(excluded.verify.status).toBe("excluded_key");
    expect(excluded.gate).toEqual({
      satisfied: false,
      basis: null,
      reasons: ["verify_excluded_key"],
    });

    const emptyAndExcluded = withReviewer(verifyEntry(2, { keys: ["  ", "generatedSync"] }));
    expect(emptyAndExcluded.verify.status).toBe("empty_keys");
    expect(emptyAndExcluded.gate.reasons).toEqual(["verify_empty_keys", "verify_excluded_key"]);

    const excludedAndFailed = withReviewer(
      verifyEntry(2, { keys: ["generatedSync"], allPassed: false, checks: [] }),
    );
    expect(excludedAndFailed.verify.status).toBe("excluded_key");
    expect(excludedAndFailed.gate.reasons).toEqual([
      "verify_excluded_key",
      "verify_not_passed",
      "verify_no_runner_check",
    ]);

    const blankKey = withReviewer(verifyEntry(2, { keys: ["  "] }));
    expect(blankKey.verify.status).toBe("empty_keys");

    const allReasons = withReviewer(verifyEntry(2, { keys: [], allPassed: false, checks: [] }));
    expect(allReasons.verify.status).toBe("empty_keys");
    expect(allReasons.gate.reasons).toEqual([
      "verify_empty_keys",
      "verify_not_passed",
      "verify_no_runner_check",
    ]);

    const notPassed = withReviewer(verifyEntry(2, { allPassed: false }));
    expect(notPassed.verify.status).toBe("not_passed");
    expect(notPassed.gate.reasons).toEqual(["verify_not_passed"]);

    const cellOnly = withReviewer(
      verifyEntry(2, {
        checks: [{ command: "pnpm verify", passed: true, provenance: "cell" }],
      }),
    );
    expect(cellOnly.verify.status).toBe("no_runner_check");
    expect(cellOnly.gate.reasons).toEqual(["verify_no_runner_check"]);

    const zeroChecks = withReviewer(verifyEntry(2, { checks: [] }));
    expect(zeroChecks.verify.status).toBe("no_runner_check");
    expect(zeroChecks.verify.latestAllPassed).toBe(true);

    const twoEntries = buildOrchestratorEvidenceSummary(
      storeWith([passingReviewer, verifyEntry(2), verifyEntry(3, { allPassed: false })]),
    );
    expect(twoEntries.verify.freshCount).toBe(2);
    expect(twoEntries.verify.status).toBe("not_passed");
    expect(twoEntries.verify.latestAllPassed).toBe(false);
    expect(twoEntries.verify.actionSequences).toEqual([2, 3]);
  });

  it("aggregates waivers with latest-sequence governance, staleness and malformed reasons", () => {
    const denied = createWaiverEvidenceEntry({
      actionSequence: 2,
      question: "Ship without verification?",
      approve: false,
      reason: "Run the gate first.",
    });
    const deniedSummary = buildOrchestratorEvidenceSummary(storeWith([denied]));
    expect(deniedSummary.waiver).toMatchObject({
      status: "denied",
      actionSequence: 2,
      approve: false,
    });
    expect(deniedSummary.gate.reasons).toEqual([
      "reviewer_missing",
      "verify_missing",
      "waiver_denied",
    ]);

    const granted = createWaiverEvidenceEntry({
      actionSequence: 3,
      question: "Ship without verification?",
      approve: true,
      reason: "Owner accepts the risk.",
    });
    const grantedSummary = buildOrchestratorEvidenceSummary(storeWith([denied, granted]));
    expect(grantedSummary.waiver.status).toBe("granted");
    expect(grantedSummary.gate).toEqual({ satisfied: true, basis: "waiver", reasons: [] });

    const malformed = createWaiverEvidenceEntry({
      actionSequence: 2,
      question: "Ship?",
      approve: true,
      reason: "   ",
    });
    const malformedSummary = buildOrchestratorEvidenceSummary(storeWith([malformed]));
    expect(malformedSummary.waiver.status).toBe("invalid");
    expect(malformedSummary.gate.reasons).toContain("waiver_invalid");

    const grantedThenDenied = buildOrchestratorEvidenceSummary(
      storeWith([
        granted,
        createWaiverEvidenceEntry({
          actionSequence: 4,
          question: "q",
          approve: false,
          reason: "No.",
        }),
      ]),
    );
    expect(grantedThenDenied.waiver.status).toBe("denied");

    const staleWaiver = buildOrchestratorEvidenceSummary(
      storeWith([
        granted,
        dispatchEntry(4, [
          cellResult({ profile: "implementer", changedFiles: ["src/c.ts"], findings: undefined }),
        ]),
      ]),
    );
    expect(staleWaiver.lastChangeSequence).toBe(4);
    expect(staleWaiver.waiver.status).toBe("missing");
    expect(staleWaiver.gate.reasons).toEqual(["reviewer_missing", "verify_missing"]);
  });

  it("reports the latest gate rejection and bounded summary fields", () => {
    const firstVerdict = evaluateOrchestratorDoneGate(storeWith([passingReviewer]), 3);
    const firstRejection = createGateRejectionEvidenceEntry(3, firstVerdict);
    const secondVerdict = evaluateOrchestratorDoneGate(storeWith([passingReviewer]), 5);
    const secondRejection = createGateRejectionEvidenceEntry(5, secondVerdict);
    const summary = buildOrchestratorEvidenceSummary(
      storeWith([passingReviewer, firstRejection.entry, secondRejection.entry]),
    );
    expect(summary.lastGateRejection).toEqual({
      actionSequence: 5,
      reasons: ["verify_missing"],
    });
    expect(summary.gate.satisfied).toBe(false);
  });
});

describe("orchestrator done gate aggregation edge cases", () => {
  it("rejects reviewer-only and verify-only evidence", () => {
    expect(buildOrchestratorEvidenceSummary(storeWith([passingReviewer])).gate).toEqual({
      satisfied: false,
      basis: null,
      reasons: ["verify_missing"],
    });
    expect(buildOrchestratorEvidenceSummary(storeWith([passingVerify])).gate).toEqual({
      satisfied: false,
      basis: null,
      reasons: ["reviewer_missing"],
    });
  });

  it("keeps rejecting after a fresh blocking reviewer even when a later fresh file reviewer is clean", () => {
    const summary = buildOrchestratorEvidenceSummary(
      storeWith([
        dispatchEntry(1, [
          cellResult({ profile: "implementer", changedFiles: ["src/a.ts"], findings: undefined }),
        ]),
        dispatchEntry(2, [
          cellResult({
            taskId: "review-1",
            findings: [{ severity: "blocking", summary: "Broken behavior" }],
          }),
        ]),
        passingVerify,
        dispatchEntry(4, [
          cellResult({
            taskId: "review-2",
            findings: [{ severity: "advisory", summary: "Naming" }],
          }),
        ]),
      ]),
    );
    expect(summary.reviewer.status).toBe("blocking_findings");
    expect(summary.reviewer.freshCount).toBe(2);
    expect(summary.gate).toEqual({
      satisfied: false,
      basis: null,
      reasons: ["reviewer_blocking_findings"],
    });
  });

  it("rejects when any fresh verify entry failed even beside a later passing verify", () => {
    const failingThenPassing = buildOrchestratorEvidenceSummary(
      storeWith([passingReviewer, verifyEntry(3, { allPassed: false }), verifyEntry(4)]),
    );
    expect(failingThenPassing.verify.status).toBe("not_passed");
    expect(failingThenPassing.verify.latestAllPassed).toBe(true);
    expect(failingThenPassing.gate).toEqual({
      satisfied: false,
      basis: null,
      reasons: ["verify_not_passed"],
    });

    const passingThenFailing = buildOrchestratorEvidenceSummary(
      storeWith([passingReviewer, passingVerify, verifyEntry(4, { allPassed: false })]),
    );
    expect(passingThenFailing.verify.status).toBe("not_passed");
    expect(passingThenFailing.verify.latestAllPassed).toBe(false);
    expect(passingThenFailing.gate.reasons).toEqual(["verify_not_passed"]);
  });

  it("rejects a round where one of two reviewer tasks is blocking or missing explicit findings", () => {
    const blockingAndClean = buildOrchestratorEvidenceSummary(
      storeWith([
        dispatchEntry(1, [
          cellResult({
            taskId: "review-blocking",
            findings: [{ severity: "blocking", summary: "Broken" }],
          }),
          cellResult({ taskId: "review-clean", findings: [] }),
        ]),
        passingVerify,
      ]),
    );
    expect(blockingAndClean.reviewer.status).toBe("blocking_findings");
    expect(blockingAndClean.gate.reasons).toEqual(["reviewer_blocking_findings"]);

    const missingAndBlocking = buildOrchestratorEvidenceSummary(
      storeWith([
        dispatchEntry(1, [
          cellResult({
            taskId: "review-blocking",
            findings: [{ severity: "blocking", summary: "Broken" }],
          }),
          cellResult({ taskId: "review-missing", findings: undefined }),
        ]),
        passingVerify,
      ]),
    );
    expect(missingAndBlocking.reviewer.status).toBe("findings_missing");
    expect(missingAndBlocking.gate.reasons).toEqual([
      "reviewer_findings_missing",
      "reviewer_blocking_findings",
    ]);
  });

  it("passes after a later change is reviewed cleanly and verified again", () => {
    const summary = buildOrchestratorEvidenceSummary(
      storeWith([
        dispatchEntry(1, [
          cellResult({ profile: "implementer", changedFiles: ["src/a.ts"], findings: undefined }),
        ]),
        dispatchEntry(2, [
          cellResult({ findings: [{ severity: "blocking", summary: "Broken behavior" }] }),
        ]),
        verifyEntry(3, { allPassed: false }),
        dispatchEntry(4, [
          cellResult({ profile: "implementer", changedFiles: ["src/b.ts"], findings: undefined }),
        ]),
        dispatchEntry(5, [cellResult({ findings: [] })]),
        verifyEntry(6),
      ]),
    );
    expect(summary.lastChangeSequence).toBe(4);
    expect(summary.reviewer.status).toBe("passed");
    expect(summary.verify.status).toBe("passed");
    expect(summary.gate).toEqual({
      satisfied: true,
      basis: "reviewer_verify",
      reasons: [],
    });
  });

  it("passes a fresh granted waiver after a change and rejects a denied one", () => {
    const granted = buildOrchestratorEvidenceSummary(
      storeWith([
        dispatchEntry(1, [
          cellResult({ profile: "implementer", changedFiles: ["src/a.ts"], findings: undefined }),
        ]),
        createWaiverEvidenceEntry({
          actionSequence: 2,
          question: "Ship?",
          approve: true,
          reason: "Owner accepts the risk.",
        }),
      ]),
    );
    expect(granted.waiver.status).toBe("granted");
    expect(granted.gate).toEqual({ satisfied: true, basis: "waiver", reasons: [] });

    const denied = buildOrchestratorEvidenceSummary(
      storeWith([
        dispatchEntry(1, [
          cellResult({ profile: "implementer", changedFiles: ["src/a.ts"], findings: undefined }),
        ]),
        createWaiverEvidenceEntry({
          actionSequence: 2,
          question: "Ship?",
          approve: false,
          reason: "Run verification first.",
        }),
      ]),
    );
    expect(denied.waiver.status).toBe("denied");
    expect(denied.gate.satisfied).toBe(false);
    expect(denied.gate.reasons).toEqual(["reviewer_missing", "verify_missing", "waiver_denied"]);
  });
});
