export { runWorkflow } from "@trailstep/core";

export const trailtestPackageMarker = "@trailstep/trailtest";

export { expectEventSequence } from "./expect-event-sequence.js";
export {
  type FakeOutputRoute,
  type FakeOutputRouteInput,
  fakeOutputFileHandler,
} from "./fake-output-file-handler.js";
export {
  assertProviderManifestContract,
  type ProviderManifestContractExpectation,
} from "./provider-contract.js";
export {
  type RunSpawnedCliOptions,
  type RunSpawnedCliResult,
  runSpawnedCli,
  SpawnedCliError,
  type SpawnedCliFailureReason,
} from "./run-cli.js";
export {
  type RunWorkflowWithStubsOptions,
  runWorkflowWithStubs,
  stubSubWorkflow,
} from "./run-workflow-with-stubs.js";
export {
  cleanupTmpProjects,
  type InitGitRepoOptions,
  initGitRepoInto,
  tmpDir,
  tmpGitRepo,
  tmpProject,
  withEnv,
} from "./sandbox.js";
export {
  discoverStepIds,
  type StepDiscovery,
  type StepIdSite,
  type UnreadableStepId,
} from "./step-id-scanner.js";
export {
  createStubAgentRunner,
  type StubAgentRunnerOptions,
  type StubProviderConfig,
  type StubProviderConfigOptions,
  stubProviderConfig,
} from "./stub-agent.js";
export {
  type RunSurfaceSmokeOptions,
  type RunSurfaceSmokeResult,
  runSurfaceSmoke,
} from "./surface-smoke.js";
export {
  DEFAULT_SLOW_TEST_THRESHOLD_MS,
  SLOW_TEST_THRESHOLD_ENV,
  SlowTestReporter,
} from "./vitest-slow-reporter.js";
export {
  type AnsweredPendingWait,
  type AnswerPendingWaitOptions,
  answerPendingWait,
  type PendingWait,
  type ReadPendingWaitOptions,
  readPendingWait,
  WaitAnswerError,
  type WaitForOptions,
  waitFor,
} from "./wait-answer.js";
