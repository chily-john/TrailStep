import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { findRepoRoot } from "./root.js";

const repoRoot = findRepoRoot();
const workflow = readFileSync(join(repoRoot, ".github/workflows/ci.yml"), "utf8");
const createdRoots: string[] = [];

afterEach(() => {
  for (const root of createdRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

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

/** Extracts the shell body of the e2e job's `E2E tests` step. */
function e2eTestStepScript(source: string): string | undefined {
  const lines = source.split(/\r?\n/u);
  const e2eStart = lines.findIndex((line) => /^ {2}e2e:\s*$/u.test(line));
  if (e2eStart === -1) {
    return undefined;
  }

  let stepStart = -1;
  for (let index = e2eStart + 1; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (/^ {2}[A-Za-z0-9_-]+:\s*$/u.test(line)) {
      break;
    }
    if (/^ {6}- name:\s*E2E tests\s*$/u.test(line)) {
      stepStart = index;
      break;
    }
  }
  if (stepStart === -1) {
    return undefined;
  }

  let runStart = -1;
  for (let index = stepStart + 1; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (/^ {6}- name:/u.test(line)) {
      break;
    }
    if (/^ {8}run:\s*\|\s*$/u.test(line)) {
      runStart = index + 1;
      break;
    }
  }
  if (runStart === -1) {
    return undefined;
  }

  const body: string[] = [];
  for (let index = runStart; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (line.trim().length === 0) {
      body.push("");
      continue;
    }
    if (!/^ {10}/u.test(line)) {
      break;
    }
    body.push(line.slice(10));
  }

  return body.join("\n").trimEnd();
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
  if (!normalized.includes("workspacePackageDirectories")) {
    violations.push({
      code: "e2e-no-workspace-package-detection",
      message:
        "e2e PR lane must read workspace package directories from the workspace reader to classify changed paths",
    });
  }
  if (
    !normalized.includes(`if [ "$in_workspace_package" != "true" ]; then needs_full_suite=true`)
  ) {
    violations.push({
      code: "e2e-no-outside-package-detection",
      message:
        "e2e PR lane must mark a full-suite run when any changed path is outside every workspace package directory",
    });
  }
  if (!normalized.includes(`if [ -z "$changed_files" ]; then needs_full_suite=true`)) {
    violations.push({
      code: "e2e-no-empty-diff-guard",
      message: "e2e PR lane must not take the bounded lane when the changed-path list is empty",
    });
  }
  if (
    !/if \[ "\$needs_full_suite" = "true" \]; then .*pnpm exec turbo run test:e2e else .*pnpm exec turbo run test:e2e --filter="\.\.\.\[\$\{merge_base\}\]"/u.test(
      normalized,
    )
  ) {
    violations.push({
      code: "e2e-no-root-global-fallback",
      message:
        "e2e PR lane must fall back to the full pnpm exec turbo run test:e2e for root/global changes outside workspace packages",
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

  it("rejects a PR e2e lane that drops the root/global full-suite fallback", () => {
    const regressed = workflow.replace(
      `if [ "$needs_full_suite" = "true" ]; then`,
      "if false; then",
    );

    expect(regressed).not.toBe(workflow);
    expect(violationCodes(regressed)).toContain("e2e-no-root-global-fallback");
  });

  it("rejects a PR e2e lane that stops treating outside-package paths as global", () => {
    const regressed = workflow.replace(
      `if [ "$in_workspace_package" != "true" ]; then`,
      "if false; then",
    );

    expect(regressed).not.toBe(workflow);
    expect(violationCodes(regressed)).toContain("e2e-no-outside-package-detection");
  });

  it("rejects a PR e2e lane that drops the empty-diff guard", () => {
    const regressed = workflow.replace(`if [ -z "$changed_files" ]; then`, "if false; then");

    expect(regressed).not.toBe(workflow);
    expect(violationCodes(regressed)).toContain("e2e-no-empty-diff-guard");
  });

  it("rejects a PR e2e lane that stops deriving workspace package directories", () => {
    const regressed = workflow.replaceAll("workspacePackageDirectories", "hardcodedPackageDirs");

    expect(regressed).not.toBe(workflow);
    expect(violationCodes(regressed)).toContain("e2e-no-workspace-package-detection");
  });

  it("rejects a workflow without the pack dry-run step", () => {
    const regressed = workflow.replace("pnpm run pack:public:dry-run", "echo skipped");

    expect(regressed).not.toBe(workflow);
    expect(violationCodes(regressed)).toContain("no-pack-dry-run");
  });
});

interface E2eStepResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly invocations: readonly string[];
}

function runE2eTestStep(
  changedFiles: readonly string[],
  envOverrides: Readonly<Record<string, string | undefined>> = {},
): E2eStepResult {
  const script = e2eTestStepScript(workflow);
  if (script === undefined) {
    throw new Error("ci.yml has no E2E tests run step");
  }
  const base = mkdtempSync(join(tmpdir(), "trailstep-ci-e2e-"));
  createdRoots.push(base);
  const bin = join(base, "bin");
  mkdirSync(bin);
  const gitStub = join(bin, "git");
  const pnpmStub = join(bin, "pnpm");
  const logPath = join(base, "pnpm.log");
  writeFileSync(
    gitStub,
    [
      "#!/usr/bin/env bash",
      'case "$1" in',
      "  merge-base)",
      `    if [ "\${STUB_GIT_MERGE_BASE_FAIL:-0}" = "1" ]; then`,
      '      echo "no merge base" >&2',
      "      exit 1",
      "    fi",
      '    printf "%s\\n" "1111111111111111111111111111111111111111"',
      "    ;;",
      "  diff)",
      '    printf "%s\\n" "$STUB_CHANGED_FILES"',
      "    ;;",
      "  *)",
      '    echo "unexpected git invocation: $*" >&2',
      "    exit 2",
      "    ;;",
      "esac",
      "",
    ].join("\n"),
    "utf8",
  );
  writeFileSync(
    pnpmStub,
    ["#!/usr/bin/env bash", 'printf "%s\\n" "$*" >> "$STUB_PNPM_LOG"', "exit 0", ""].join("\n"),
    "utf8",
  );
  chmodSync(gitStub, 0o755);
  chmodSync(pnpmStub, 0o755);
  const scriptPath = join(base, "e2e-step.sh");
  writeFileSync(scriptPath, `${script}\n`, "utf8");

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH ?? ""}`,
    STUB_PNPM_LOG: logPath,
    STUB_CHANGED_FILES: changedFiles.join("\n"),
    GITHUB_EVENT_NAME: "pull_request",
    GITHUB_BASE_REF: "main",
  };
  for (const key of ["STUB_GIT_MERGE_BASE_FAIL"]) {
    delete env[key];
  }
  for (const [key, value] of Object.entries(envOverrides)) {
    if (value === undefined) {
      delete env[key];
    } else {
      env[key] = value;
    }
  }

  const result = spawnSync("bash", ["-e", scriptPath], {
    cwd: repoRoot,
    env,
    encoding: "utf8",
    timeout: 30_000,
  });
  const invocations = existsSync(logPath)
    ? readFileSync(logPath, "utf8")
        .split("\n")
        .filter((line) => line.length > 0)
    : [];

  return {
    status: result.status,
    stdout: result.stdout,
    stderr: result.stderr,
    invocations,
  };
}

describe("CI e2e lane behavior", () => {
  const mergeBase = "1111111111111111111111111111111111111111";

  it("runs the bounded changed-package lane when every changed path is in a workspace package", () => {
    const result = runE2eTestStep([
      "engine/core/src/internal/execution/run-workflow/run-workflow-parallel-tracks.test.ts",
      "mountain/flows/src/workflows.ts",
    ]);

    expect(result.status, result.stderr).toBe(0);
    expect(result.invocations).toEqual([
      `exec turbo run test:e2e --filter=...[${mergeBase}] --output-logs=errors-only`,
    ]);
  });

  it.each([
    ["root package manifest", "package.json"],
    ["lockfile", "pnpm-lock.yaml"],
    ["root base tsconfig", "tsconfig.base.json"],
    ["shared vitest config", "vitest.shared.ts"],
    ["root script", "scripts/changed-lane.ts"],
    ["CI workflow", ".github/workflows/ci.yml"],
    ["non-package path under a workspace root", "engine/README.md"],
  ])("falls back to the full suite for a %s change", (_label, changedFile) => {
    const result = runE2eTestStep([changedFile]);

    expect(result.status, result.stderr).toBe(0);
    expect(result.invocations).toEqual(["exec turbo run test:e2e"]);
  });

  it("falls back to the full suite when a package change is mixed with a root global change", () => {
    const result = runE2eTestStep(["engine/core/src/foo.ts", "tsconfig.base.json"]);

    expect(result.status, result.stderr).toBe(0);
    expect(result.invocations).toEqual(["exec turbo run test:e2e"]);
  });

  it("falls back to the full suite when the PR diff is empty", () => {
    const result = runE2eTestStep([]);

    expect(result.status, result.stderr).toBe(0);
    expect(result.invocations).toEqual(["exec turbo run test:e2e"]);
  });

  it("runs the full suite on push to main", () => {
    const result = runE2eTestStep(["engine/core/src/foo.ts"], {
      GITHUB_EVENT_NAME: "push",
      GITHUB_BASE_REF: undefined,
    });

    expect(result.status, result.stderr).toBe(0);
    expect(result.invocations).toEqual(["exec turbo run test:e2e"]);
  });

  it("fails closed without a merge base", () => {
    const result = runE2eTestStep([], { STUB_GIT_MERGE_BASE_FAIL: "1" });

    expect(result.status).not.toBe(0);
    expect(result.invocations).toEqual([]);
  });
});
