/**
 * TrailStep's source-mode policy launcher. It registers the TrailStep policy
 * pack's repo rules and artifact emitters, then runs the generic checker CLI
 * against the consumer manifest in `.mountain/arch.manifest.json`.
 */
process.env.ARCH_SOURCE_MODE = "1";
await import("../arch/typescript-loader.mjs");

const { runCli, defaultDeps, createRuleRegistry } = await import("../arch/src/index.ts");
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
    backlogPath: ".trailstep/arch/dead-code-backlog.json",
  },
};

process.exitCode = runCli(process.argv.slice(2), deps);
