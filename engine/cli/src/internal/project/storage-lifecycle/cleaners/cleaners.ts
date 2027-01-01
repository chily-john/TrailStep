/**
 * Front door for CLI storage lifecycle cleaner resolution and execution.
 * Only this door is imported by `storage-lifecycle.ts` and `storage-command.ts`.
 */

export { createCliStorageLifecycleCleanerInvoker } from "./cleaner-runner.js";
