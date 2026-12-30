/**
 * TrailStep's source-mode policy launcher. It registers the TrailStep policy
 * pack's repo rules and artifact emitters, then runs the generic checker CLI
 * against the consumer manifest in `.mountain/arch.manifest.json`.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

process.env.ARCH_SOURCE_MODE = "1";
await import("../arch/typescript-loader.mjs");

const { runCli, defaultDeps, createRuleRegistry } = await import("../arch/src/index.ts");

/**
 * TrailStep's private changed-base environment policy. The generic CLI accepts
 * only an explicit `--base`, so the consumer launcher translates the shared
 * TrailStep/GitHub environment contract into `--base` for changed mode. The
 * value stays a raw ref (precedence TRAILSTEP_CHANGED_BASE, then
 * GITHUB_BASE_REF); the generic CLI resolves it (including `origin/<ref>`),
 * matching `scripts/changed-lane.ts` so `lint:changed` and `arch:check` agree.
 */
function withChangedBaseFromEnv(argv) {
  if (!argv.includes("--changed")) {
    return argv;
  }
  if (argv.some((arg) => arg === "--base" || arg.startsWith("--base="))) {
    return argv;
  }
  const env = process.env;
  const ref = env.TRAILSTEP_CHANGED_BASE?.trim() || env.GITHUB_BASE_REF?.trim() || "";
  return ref.length === 0 ? argv : [...argv, "--base", ref];
}

const { findRepoRoot } = await import("./src/repo/root.ts");
const { TRAILSTEP_RULES } = await import("./src/rules/rules.ts");
const { SKILL_ARTIFACT_PATH, PROMPT_ARTIFACT_PATH, writeSkill, writePrompt } = await import(
  "./src/artifacts/artifacts.ts"
);
const { COMMITTED_KNIP_REVIEW, TEST_CONSUMED_FILES, DEV_TOOLING_CONFIGS } = await import(
  "./src/dead-code/dead-code.ts"
);

let repoRoot;
try {
  repoRoot = findRepoRoot(process.cwd());
} catch {
  // --help and usage errors do not need a project root.
}
const cliArgs = process.argv.slice(2);

function diagnosePinsBaseRef(argv) {
  const index = argv.indexOf("--base");
  if (index === -1) {
    return "HEAD";
  }
  const value = argv[index + 1];
  if (value === undefined || value.startsWith("-")) {
    console.error("arch:diagnose-pins: --base requires a git ref.");
    process.exit(2);
  }
  return value;
}

if (cliArgs.includes("--diagnose-pins")) {
  if (repoRoot === undefined) {
    console.error("arch:diagnose-pins: no project root with .mountain/arch.manifest.json found.");
    process.exit(2);
  }
  const baseRef = diagnosePinsBaseRef(cliArgs);
  let currentManifest;
  let baseManifest;
  try {
    currentManifest = JSON.parse(
      readFileSync(join(repoRoot, ".mountain", "arch.manifest.json"), "utf8"),
    );
  } catch (error) {
    console.error(
      `arch:diagnose-pins: cannot read .mountain/arch.manifest.json: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(2);
  }
  const baseResult = spawnSync("git", ["show", `${baseRef}:.mountain/arch.manifest.json`], {
    cwd: repoRoot,
    encoding: "utf8",
  });
  if (baseResult.status !== 0) {
    console.error(
      `arch:diagnose-pins: cannot read ${baseRef}:.mountain/arch.manifest.json from git: ${baseResult.stderr.trim()}`,
    );
    process.exit(2);
  }
  try {
    baseManifest = JSON.parse(baseResult.stdout);
  } catch (error) {
    console.error(
      `arch:diagnose-pins: ${baseRef}:.mountain/arch.manifest.json is not valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
    process.exit(2);
  }
  const { diagnosePinDrift, renderPinDriftReport } = await import("./src/pins/pins.ts");
  process.stdout.write(
    renderPinDriftReport(diagnosePinDrift(baseRef, baseManifest, currentManifest)),
  );
  process.exitCode = 0;
} else {
  const deps = {
    ...defaultDeps(),
    ...(repoRoot === undefined ? {} : { repoRoot }),
    ruleRegistry: createRuleRegistry(TRAILSTEP_RULES),
    artifactWriters: {
      renderSkill: writeSkill,
      renderPrompt: writePrompt,
      skillArtifactPath: SKILL_ARTIFACT_PATH,
      promptArtifactPath: PROMPT_ARTIFACT_PATH,
    },
    deadCodeConfig: {
      knipConfigReview: COMMITTED_KNIP_REVIEW,
      surfaceConsumers: {
        testConsumedFiles: TEST_CONSUMED_FILES,
        devToolingConfigs: DEV_TOOLING_CONFIGS,
      },
      backlogPath: ".mountain/arch/dead-code-backlog.json",
    },
  };

  process.exitCode = runCli(withChangedBaseFromEnv(cliArgs), deps);
}
