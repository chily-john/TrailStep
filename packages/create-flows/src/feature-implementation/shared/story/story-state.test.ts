import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { defineWorkflow, done, fail, state, step } from "@trailstep/authoring";
import { runWorkflow } from "@trailstep/trailtest";
import { describe, expect, it } from "vitest";

import type {
  ArchitectureRef,
  ResolvedArchitectureContext,
} from "../../../shared/architecture-context/architecture-context.js";
import { requireArchitectureContext, STORY_STATE_KEYS } from "./story-state.js";

interface SeedState {
  readonly context?: ResolvedArchitectureContext;
  readonly refs?: readonly ArchitectureRef[];
  readonly requiredRefs?: readonly ArchitectureRef[];
}

const context: ResolvedArchitectureContext = {
  refs: [
    {
      ref: "charter#critical-product-guarantees",
      heading: "Critical product guarantees",
      sourcePath: "charter.md",
      content: "Keep runs durable across process exits.",
    },
  ],
};

async function runRequireStep(seed: SeedState) {
  const cwd = await mkdtemp(join(tmpdir(), "trailstep-require-architecture-"));
  const requireStep = step({ id: "require-architecture-context" }).do(async () => {
    if (seed.context !== undefined) {
      await state.set(STORY_STATE_KEYS.architectureContext, seed.context);
    }
    if (seed.refs !== undefined) {
      await state.set(STORY_STATE_KEYS.architectureRefs, seed.refs);
    }

    const result = await requireArchitectureContext(
      "require-architecture-context",
      seed.requiredRefs ?? [],
    );
    if (!result.ok) {
      return fail(result.failure);
    }
    return done({ ok: true });
  });
  const workflow = defineWorkflow({
    id: "require-architecture-context-test",
    inputShape: {},
    outputShape: { ok: "boolean" },
    start() {
      return requireStep({});
    },
  });

  return runWorkflow({
    workflow,
    input: {},
    runName: "require-architecture-context-run",
    cwd,
  });
}

describe("requireArchitectureContext", () => {
  it("fails with a distinct state-missing code instead of telling the operator to re-run init", async () => {
    const result = await runRequireStep({});

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      return;
    }
    expect(result.failure.code).toBe("architecture_context_state_missing");
    expect(result.failure.message).toContain("load-architecture-context");
    expect(result.failure.message).toContain("fresh run");
    expect(result.failure.message).not.toContain("Run the architecture-charter (init) workflow");
  });

  it("returns the persisted context when it covers the step's declared refs", async () => {
    const result = await runRequireStep({
      context,
      refs: ["charter#critical-product-guarantees"],
      requiredRefs: ["charter#critical-product-guarantees"],
    });

    expect(result.status).toBe("success");
  });

  it("fails with architecture_context_incomplete and asks for a fresh run when the run predates the ref", async () => {
    const result = await runRequireStep({
      context,
      refs: ["charter#critical-product-guarantees"],
      requiredRefs: ["charter#named-replaceable-boundaries"],
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      return;
    }
    expect(result.failure.code).toBe("architecture_context_incomplete");
    expect(result.failure.message).toContain("charter#named-replaceable-boundaries");
    expect(result.failure.message).toContain("fresh run");
    expect(result.failure.message).not.toContain(
      "FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS_BY_STEP",
    );
  });

  it("points at the ref map when the loader recorded a ref the context lacks", async () => {
    const result = await runRequireStep({
      context,
      refs: ["charter#critical-product-guarantees", "charter#named-replaceable-boundaries"],
      requiredRefs: ["charter#named-replaceable-boundaries"],
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      return;
    }
    expect(result.failure.code).toBe("architecture_context_incomplete");
    expect(result.failure.message).toContain("charter#named-replaceable-boundaries");
    expect(result.failure.message).toContain("FEATURE_IMPLEMENTATION_ARCHITECTURE_REFS_BY_STEP");
    expect(result.failure.message).not.toContain("fresh run");
  });
});
