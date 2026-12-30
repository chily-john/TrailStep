// Changed-file development lane. Single-file and dependency-free (node:
// builtins only, no relative runtime imports) because it runs before
// `pnpm install`. Base selection and changed-file collection live here so
// every mode (lint, typecheck, test:fast, arch, preflight) reuses one rule.

import { spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { join } from "node:path";

const BASE_FLAG = "--base";
const BASE_ENV = "TRAILSTEP_CHANGED_BASE";
const GITHUB_BASE_ENV = "GITHUB_BASE_REF";
const BIOME_BIN_ENV = "TRAILSTEP_CHANGED_BIOME_BIN";
const TURBO_BIN_ENV = "TRAILSTEP_CHANGED_TURBO_BIN";
const TSC_BIN_ENV = "TRAILSTEP_CHANGED_TSC_BIN";
const ARCH_LAUNCHER_ENV = "TRAILSTEP_CHANGED_ARCH_LAUNCHER";
const PNPM_BIN_ENV = "TRAILSTEP_CHANGED_PNPM_BIN";
const PACK_CONSUMER_ENV = "TRAILSTEP_PREFLIGHT_PACK_CONSUMER";
const ARCH_LAUNCHER = "mountain/trailstep-policy/launch.mjs";

const HELP = `Usage: node scripts/changed-lane.ts <mode> [--base <ref>] [--help]

Modes:
  lint       Run Biome on existing files changed since the merge-base.
  typecheck  Run turbo typecheck for affected workspace packages, plus root
             \`tsc --noEmit -p tsconfig.json\` only when a root tsconfig input
             changed (root \`*.config.ts\`, \`vitest.shared.ts\`, \`tsconfig.json\`,
             \`tsconfig.base.json\`, or \`scripts/**/*.ts\`).
  test:fast  Run turbo test:fast for affected workspace packages.
  arch       Run the architecture changed gate with the resolved merge-base
             commit explicitly (\`--changed --base <merge-base>\`).
  preflight  CI-equivalent local preflight in cheap-first order, including the
             dead-code gate. Resolves the base once and fails closed before any
             stage when it cannot; passes the resolved merge-base explicitly to
             arch changed and ratchet. \`pack:consumer:check\` runs only when
             ${PACK_CONSUMER_ENV}=1.

Base selection (first set wins):
  --base <ref>              explicit ref argument
  ${BASE_ENV}    environment ref
  ${GITHUB_BASE_ENV}           environment ref (GitHub pull requests)

The base ref is resolved to a commit and the lane diffs HEAD from
\`git merge-base HEAD <base>\`. Locally it also includes staged, unstaged and
untracked files. Deleted paths still count as changes for typecheck/test
selection; Biome receives existing files only. No base ref is assumed or
hardcoded; when no base can be resolved or no merge-base exists the lane exits
non-zero and lists the refs it tried. For typecheck/test:fast, turbo receives
the resolved merge-base commit in \`--filter=...[<merge-base>]\` with
\`--output-logs=errors-only\`, and runs whenever any path changed.

Test seams:
  ${BIOME_BIN_ENV}       executable used instead of repo-local \`biome\`
  ${TURBO_BIN_ENV}       executable used instead of repo-local \`turbo\`
  ${TSC_BIN_ENV}         executable used instead of repo-local \`tsc\`
  ${ARCH_LAUNCHER_ENV}   script run with node instead of the repo arch launcher
  ${PNPM_BIN_ENV}        executable used instead of \`pnpm\` in preflight
`;

interface ParsedArguments {
  readonly help: boolean;
  readonly mode?: string;
  readonly base?: string;
}

interface BaseChoice {
  readonly ref: string;
  readonly source: string;
}

interface MergeBaseLookup {
  readonly ok: boolean;
  readonly commit?: string;
  readonly tried: readonly string[];
}

interface ChangedFilesResult {
  readonly ok: boolean;
  readonly root?: string;
  readonly mergeBase?: string;
  readonly files?: readonly string[];
  readonly paths?: readonly string[];
  readonly error?: string;
}

interface PreflightStage {
  readonly label: string;
  readonly args: readonly string[];
}

function parseArguments(argv: readonly string[]): ParsedArguments {
  let help = false;
  let mode: string | undefined;
  let base: string | undefined;

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index] ?? "";

    if (argument === "--help" || argument === "-h") {
      help = true;
      continue;
    }
    if (argument === "--") {
      continue;
    }
    if (argument === BASE_FLAG) {
      const value = argv[index + 1];
      if (value === undefined || value.startsWith("-")) {
        throw new Error(`${BASE_FLAG} requires a ref value`);
      }
      base = value;
      index += 1;
      continue;
    }
    if (argument.startsWith(`${BASE_FLAG}=`)) {
      const value = argument.slice(BASE_FLAG.length + 1);
      if (value.length === 0) {
        throw new Error(`${BASE_FLAG} requires a ref value`);
      }
      base = value;
      continue;
    }
    if (argument.startsWith("-")) {
      throw new Error(`unknown option ${JSON.stringify(argument)}`);
    }
    if (mode !== undefined) {
      throw new Error(`unexpected positional argument ${JSON.stringify(argument)}`);
    }
    mode = argument;
  }

  return { help, mode, base };
}

function selectBase(parsed: ParsedArguments, env: NodeJS.ProcessEnv): BaseChoice | undefined {
  if (parsed.base !== undefined && parsed.base.trim().length > 0) {
    return { ref: parsed.base.trim(), source: BASE_FLAG };
  }
  for (const name of [BASE_ENV, GITHUB_BASE_ENV]) {
    const value = env[name]?.trim();
    if (value !== undefined && value.length > 0) {
      return { ref: value, source: name };
    }
  }
  return undefined;
}

/** The supplied ref plus its remote-tracking spelling, never a hardcoded branch. */
function refCandidates(ref: string): string[] {
  const candidates = [ref];
  const branch = ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : ref;

  if (!branch.startsWith("refs/") && !branch.startsWith("origin/")) {
    candidates.push(`origin/${branch}`);
  }

  return candidates;
}

function gitText(cwd: string, args: readonly string[]) {
  return spawnSync("git", args, { cwd, encoding: "utf8" });
}

function resolveMergeBase(cwd: string, base: BaseChoice): MergeBaseLookup {
  const tried: string[] = [];

  for (const candidate of refCandidates(base.ref)) {
    const resolved = gitText(cwd, ["rev-parse", "--verify", "--quiet", `${candidate}^{commit}`]);
    const commit = resolved.stdout?.trim() ?? "";

    if (resolved.status !== 0 || commit.length === 0) {
      tried.push(`${candidate} (ref not found)`);
      continue;
    }

    const mergeBase = gitText(cwd, ["merge-base", "HEAD", commit]);
    const baseCommit = mergeBase.stdout?.trim() ?? "";

    if (mergeBase.status === 0 && baseCommit.length > 0) {
      return { ok: true, commit: baseCommit, tried };
    }

    tried.push(`${candidate} (no merge base with HEAD)`);
  }

  return { ok: false, tried };
}

function nullSeparated(output: string | undefined): string[] {
  return (output ?? "").split("\u0000").filter((entry) => entry.length > 0);
}

function runGitList(cwd: string, args: readonly string[]): string[] | string {
  const result = gitText(cwd, args);

  if (result.status !== 0) {
    return result.stderr.trim() || `git ${args.join(" ")} failed`;
  }

  return nullSeparated(result.stdout);
}

function isExistingFile(root: string, relativePath: string): boolean {
  try {
    return existsSync(join(root, relativePath)) && statSync(join(root, relativePath)).isFile();
  } catch {
    return false;
  }
}

function collectChangedFiles(cwd: string, base: BaseChoice): ChangedFilesResult {
  const rootResult = gitText(cwd, ["rev-parse", "--show-toplevel"]);
  const root = rootResult.stdout?.trim() ?? "";

  if (rootResult.status !== 0 || root.length === 0) {
    return {
      ok: false,
      error: `changed-lane: ${cwd} is not inside a git repository`,
    };
  }

  const mergeBase = resolveMergeBase(root, base);

  if (!mergeBase.ok || mergeBase.commit === undefined) {
    return {
      ok: false,
      error:
        `changed-lane: could not resolve a merge base for HEAD against base ${JSON.stringify(base.ref)} ` +
        `(from ${base.source}). Tried refs: ${mergeBase.tried.join(", ")}`,
    };
  }

  const committed = runGitList(root, ["diff", "--name-only", "-z", mergeBase.commit, "HEAD", "--"]);
  if (typeof committed === "string") {
    return { ok: false, error: `changed-lane: git diff failed: ${committed}` };
  }

  const local = runGitList(root, ["diff", "--name-only", "-z", "HEAD", "--"]);
  if (typeof local === "string") {
    return { ok: false, error: `changed-lane: git diff failed: ${local}` };
  }

  const untracked = runGitList(root, ["ls-files", "--others", "--exclude-standard", "-z", "--"]);
  if (typeof untracked === "string") {
    return { ok: false, error: `changed-lane: git ls-files failed: ${untracked}` };
  }

  const paths = [...new Set([...committed, ...local, ...untracked])].sort();
  const files = paths.filter((file) => isExistingFile(root, file));

  return { ok: true, root, mergeBase: mergeBase.commit, files, paths };
}

function reportChangedFailure(changed: ChangedFilesResult): number {
  process.stderr.write(`${changed.error ?? "changed-lane: could not collect changed files"}\n`);
  return 2;
}

function resolveBinary(
  root: string,
  env: NodeJS.ProcessEnv,
  overrideName: string,
  name: string,
): string {
  const override = env[overrideName]?.trim();
  if (override !== undefined && override.length > 0) {
    return override;
  }
  const local = join(
    root,
    "node_modules",
    ".bin",
    process.platform === "win32" ? `${name}.cmd` : name,
  );
  return existsSync(local) ? local : name;
}

function resolveArchLauncher(root: string, env: NodeJS.ProcessEnv): string {
  const override = env[ARCH_LAUNCHER_ENV]?.trim();
  if (override !== undefined && override.length > 0) {
    return override;
  }
  return join(root, ...ARCH_LAUNCHER.split("/"));
}

function spawnFailure(label: string, binary: string, error: Error): number {
  process.stderr.write(
    `changed-lane: failed to run ${label} binary ${JSON.stringify(binary)}: ${error.message}\n`,
  );
  return 127;
}

function runLint(cwd: string, base: BaseChoice, env: NodeJS.ProcessEnv): number {
  const changed = collectChangedFiles(cwd, base);

  if (!changed.ok || changed.root === undefined || changed.files === undefined) {
    return reportChangedFailure(changed);
  }

  const files = changed.files;
  const mergeBase = (changed.mergeBase ?? "").slice(0, 12);

  if (files.length === 0) {
    const kind = (changed.paths?.length ?? 0) === 0 ? "changed files" : "existing changed files";
    process.stdout.write(
      `changed-lane lint: no ${kind} relative to base ${base.ref} ` +
        `(merge-base ${mergeBase}); skipping biome\n`,
    );
    return 0;
  }

  const binary = resolveBinary(changed.root, env, BIOME_BIN_ENV, "biome");
  const result = spawnSync(binary, ["check", "--no-errors-on-unmatched", ...files], {
    cwd: changed.root,
    stdio: "inherit",
  });

  if (result.error !== undefined) {
    return spawnFailure("biome", binary, result.error);
  }

  return result.status ?? 1;
}

function runTurboTask(
  root: string,
  mode: string,
  task: string,
  mergeBase: string,
  env: NodeJS.ProcessEnv,
): number {
  const binary = resolveBinary(root, env, TURBO_BIN_ENV, "turbo");
  const result = spawnSync(
    binary,
    ["run", task, `--filter=...[${mergeBase}]`, "--output-logs=errors-only"],
    { cwd: root, stdio: "inherit" },
  );

  if (result.error !== undefined) {
    return spawnFailure("turbo", binary, result.error);
  }

  if (result.status !== 0) {
    process.stderr.write(
      `changed-lane ${mode}: turbo ${task} failed with exit ${result.status ?? "signal"}\n`,
    );
  }

  return result.status ?? 1;
}

/** True when a changed path is an input of the root tsconfig project. */
function affectsRootTypecheck(filePath: string): boolean {
  if (
    filePath === "tsconfig.json" ||
    filePath === "tsconfig.base.json" ||
    filePath === "vitest.shared.ts"
  ) {
    return true;
  }
  if (!filePath.includes("/") && filePath.endsWith(".config.ts")) {
    return true;
  }
  return filePath.startsWith("scripts/") && filePath.endsWith(".ts");
}

function changedFileSkipMessage(mode: string, base: BaseChoice, mergeBase: string): string {
  return (
    `changed-lane ${mode}: no changed files relative to base ${base.ref} ` +
    `(merge-base ${mergeBase.slice(0, 12)}); skipping\n`
  );
}

function runTypecheck(cwd: string, base: BaseChoice, env: NodeJS.ProcessEnv): number {
  const changed = collectChangedFiles(cwd, base);

  if (!changed.ok || changed.root === undefined || changed.files === undefined) {
    return reportChangedFailure(changed);
  }

  const mergeBase = changed.mergeBase ?? "";
  const paths = changed.paths ?? [];
  if (paths.length === 0) {
    process.stdout.write(changedFileSkipMessage("typecheck", base, mergeBase));
    return 0;
  }

  const turboStatus = runTurboTask(changed.root, "typecheck", "typecheck", mergeBase, env);
  if (turboStatus !== 0) {
    return turboStatus;
  }

  if (!paths.some(affectsRootTypecheck)) {
    process.stdout.write(
      "changed-lane typecheck: root tsconfig inputs unchanged; skipping root tsc\n",
    );
    return 0;
  }

  const binary = resolveBinary(changed.root, env, TSC_BIN_ENV, "tsc");
  const result = spawnSync(binary, ["--noEmit", "-p", "tsconfig.json"], {
    cwd: changed.root,
    stdio: "inherit",
  });

  if (result.error !== undefined) {
    return spawnFailure("tsc", binary, result.error);
  }

  return result.status ?? 1;
}

function runChangedTurboMode(
  mode: string,
  task: string,
): (cwd: string, base: BaseChoice, env: NodeJS.ProcessEnv) => number {
  return (cwd, base, env) => {
    const changed = collectChangedFiles(cwd, base);

    if (!changed.ok || changed.root === undefined || changed.files === undefined) {
      return reportChangedFailure(changed);
    }

    const mergeBase = changed.mergeBase ?? "";
    if ((changed.paths?.length ?? 0) === 0) {
      process.stdout.write(changedFileSkipMessage(mode, base, mergeBase));
      return 0;
    }

    return runTurboTask(changed.root, mode, task, mergeBase, env);
  };
}

function runArch(cwd: string, base: BaseChoice, env: NodeJS.ProcessEnv): number {
  const changed = collectChangedFiles(cwd, base);

  if (!changed.ok || changed.root === undefined || changed.mergeBase === undefined) {
    return reportChangedFailure(changed);
  }

  const launcher = resolveArchLauncher(changed.root, env);
  const result = spawnSync(process.execPath, [launcher, "--changed", "--base", changed.mergeBase], {
    cwd: changed.root,
    stdio: "inherit",
  });

  if (result.error !== undefined) {
    return spawnFailure("arch", launcher, result.error);
  }

  return result.status ?? 1;
}

function preflightStages(mergeBase: string, includePackConsumer: boolean): PreflightStage[] {
  const stages: PreflightStage[] = [
    { label: "lockfile sync", args: ["check:lockfile-sync"] },
    { label: "public package metadata", args: ["check:public-packages"] },
    {
      label: "local artifact ignore",
      args: ["exec", "node", "scripts/check-local-artifact-ignore.ts"],
    },
    { label: "lint", args: ["lint"] },
    { label: "typecheck", args: ["typecheck"] },
    {
      label: "manifest/skill drift tests",
      args: [
        "--filter",
        "@mountain/trailstep-policy",
        "exec",
        "vitest",
        "run",
        "src/artifacts/skill.test.ts",
        "src/artifacts/prompt.test.ts",
      ],
    },
    { label: "build", args: ["build"] },
    { label: "public package tarball dry-run", args: ["run", "pack:public:dry-run"] },
    { label: "arch full check", args: ["arch:check", "--check"] },
    { label: "arch changed", args: ["arch:check", "--changed", "--base", mergeBase] },
    { label: "arch ratchet", args: ["arch:check", "--ratchet", "--base", mergeBase] },
    { label: "dead-code gate", args: ["check:dead-code:gate"] },
    { label: "fast tests", args: ["test:fast"] },
    { label: "e2e tests", args: ["test:e2e"] },
  ];

  if (includePackConsumer) {
    stages.push({ label: "packed consumer check", args: ["run", "pack:consumer:check"] });
  }

  return stages;
}

function runPreflight(cwd: string, base: BaseChoice, env: NodeJS.ProcessEnv): number {
  const changed = collectChangedFiles(cwd, base);

  if (!changed.ok || changed.root === undefined || changed.mergeBase === undefined) {
    return reportChangedFailure(changed);
  }

  const mergeBase = changed.mergeBase;
  const includePackConsumer = env[PACK_CONSUMER_ENV]?.trim() === "1";
  const binary = env[PNPM_BIN_ENV]?.trim() || "pnpm";

  if (!includePackConsumer) {
    process.stdout.write(
      `changed-lane preflight: skipping pack:consumer:check (set ${PACK_CONSUMER_ENV}=1 to include it)\n`,
    );
  }

  for (const stage of preflightStages(mergeBase, includePackConsumer)) {
    process.stdout.write(`changed-lane preflight: ${stage.label} — pnpm ${stage.args.join(" ")}\n`);
    const result = spawnSync(binary, stage.args, { cwd: changed.root, stdio: "inherit" });

    if (result.error !== undefined) {
      return spawnFailure("pnpm", binary, result.error);
    }
    if (result.status !== 0) {
      process.stderr.write(
        `changed-lane preflight: stage ${JSON.stringify(stage.label)} failed with exit ${result.status ?? "signal"}\n`,
      );
      return result.status ?? 1;
    }
  }

  return 0;
}

const MODE_RUNNERS: Readonly<
  Record<string, (cwd: string, base: BaseChoice, env: NodeJS.ProcessEnv) => number>
> = {
  lint: runLint,
  typecheck: runTypecheck,
  "test:fast": runChangedTurboMode("test:fast", "test:fast"),
  arch: runArch,
  preflight: runPreflight,
};

function main(argv: readonly string[], env: NodeJS.ProcessEnv, cwd: string): number {
  let parsed: ParsedArguments;

  try {
    parsed = parseArguments(argv);
  } catch (error) {
    process.stderr.write(
      `changed-lane: ${error instanceof Error ? error.message : String(error)}\n\n${HELP}`,
    );
    return 2;
  }

  if (parsed.help) {
    process.stdout.write(HELP);
    return 0;
  }

  if (parsed.mode === undefined) {
    process.stderr.write(`changed-lane: a mode is required\n\n${HELP}`);
    return 2;
  }

  const runner = MODE_RUNNERS[parsed.mode];
  if (runner === undefined) {
    process.stderr.write(
      `changed-lane: unknown mode ${JSON.stringify(parsed.mode)} (known: ${Object.keys(MODE_RUNNERS).join(", ")})\n\n${HELP}`,
    );
    return 2;
  }

  const base = selectBase(parsed, env);
  if (base === undefined) {
    process.stderr.write(
      "changed-lane: no base ref provided. Pass --base <ref> or set " +
        `${BASE_ENV} / ${GITHUB_BASE_ENV}; tried: ${BASE_FLAG}, ${BASE_ENV}, ${GITHUB_BASE_ENV}\n`,
    );
    return 2;
  }

  return runner(cwd, base, env);
}

process.exitCode = main(process.argv.slice(2), process.env, process.cwd());
