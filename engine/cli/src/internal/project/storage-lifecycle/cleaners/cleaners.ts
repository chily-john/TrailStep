/**
 * Front door for CLI storage lifecycle cleaner resolution and execution.
 * Only this door is imported by `storage-lifecycle.ts` and `storage-command.ts`.
 */

export {
  type CleanerProcessOutcomeKind,
  type CleanerProcessResult,
  type RunCleanerProcessOptions,
  runCleanerProcess,
} from "./cleaner-process.js";
export {
  CleanerResolutionError,
  type CleanerResolutionErrorCode,
  type ResolvedStorageCleanerModule,
  type ResolveStorageCleanerReferenceOptions,
  resolveStorageCleanerReference,
} from "./cleaner-resolution.js";
export { createCliStorageLifecycleCleanerInvoker } from "./cleaner-runner.js";
