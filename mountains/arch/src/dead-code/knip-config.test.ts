import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { findRepoRoot } from "../repo/repo.js";
import { KNIP_CONFIG_PATH, reviewKnipConfig } from "./knip-config.js";

const repoRoot = findRepoRoot();

const REVIEW_TABLE = [
  {
    workspace: ".",
    scope: "ignore",
    pattern: "**/dist/**",
    category: "generated-output",
    verdict: "keep",
    reason: "build output",
  },
  {
    workspace: "pkg",
    scope: "project-exception",
    pattern: "src/tool.ts",
    category: "dev-tooling",
    verdict: "keep",
    reason: "tooling only",
  },
] as const;

const FIXTURE_CONFIG = `{
  // A comment with a "quoted" word and a URL http://example.test/a
  "ignore": ["**/dist/**",],
  /* A block comment. */
  "ignoreDependencies": [],
  "workspaces": {
    "pkg": {
      "entry": ["src/index.ts!", "src/**/*.test.ts"],
      "project": ["src/**/*.ts!", "!src/**/*.test.ts!", "src/tool.ts", "test/**/*.ts",],
    },
  },
}`;

describe("knip config review", () => {
  it("accounts for every exemption in the committed knip.jsonc", () => {
    const text = readFileSync(path.join(repoRoot, KNIP_CONFIG_PATH), "utf8");
    const review = reviewKnipConfig(text);

    expect(review.configPath).toBe("knip.jsonc");
    expect(review.unreviewed).toEqual([]);
    expect(review.missing).toEqual([]);
    // DRAIN3 D6 (test infra): moving the fixture modules out of production src
    // (core fixtures to test/fixtures, dashboard test-fixtures to test/) removes
    // the two whole-file knip exceptions, so the review entries drop 10 -> 8 and
    // only the repo-shape guard folder still migrates.
    expect(review.entries.map(({ scope, pattern }) => `${scope} ${pattern}`)).toEqual([
      "ignore **/.trailstep/**",
      "ignore **/.turbo/**",
      "ignore **/dist/**",
      "ignore-dependencies add-mcp",
      "project-exception src/server/events.ts",
      "project-exception src/server/vite-plugin.ts",
      "project-exception src/arch/validation/manifest-validation.ts",
      "project-exception src/repo/**/*.ts",
    ]);
    // The migration list is the amendment's fix-pass input, not a silent pass.
    expect(review.migrate.map(({ pattern }) => pattern)).toEqual(["src/repo/**/*.ts"]);
    expect(review.entries.every((entry) => entry.reason.trim() !== "")).toBe(true);
  });

  it("reads JSONC comments and trailing commas without confusing strings for comments", () => {
    const review = reviewKnipConfig(FIXTURE_CONFIG, REVIEW_TABLE);

    expect(review.unreviewed).toEqual([]);
    expect(review.missing).toEqual([]);
    expect(review.entries).toHaveLength(2);
    expect(review.entries.map(({ pattern }) => pattern)).toEqual(["**/dist/**", "src/tool.ts"]);
  });

  it("flags an exemption the review table does not know", () => {
    const text = FIXTURE_CONFIG.replace(
      '"ignore": ["**/dist/**",]',
      '"ignore": ["**/dist/**", "**/extra/**"]',
    );
    const review = reviewKnipConfig(text, REVIEW_TABLE);

    expect(review.unreviewed).toEqual([
      { workspace: ".", scope: "ignore", pattern: "**/extra/**" },
    ]);
  });

  it("flags a review row whose config entry is gone", () => {
    const text = FIXTURE_CONFIG.replace('"src/tool.ts", ', "");
    const review = reviewKnipConfig(text, REVIEW_TABLE);

    expect(review.missing).toEqual([
      { workspace: "pkg", scope: "project-exception", pattern: "src/tool.ts" },
    ]);
    expect(review.entries).toHaveLength(1);
  });

  it("fails closed on a config it cannot read", () => {
    expect(() => reviewKnipConfig("{", REVIEW_TABLE)).toThrow();
    expect(() => reviewKnipConfig('{"ignore": "**/dist/**"}', REVIEW_TABLE)).toThrow(
      '"ignore" must be an array of strings',
    );
    expect(() => reviewKnipConfig('{"workspaces": []}', REVIEW_TABLE)).toThrow(
      '"workspaces" must be an object',
    );
  });
});
