import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { findRepoRoot } from "./root.js";

const repoRoot = findRepoRoot();
const workflow = readFileSync(join(repoRoot, ".github/workflows/ci.yml"), "utf8");

interface WorkflowViolation {
  readonly code: string;
  readonly message: string;
}

function normalizeWhitespace(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

/** Extracts one top-level job block from the workflow text (formatting tolerant). */
function jobBlock(source: string, jobId: string): string | undefined {
  const lines = source.split(/\r?\n/u);
  const jobsStart = lines.findIndex((line) => /^jobs:\s*$/u.test(line));
  if (jobsStart === -1) {
    return undefined;
  }

  let start = -1;
  for (let index = jobsStart + 1; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const match = /^ {2}([A-Za-z0-9_-]+):\s*$/u.exec(line);
    if (match !== null) {
      if (start !== -1) {
        return lines.slice(start, index).join("\n");
      }
      if (match[1] === jobId) {
        start = index;
      }
      continue;
    }
    if (start !== -1 && line.length > 0 && !/^\s/u.test(line)) {
      return lines.slice(start, index).join("\n");
    }
  }

  return start === -1 ? undefined : lines.slice(start).join("\n");
}

function ciWorkflowViolations(source: string): WorkflowViolation[] {
  const violations: WorkflowViolation[] = [];
  const e2e = jobBlock(source, "e2e");
  const packed = jobBlock(source, "packed-tarball");

  if (e2e === undefined) {
    return [{ code: "e2e-missing", message: "ci.yml has no e2e job" }];
  }

  const jobCondition = /^ {4}if:\s*(.+)$/mu.exec(e2e)?.[1]?.trim();
  if (jobCondition !== undefined && !jobCondition.includes("pull_request")) {
    violations.push({
      code: "e2e-push-only",
      message: `e2e job condition excludes pull_request: ${jobCondition}`,
    });
  }
  if (/github\.event_name\s*==\s*['"]push['"]/u.test(jobCondition ?? "")) {
    violations.push({
      code: "e2e-push-only",
      message: "e2e job is gated to push only (stale false-green condition)",
    });
  }

  if (!/^\s+fetch-depth:\s*0\s*$/mu.test(e2e)) {
    violations.push({
      code: "e2e-no-fetch-depth",
      message: "e2e checkout must use fetch-depth: 0 so merge-base resolution works",
    });
  }

  const normalized = normalizeWhitespace(e2e);
  if (!normalized.includes(`if [ -z "\${GITHUB_BASE_REF:-}" ]; then`)) {
    violations.push({
      code: "e2e-no-base-guard",
      message: "e2e PR lane must fail closed when GITHUB_BASE_REF is missing",
    });
  }
  if (!normalized.includes(`origin/\${GITHUB_BASE_REF}`)) {
    violations.push({
      code: "e2e-no-origin-base",
      message: "e2e PR lane must map GITHUB_BASE_REF to origin/<base>",
    });
  }
  if (!normalized.includes('git merge-base HEAD "$base_ref"')) {
    violations.push({
      code: "e2e-no-merge-base",
      message: "e2e PR lane must resolve the merge base against the explicit base ref",
    });
  }
  if (!normalized.includes(`--filter="...[\${merge_base}]"`)) {
    violations.push({
      code: "e2e-no-changed-filter",
      message:
        "e2e PR lane must bound turbo test:e2e to changed packages via --filter=...[<merge-base>]",
    });
  }
  if (!/else .*pnpm exec turbo run test:e2e fi$/u.test(normalized)) {
    violations.push({
      code: "e2e-no-full-push-lane",
      message: "e2e push-to-main lane must still run the full turbo test:e2e suite",
    });
  }

  if (!/\bpull_request\s*:/u.test(source)) {
    violations.push({
      code: "workflow-no-pull-request-trigger",
      message: "ci.yml must trigger on pull_request",
    });
  }
  if (!/push:\s*\n\s+branches:\s*\n\s+- main\b/u.test(source)) {
    violations.push({
      code: "workflow-no-main-push-trigger",
      message: "ci.yml must trigger on push to main",
    });
  }

  if (!/\bpnpm\s+(?:run\s+)?pack:public:dry-run\b/u.test(source)) {
    violations.push({
      code: "no-pack-dry-run",
      message: "ci.yml must run pack:public:dry-run to catch pack/metadata drift pre-merge",
    });
  }
  if (packed === undefined) {
    violations.push({
      code: "packed-consumer-missing",
      message: "ci.yml has no packed-tarball job",
    });
  } else if (!/\bpnpm\s+(?:run\s+)?pack:consumer:check\b/u.test(packed)) {
    violations.push({
      code: "packed-consumer-missing",
      message: "packed-tarball job must keep the packed consumer chain",
    });
  }

  return violations;
}

function violationCodes(source: string): string[] {
  return ciWorkflowViolations(source).map((violation) => violation.code);
}

describe("CI workflow structure", () => {
  it("runs e2e on pull requests and push-to-main with a bounded changed-package PR lane", () => {
    expect(ciWorkflowViolations(workflow)).toEqual([]);
  });

  it("keeps pack:public:dry-run wired next to the packed consumer chain", () => {
    const packed = jobBlock(workflow, "packed-tarball");

    expect(packed).toBeDefined();
    const normalized = normalizeWhitespace(packed ?? "");
    expect(normalized).toContain("pnpm run pack:public:dry-run");
    expect(normalized).toContain("pnpm run pack:consumer:check");
    expect(normalized.indexOf("pack:public:dry-run")).toBeLessThan(
      normalized.indexOf("pack:consumer:check"),
    );
  });

  it("rejects the stale push-only e2e condition", () => {
    const regressed = workflow.replace(
      "  e2e:\n    name: E2E suite",
      "  e2e:\n    name: E2E suite\n    if: github.event_name == 'push'",
    );

    expect(regressed).not.toBe(workflow);
    expect(violationCodes(regressed)).toContain("e2e-push-only");
  });

  it("rejects a shallow e2e checkout", () => {
    const regressed = workflow.replace(/( {2}e2e:[\s\S]*?)fetch-depth:\s*0/u, "$1fetch-depth: 1");

    expect(regressed).not.toBe(workflow);
    expect(violationCodes(regressed)).toContain("e2e-no-fetch-depth");
  });

  it("rejects a PR e2e lane without the explicit base guard or merge-base", () => {
    const withoutGuard = workflow.replaceAll(
      `if [ -z "\${GITHUB_BASE_REF:-}" ]; then`,
      "if false; then",
    );
    const withoutOrigin = workflow.replaceAll(`origin/\${GITHUB_BASE_REF}`, `\${GITHUB_BASE_REF}`);
    const withoutMergeBase = workflow.replaceAll(
      'git merge-base HEAD "$base_ref"',
      "git rev-parse HEAD",
    );

    expect(violationCodes(withoutGuard)).toContain("e2e-no-base-guard");
    expect(violationCodes(withoutOrigin)).toContain("e2e-no-origin-base");
    expect(violationCodes(withoutMergeBase)).toContain("e2e-no-merge-base");
  });

  it("rejects a PR e2e lane without the changed-package turbo filter", () => {
    const regressed = workflow.replace(` --filter="...[\${merge_base}]"`, "");

    expect(regressed).not.toBe(workflow);
    expect(violationCodes(regressed)).toContain("e2e-no-changed-filter");
  });

  it("rejects a workflow without the pack dry-run step", () => {
    const regressed = workflow.replace("pnpm run pack:public:dry-run", "echo skipped");

    expect(regressed).not.toBe(workflow);
    expect(violationCodes(regressed)).toContain("no-pack-dry-run");
  });
});
