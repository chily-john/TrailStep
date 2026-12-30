import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

import {
  isRecord,
  parseTrailStepProviderManifest,
  resolveTimeoutPolicy,
  validateTimeoutPolicy,
} from "@trailstep/core";
import { describe, expect, it } from "vitest";

import { commandUsageLines } from "../../command-contract/command-contract.js";

const cliRoot = join(dirname(fileURLToPath(import.meta.url)), "../../../../");
const usageSkillPath = join(cliRoot, "trailstep-skill/SKILL.md");
const authoringSkillPath = join(cliRoot, "trailstep-authoring-skill/SKILL.md");

const HOOK_NAMES = ["extractOutput", "repairOutput"];

interface FencedBlock {
  readonly lang: string;
  readonly body: string;
}

function fencedBlocks(markdown: string): readonly FencedBlock[] {
  const blocks: FencedBlock[] = [];
  const pattern = /```([a-zA-Z0-9_-]*)\r?\n([\s\S]*?)```/g;
  for (const match of markdown.matchAll(pattern)) {
    blocks.push({ lang: match[1] ?? "", body: match[2] ?? "" });
  }
  return blocks;
}

function evaluateProviderExample(block: FencedBlock): Record<string, unknown> {
  const expression = block.body
    .trim()
    .replace(/^export const trailstepProvider\s*=\s*/, "")
    .replace(/;\s*$/, "");
  const value: unknown = runInNewContext(`(${expression})`, Object.create(null));
  if (!isRecord(value)) {
    throw new Error("expected the trailstepProvider example to be an object literal");
  }
  return value;
}

function containsFunction(value: unknown): boolean {
  if (typeof value === "function") {
    return true;
  }
  if (Array.isArray(value)) {
    return value.some(containsFunction);
  }
  if (isRecord(value)) {
    return Object.values(value).some(containsFunction);
  }
  return false;
}

describe("packaged TrailStep skill content", () => {
  it("keeps the packaged CLI command catalog equal to the command catalog", async () => {
    const skill = await readFile(usageSkillPath, "utf8");
    const heading = "## CLI command catalog";
    const headingIndex = skill.indexOf(heading);
    expect(headingIndex).toBeGreaterThanOrEqual(0);
    const fenceStart = skill.indexOf("```bash\n", headingIndex);
    expect(fenceStart).toBeGreaterThanOrEqual(0);
    const contentStart = fenceStart + "```bash\n".length;
    const fenceEnd = skill.indexOf("\n```", contentStart);
    expect(fenceEnd).toBeGreaterThanOrEqual(0);
    expect(
      skill.slice(contentStart, fenceEnd),
      "Packaged skill command catalog drifted; run `pnpm arch:sync` to update engine/cli/trailstep-skill/SKILL.md.",
    ).toBe(commandUsageLines().join("\n"));
  });

  it("documents public TrailStep operations and provider guidance", async () => {
    const skill = await readFile(usageSkillPath, "utf8");

    for (const requiredText of [
      "name: trailstep",
      "trailstep init",
      "trailstep update",
      "trailstep agents",
      "trailstep providers add",
      "trailstep providers inspect",
      "trailstep providers test",
      "trailstep workflows",
      "trailstep add",
      "trailstep <workflow-ref> --input-file",
      "trailstep continue",
      "trailstep answer",
      "trailstep retry",
      "trailstep open",
      "JSON object",
      "Do not manually edit `.trailstep/runs`.",
      ".trailstep/tmp/project/input.json",
      "TRAILSTEP_TMP_DIR",
      ".mountain/arch/",
      ".trailstep/tmp/reclaimed",
      "case-insensitive",
      "scratch-shaped folders",
      "storage.lifecycle",
      "trailstep schedule list",
      "trailstep schedule due",
      ".mountain/schedules.json",
      ".mountain/schedules-state.json",
      ".mountain/schedules-state.lock",
      "no daemon or remote scheduler",
      "*/15 * * * * cd /path/to/project && trailstep schedule due --json",
      "no cron expressions",
      "starts at most 4 runs per invocation",
      "retry instead of inventing a separate resume mechanism",
      "Machine JSON contract",
      "validation_failed",
      "details.diagnostics",
      "details.inputSchema",
      "details.exampleInput",
      "details.suggestions",
      "Workflow discovery and tags",
      "hasInputs: false",
      "call-budget",
      "structuredContent",
      "outputSchema",
      "./workflows/review.ts#review",
      "project/review",
      "@acme/workflows#review",
      "direct refs",
      "registered refs",
      "bundle refs",
      "Local run artifacts are runtime outputs, not source of truth.",
      "manifest-only provider",
      "hook-based provider package",
      "trailstepProvider",
      "Do not embed functions in manifests.",
    ]) {
      expect(skill).toContain(requiredText);
    }

    for (const hiddenContextText of [
      "read `.pi/rules` first",
      ".pi/rules",
      "AGENTS.md",
      "private/local context",
    ]) {
      expect(skill).not.toContain(hiddenContextText);
    }

    // The private rules directory is deleted; keep it from being reintroduced.
    expect(existsSync(join(cliRoot, "../../.pi/rules"))).toBe(false);
  });

  it("documents public TrailStep workflow authoring and architecture guidance", async () => {
    const skill = await readFile(authoringSkillPath, "utf8");

    for (const requiredText of [
      "name: trailstep-authoring",
      "defineWorkflow({ start })",
      "step({ id }).prompt(...).do(...)",
      ".display(...)",
      ".wait(...)",
      "done(...)",
      "fail(...)",
      "shape(...)",
      "jsonSchema(...)",
      "workflow-level `agents`",
      "step-level `agent`",
      "pass/fail",
      "TrailStep MCP server",
      "./workflows/review.ts#review",
      "project/review",
      "@acme/workflows#review",
      "tags",
      "normalizeWorkflowTags",
    ]) {
      expect(skill).toContain(requiredText);
    }
  });
});

describe("packaged skill examples", () => {
  it("validates provider manifest examples through the real manifest parser", async () => {
    const skill = await readFile(usageSkillPath, "utf8");
    const blocks = fencedBlocks(skill);

    const jsonManifests = blocks.filter(
      (block) =>
        block.lang === "json" &&
        block.body.includes('"schemaVersion"') &&
        block.body.includes('"id"'),
    );
    expect(jsonManifests.length).toBeGreaterThan(0);
    for (const block of jsonManifests) {
      const value: unknown = JSON.parse(block.body);
      const diagnostics: string[] = [];
      const manifest = parseTrailStepProviderManifest("skillManifest", value, diagnostics);
      expect(diagnostics).toEqual([]);
      expect(manifest).toBeDefined();
    }

    const packageExamples = blocks.filter(
      (block) => block.lang === "ts" && block.body.includes("trailstepProvider"),
    );
    expect(packageExamples.length).toBeGreaterThan(0);
    for (const block of packageExamples) {
      const example = evaluateProviderExample(block);
      expect("hooks" in example).toBe(false);
      const manifestValue = example.manifest;
      expect(isRecord(manifestValue)).toBe(true);
      if (!isRecord(manifestValue)) {
        continue;
      }
      expect(containsFunction(manifestValue)).toBe(false);
      const diagnostics: string[] = [];
      const manifest = parseTrailStepProviderManifest(
        "trailstepProvider.manifest",
        manifestValue,
        diagnostics,
      );
      expect(diagnostics).toEqual([]);
      expect(manifest).toBeDefined();

      const hooks = manifestValue.hooks;
      expect(isRecord(hooks)).toBe(true);
      if (!isRecord(hooks)) {
        continue;
      }
      const hookNames = Object.keys(hooks);
      expect(hookNames.length).toBeGreaterThan(0);
      for (const hookName of hookNames) {
        expect(HOOK_NAMES).toContain(hookName);
      }
      for (const capability of Object.values(hooks)) {
        expect(isRecord(capability)).toBe(true);
        if (!isRecord(capability)) {
          continue;
        }
        expect(typeof capability.supported).toBe("boolean");
        for (const key of ["source", "reason"] as const) {
          if (key in capability) {
            expect(typeof capability[key]).toBe("string");
          }
        }
      }
    }

    expect(skill).not.toContain("beforeWorkingAgent");
  });

  it("validates the authoring timeout example through the real timeout policy", async () => {
    const skill = await readFile(authoringSkillPath, "utf8");
    const timeoutBlocks = fencedBlocks(skill).filter((block) => /\btimeout\s*:/.test(block.body));
    expect(timeoutBlocks.length).toBeGreaterThan(0);
    const timeoutValues = timeoutBlocks.flatMap((block) =>
      [...block.body.matchAll(/\btimeout\s*:\s*([0-9][0-9_]*)/g)].map((match) => match[1] ?? ""),
    );
    expect(timeoutValues.length).toBeGreaterThan(0);
    for (const raw of timeoutValues) {
      const milliseconds = Number(raw.replaceAll("_", ""));
      expect(validateTimeoutPolicy(milliseconds)).toEqual({ timeoutMs: milliseconds });
      expect(resolveTimeoutPolicy({ step: milliseconds }).timeoutMs).toBe(milliseconds);
    }
    expect(skill).not.toMatch(/\btimeout\s*:\s*\{/);
  });
});
