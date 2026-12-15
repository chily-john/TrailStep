import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { defineWorkflow, state, step } from "@trailstep/authoring";
import { runWorkflow } from "@trailstep/trailtest";
import { describe, expect, it } from "vitest";

import type {
  ArchitectureRef,
  ResolvedArchitectureContext,
} from "../../../../shared/architecture-context/architecture-context.js";
import { STORY_STATE_KEYS } from "../../../shared/story/story-state.js";
import {
  buildDeterministicContextPreflightBrief,
  deterministicContextPreflightStep,
} from "./step.js";

describe("buildDeterministicContextPreflightBrief", () => {
  it("extracts bounded deterministic context without blocking on missing context", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-context-preflight-"));
    await mkdir(join(cwd, "packages", "create-flows"), { recursive: true });
    await writeFile(
      join(cwd, "packages", "create-flows", "package.json"),
      JSON.stringify({ name: "@trailstep/create-flows" }),
      "utf8",
    );

    const brief = await buildDeterministicContextPreflightBrief({
      cwd,
      currentStory: {
        path: join(cwd, "docs", "story.md"),
        content: [
          "## Story 001: Deterministic preflight",
          "",
          "Touch `ContextPreflightStep` in packages/create-flows/src/feature-implementation/story-isolation-preflight/step.ts.",
          "",
          "## Acceptance Criteria",
          "- Preflight produces likely files and validation hints.",
          "",
          "## Validation Commands",
          "- pnpm --filter @trailstep/create-flows test",
        ].join("\n"),
      },
      implementationContext: "Use package-local checks only.",
    });

    expect(brief.blocked).toBe(false);
    expect(brief.relevantFiles).toContain("docs/story.md");
    expect(brief.relevantFiles).toContain(
      "packages/create-flows/src/feature-implementation/story-isolation-preflight/step.ts",
    );
    expect(brief.packageHints).toContain("@trailstep/create-flows");
    expect(brief.symbols).toContain("ContextPreflightStep");
    expect(brief.recommendedValidationCommands).toContain(
      "pnpm --filter @trailstep/create-flows test",
    );
    expect(brief.summary).toContain("Use package-local checks only.");
  });

  it("does not recommend broad package-manager fallbacks when package hints are absent", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-context-preflight-no-hints-"));
    const brief = await buildDeterministicContextPreflightBrief({
      cwd,
      currentStory: {
        path: join(cwd, "story.md"),
        content: [
          "## Story 002: No package layout",
          "",
          "## Acceptance Criteria",
          "- Keep the story validation focused.",
        ].join("\n"),
      },
    });

    expect(brief.packageHints).toEqual([]);
    expect(brief.recommendedValidationCommands).not.toContain("pnpm test");
    expect(brief.recommendedValidationCommands).not.toContain("pnpm typecheck");
    expect(brief.recommendedValidationCommands).not.toContain("pnpm lint");
  });

  it("recommends only explicit runnable command items and ignores prose mentions", async () => {
    const cwd = await mkdtemp(join(tmpdir(), "trailstep-context-preflight-commands-"));
    const brief = await buildDeterministicContextPreflightBrief({
      cwd,
      currentStory: {
        path: join(cwd, "story.md"),
        content: [
          "## Story 003: Prose and focused command",
          "",
          "## Acceptance Criteria",
          "- Build the widget node exporter.",
          "- pnpm test",
          "",
          "## Validation Commands",
          "- `node -e \"console.log('focused ok')\"`",
          "",
          "```sh",
          "pnpm --filter @trailstep/create-flows test -- widget.test.ts",
          "```",
        ].join("\n"),
      },
    });

    expect(brief.recommendedValidationCommands).toContain("node -e \"console.log('focused ok')\"");
    expect(brief.recommendedValidationCommands).toContain(
      "pnpm --filter @trailstep/create-flows test -- widget.test.ts",
    );
    expect(brief.recommendedValidationCommands).not.toContain("Build the widget node exporter.");
    expect(brief.recommendedValidationCommands).not.toContain("pnpm test");
  });
});

/** The ruling the red-test prompt renders and the preflight hands off to. */
const RED_TEST_REF: ArchitectureRef = "charter#determinism-and-durability-expectations";

async function runPreflightHandOff(seed: {
  readonly context: ResolvedArchitectureContext;
  readonly recordedRefs: readonly ArchitectureRef[];
}) {
  const cwd = await mkdtemp(join(tmpdir(), "trailstep-preflight-architecture-"));
  const seedStep = step({ id: "seed-story-loop-architecture-state" }).do(async () => {
    await state.set(STORY_STATE_KEYS.architectureContext, seed.context);
    await state.set(STORY_STATE_KEYS.architectureRefs, seed.recordedRefs);
    return deterministicContextPreflightStep({
      currentStory: {
        path: join(cwd, "story-001.md"),
        content: "# Story 001\n\n## Acceptance Criteria\n- Exports widgets.",
      },
    });
  });
  const workflow = defineWorkflow({
    id: "preflight-architecture-hand-off-test",
    inputShape: {},
    outputShape: {},
    start() {
      return seedStep({});
    },
  });

  return runWorkflow({
    workflow,
    input: {},
    runName: "preflight-architecture-hand-off-run",
    cwd,
  });
}

describe("deterministicContextPreflightStep architecture hand-off", () => {
  it("fails the story loop with a typed architecture_context_incomplete instead of a prompt render throw", async () => {
    const result = await runPreflightHandOff({
      // The loader recorded the red-test ruling, but the persisted context lost
      // it, so the hand-off must fail closed before rendering the prompt.
      context: {
        refs: [
          {
            ref: "charter#named-replaceable-boundaries",
            heading: "Named replaceable boundaries",
            sourcePath: "charter.md",
            content: "Provider flags stay out of workflow definitions.",
          },
        ],
      },
      recordedRefs: ["charter#named-replaceable-boundaries", RED_TEST_REF],
    });

    expect(result.status).toBe("failure");
    if (result.status !== "failure") {
      return;
    }
    expect(result.failure.code).toBe("architecture_context_incomplete");
    expect(result.failure.message).toContain(RED_TEST_REF);
    expect(
      result.events.some(
        (event) => event.stepId === "write-red-tests" && event.type === "step.started",
      ),
    ).toBe(false);
  });
});
