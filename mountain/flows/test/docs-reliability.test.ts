import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";
import { architectureCharterInput } from "../src/architecture-charter/shared/shared.js";
import type { PublishedArchitectureArtifactSet } from "../src/architecture-charter/steps/approval/publish.js";
import {
  PUBLISHED_ARCHITECTURE_DIRECTORY,
  planArchitecturePublication,
} from "../src/architecture-charter/steps/approval/publish.js";
import { INVENTORY_CACHE_PATH } from "../src/architecture-charter/steps/inventory/source.js";
import { architectureCharter, implementationLoop, projectReview, retro } from "../src/index.js";
import {
  IMPLEMENTATION_LOOP_LIMITS,
  IMPLEMENTATION_LOOP_TIERS,
  implementationLoopInput,
} from "../src/reviews/implementation-loop/schema.js";
import { projectReviewInput } from "../src/reviews/project-review/schema.js";
import { retroInput } from "../src/reviews/retro/schema.js";
import {
  MAX_STORY_REVIEW_ATTEMPTS,
  MAX_STORY_VALIDATION_ATTEMPTS,
  STORY_DOCTOR_VALIDATION_FAILURE_THRESHOLD,
} from "../src/shared/review-limits.js";

interface ProductionSourceFile {
  readonly path: string;
  readonly content: string;
}

async function productionSources(directory: string): Promise<ProductionSourceFile[]> {
  const entries = await readdir(directory, { withFileTypes: true });
  const nested = await Promise.all(
    entries.map(async (entry): Promise<ProductionSourceFile[]> => {
      const fullPath = join(directory, entry.name);
      if (entry.isDirectory()) {
        return productionSources(fullPath);
      }
      if (!entry.isFile() || !entry.name.endsWith(".ts") || entry.name.endsWith(".test.ts")) {
        return [];
      }
      return [{ path: fullPath, content: await readFile(fullPath, "utf8") }];
    }),
  );
  return nested.flat();
}

function architectureCharterReadmeSection(readme: string): string {
  const start = readme.indexOf("### `architectureCharter`");
  expect(start).toBeGreaterThanOrEqual(0);
  const nextSection = readme.indexOf("\n### `", start + 1);
  expect(nextSection).toBeGreaterThan(start);
  return readme.slice(start, nextSection);
}

describe("create-flows reliability documentation", () => {
  it("documents create-flows retry, resume, reset, and prompt hygiene behavior", async () => {
    const rootReadme = await readFile(new URL("../../../README.md", import.meta.url), "utf8");
    const packageReadme = await readFile(new URL("../README.md", import.meta.url), "utf8");

    expect(rootReadme).toContain("`@mountain/flows` currently publishes");

    const requiredPackagePatterns = [
      /durable|retry-aware|resumable/i,
      /story router/i,
      /blocked/i,
      /review retry/i,
      /validation retry/i,
      /retry limit|retry cap/i,
      /exhausted/i,
      /\.trailstep\/runs/i,
      /trailstep retry/i,
      /trailstep continue/i,
      /clean story|per-story clean state/i,
      /reviewer prompt/i,
      /diffstat/i,
      /no full diff|without full diff/i,
      /autoCommit/i,
      /pullRequest/i,
      /open-pull-request/i,
    ];

    for (const pattern of requiredPackagePatterns) {
      expect(packageReadme).toMatch(pattern);
    }

    expect(packageReadme).toMatch(
      new RegExp(`review retry[^\\n.]*\\b${MAX_STORY_REVIEW_ATTEMPTS}\\b`, "i"),
    );
    expect(packageReadme).toMatch(
      new RegExp(`validation retry[^\\n.]*\\b${MAX_STORY_VALIDATION_ATTEMPTS}\\b`, "i"),
    );
    expect(packageReadme).toMatch(
      new RegExp(`story-doctor[^\\n.]*\\b${STORY_DOCTOR_VALIDATION_FAILURE_THRESHOLD}\\b`, "i"),
    );
    expect(packageReadme).toContain("trailstep retry <workflow-ref> <runName> --failed");
    expect(packageReadme).not.toMatch(
      /recover the run with `trailstep retry` or `trailstep continue`/iu,
    );

    const misleadingPackagePatterns = [
      /unbounded retries/i,
      /unlimited retries/i,
      /full-diff reviewer prompt/i,
      /reviewer prompt includes full diff/i,
    ];

    for (const pattern of misleadingPackagePatterns) {
      expect(packageReadme).not.toMatch(pattern);
    }
  });
});

describe("projectReview reliability documentation", () => {
  it("documents the registered id, valid example input, families, optional context and bounds", async () => {
    const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");
    const start = readme.indexOf("### `projectReview`");
    expect(start).toBeGreaterThanOrEqual(0);
    const nextSection = readme.indexOf("\n### `", start + 1);
    expect(nextSection).toBeGreaterThan(start);
    const section = readme.slice(start, nextSection);

    const documentedId = readme.match(/^- `projectReview`: default registered id `([^`]+)`;/m);
    expect(documentedId).not.toBeNull();
    expect(documentedId?.[1]).toBe(projectReview.id);

    const jsonExample = section.match(/```json\n([\s\S]*?)```/);
    expect(jsonExample).not.toBeNull();
    const exampleInput: unknown = JSON.parse(jsonExample?.[1] ?? "");
    expect(projectReviewInput.validate(exampleInput)).toBe(true);

    for (const family of [
      "security",
      "architecture",
      "docs",
      "bug-hunt",
      "red-team",
      "review-of-review",
      "generalization",
    ]) {
      expect(section).toContain(`\`${family}\``);
    }
    expect(section).toMatch(/read-only/i);
    expect(section).toMatch(/never edits project source/i);
    expect(section).toContain("no project flow store yet");
    expect(section).toMatch(/malformed, unsupported or unreadable verification data/i);
    expect(section).toMatch(/maxFindings/);
    expect(section).toMatch(/shared finding shape/);
  });
});

describe("implementationLoop reliability documentation", () => {
  it("documents the registered id, valid example input, required-only input, bounds and guarantees", async () => {
    const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");
    const start = readme.indexOf("### `implementationLoop`");
    expect(start).toBeGreaterThanOrEqual(0);
    const nextSection = readme.indexOf("\n### `", start + 1);
    expect(nextSection).toBeGreaterThan(start);
    const section = readme.slice(start, nextSection);

    const documentedId = readme.match(/^- `implementationLoop`: default registered id `([^`]+)`;/m);
    expect(documentedId).not.toBeNull();
    expect(documentedId?.[1]).toBe(implementationLoop.id);

    const jsonExample = section.match(/```json\n([\s\S]*?)```/);
    expect(jsonExample).not.toBeNull();
    const exampleInput: unknown = JSON.parse(jsonExample?.[1] ?? "");
    expect(implementationLoopInput.validate(exampleInput)).toBe(true);

    expect(section).toMatch(/required-only/i);
    expect(section).toContain('{ "request": "..." }');
    expect(implementationLoopInput.validate({ request: "..." })).toBe(true);

    for (const tier of IMPLEMENTATION_LOOP_TIERS) {
      expect(section).toContain(`\`${tier}\``);
    }
    expect(section).not.toMatch(/`surface`\s*(?:tier|\))/i);
    expect(section).toMatch(
      new RegExp(
        `integer ${IMPLEMENTATION_LOOP_LIMITS.minFixAttempts} through ${IMPLEMENTATION_LOOP_LIMITS.maxFixAttempts}; default ${IMPLEMENTATION_LOOP_LIMITS.defaultFixAttempts}`,
        "i",
      ),
    );

    expect(section).toMatch(/no managed worktree/i);
    expect(section).toMatch(/never auto-commits, merges, pushes, or opens pull requests/i);
    expect(section).toMatch(/not by an operating-system sandbox/i);
    expect(section).toContain("runner-provenance checks");
    expect(section).toMatch(/completed-step replay never re-reads `\.mountain\/`/i);
    expect(section).toMatch(/blocked/i);
  });
});

describe("retro reliability documentation", () => {
  it("documents the registered id, valid example input, output contract and read-only guarantees", async () => {
    const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");
    const start = readme.indexOf("### `retro`");
    expect(start).toBeGreaterThanOrEqual(0);
    const nextSection = readme.indexOf("\n### `", start + 1);
    expect(nextSection).toBeGreaterThan(start);
    const section = readme.slice(start, nextSection);

    const documentedId = readme.match(/^- `retro`: default registered id `([^`]+)`;/m);
    expect(documentedId).not.toBeNull();
    expect(documentedId?.[1]).toBe(retro.id);

    const jsonExample = section.match(/```json\n([\s\S]*?)```/);
    expect(jsonExample).not.toBeNull();
    const exampleInput: unknown = JSON.parse(jsonExample?.[1] ?? "");
    expect(retroInput.validate(exampleInput)).toBe(true);

    expect(section).toMatch(/read-only/i);
    expect(section).toMatch(/never edits project files/i);
    expect(section).toContain("no project flow store yet");
    expect(section).toMatch(/malformed `.mountain\/verification\.json`/);
    expect(section).toContain("evidenceCoverage");
    expect(section).toContain("observations");
    expect(section).toContain("proposals");
    for (const kind of [
      "workflow-refinement",
      "prompt-refinement",
      "open-issue",
      "promotion",
      "process-change",
    ]) {
      expect(section).toContain(kind);
    }
    expect(section).toContain("trailstep schedule");
  });
});

describe("feedback-loops safe-defaults documentation", () => {
  it("documents honest fallback, excluded verify keys, the structural gate boundary and standalone invocation", async () => {
    const readme = await readFile(new URL("../README.md", import.meta.url), "utf8");

    expect(readme).toContain("the real-surface fallback never synthesizes `build`");
    expect(readme).toContain("a build-only package has no `realSurface` fallback");
    expect(readme).not.toContain("`smoke`/`test:e2e`/`build`");

    expect(readme).toContain("excluded from deterministic `verify` and gate evidence");
    expect(readme).toContain("excluded_verify_keys");
    expect(readme).toContain("verify_excluded_key");
    expect(readme).toContain(
      "`verify_missing`, `verify_empty_keys`, `verify_excluded_key`, `verify_not_passed`, `verify_no_runner_check`",
    );

    expect(readme).toContain(
      "the structural done gate enforces only fresh reviewer evidence plus fresh runner verify evidence",
    );
    expect(readme).toContain(
      "validator dispatch and real-surface observation are prompt guidance unless an owner decision later wires them into the gate",
    );
    expect(readme).toContain("generatedSync` is regenerate-only");

    expect(readme).toContain(
      "Standalone invocation contract for `validation` and `implementationLoop`",
    );
    expect(readme).toContain("does not auto-invoke them");
    expect(readme).toContain("adds no orchestrator validation action or gate basis");
    expect(readme).toContain("no `.mountain/validation.json` is required");
  });
});

describe("architectureCharter reliability documentation", () => {
  const readmeUrl = new URL("../README.md", import.meta.url);
  const sourceRoot = fileURLToPath(new URL("../src/architecture-charter/", import.meta.url));

  it("documents the registered id, input example, publish surface, and inventory path", async () => {
    const readme = await readFile(readmeUrl, "utf8");
    const section = architectureCharterReadmeSection(readme);

    const documentedId = readme.match(
      /^- `architectureCharter`: default registered id `([^`]+)`;/m,
    );
    expect(documentedId).not.toBeNull();
    expect(documentedId?.[1]).toBe(architectureCharter.id);

    const jsonExample = section.match(/```json\n([\s\S]*?)```/);
    expect(jsonExample).not.toBeNull();
    const exampleInput: unknown = JSON.parse(jsonExample?.[1] ?? "");
    expect(architectureCharterInput.validate(exampleInput)).toBe(true);

    const artifacts: PublishedArchitectureArtifactSet = {
      charter: "# Charter",
      openQuestions: "# Open questions",
      decisions: [{ id: "ARCH-001", content: "# ARCH-001" }],
      checkpointId: "architecture-checkpoint-1",
      limits: {
        coverage: "# Coverage",
        unchecked: "# Unchecked",
        advisories: "# Advisories",
      },
    };
    const plannedPaths = planArchitecturePublication(artifacts).map((file) => file.relativePath);
    expect(plannedPaths).toContain("decisions/ARCH-001.md");

    // The README documents the decision filename pattern, not one concrete decision id,
    // so the concrete planned path is normalized to the documented placeholder.
    const normalizedPlannedPaths = plannedPaths.map((path) =>
      path.replace(/^decisions\/ARCH-\d{3}\.md$/, "decisions/ARCH-00N.md"),
    );
    expect(normalizedPlannedPaths).toContain("decisions/ARCH-00N.md");

    expect(section).toContain(`${PUBLISHED_ARCHITECTURE_DIRECTORY}/`);
    for (const path of normalizedPlannedPaths) {
      expect(section).toContain(`\`${path}\``);
    }

    const documentedArtifacts = new Set(
      [...section.matchAll(/`((?:decisions\/ARCH-[0-9N]{3}|[A-Za-z][A-Za-z-]*)\.md)`/g)].map(
        (match) => match[1],
      ),
    );
    expect(documentedArtifacts).toEqual(new Set(normalizedPlannedPaths));

    expect(section).toContain(INVENTORY_CACHE_PATH);
  });

  it("documents only failure codes the workflow production code emits", async () => {
    const readme = await readFile(readmeUrl, "utf8");
    const section = architectureCharterReadmeSection(readme);

    const documentedCodes = new Set(
      [...section.matchAll(/architecture_charter_[a-z_]+/g)].map((match) => match[0]),
    );
    expect(documentedCodes.size).toBeGreaterThan(0);

    const emittedCodes = new Set<string>();
    for (const file of await productionSources(sourceRoot)) {
      // Matches direct string-literal `code:` assignments; a future non-literal emitter
      // cannot be discovered this way and would need an explicit extractor or test.
      for (const match of file.content.matchAll(/code:\s*"(architecture_charter_[a-z_]+)"/g)) {
        const code = match[1];
        if (code !== undefined) emittedCodes.add(code);
      }
    }
    expect(emittedCodes.size).toBeGreaterThan(0);

    // The README says "Explicit failure codes include", so production may carry
    // additional defensive codes; everything documented must still be emitted.
    for (const code of documentedCodes) {
      expect(emittedCodes.has(code), `${code} is documented but not emitted`).toBe(true);
    }
  });
});
