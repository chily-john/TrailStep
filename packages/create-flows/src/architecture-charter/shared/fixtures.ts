import type {
  ArchitectureDecisionProposal,
  ArchitectureProposal,
  ArchitectureRevisionResult,
} from "./schemas.js";

export function baseDecision(): ArchitectureDecisionProposal {
  return {
    id: "ARCH-001",
    title: "Keep durable state behind a task-store boundary",
    origin: "architect-derived",
    decision: "Introduce a task-store boundary that owns persistence.",
    rationale: "The product requires durable tasks without coupling consumers to storage.",
    rejectedAlternatives: [
      {
        alternative: "Write JSON files directly from the HTTP layer",
        reason: "It spreads durability and recovery policy across handlers.",
      },
    ],
    implementationConsequences: ["Handlers call the task-store interface."],
    migrationConsequences: [],
    evidence: ["README.md"],
    relatedGuarantees: ["A recorded task survives a process restart."],
  };
}

export function baseProposal(): ArchitectureProposal {
  return {
    charter: {
      purpose: "Help a small team keep a durable, observable task log.",
      nonGoals: ["Do not build a general-purpose project manager."],
      guarantees: ["A recorded task survives a process restart."],
      boundaries: [
        {
          name: "task-store",
          ownership: "Owns durable task records and their read/write contract.",
          dependencyImplications:
            "Consumers depend on the store's interface, not its storage engine.",
          relatedDecisionIds: ["ARCH-001"],
        },
      ],
      determinismAndDurability: ["Writes are durable before acknowledgement."],
      variationAxes: ["Storage engine replacement behind the task-store boundary."],
      relatedDecisionIds: ["ARCH-001"],
    },
    decisions: [baseDecision()],
    openQuestions: [],
  };
}

export function baseRevisionResult(): ArchitectureRevisionResult {
  return {
    proposal: baseProposal(),
    needsUserInput: false,
    blockingQuestionIds: [],
  };
}
