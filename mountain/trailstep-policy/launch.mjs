/**
 * TrailStep's source-mode policy launcher. It registers the TrailStep policy
 * pack's repo rules and artifact emitters, then runs the generic checker CLI
 * against the consumer manifest in `.mountain/arch.manifest.json`.
 */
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

process.exitCode = runCli(withChangedBaseFromEnv(process.argv.slice(2)), deps);
