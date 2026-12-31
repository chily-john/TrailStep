/**
 * Rank-0 storage eligibility and run-lock ownership vocabulary.
 *
 * These literal unions are shared by the run store's strict eligibility gate,
 * the public runs surface, and layer-provided storage cleaners. They are
 * declared here as one leaf contract with no internal imports so no higher
 * layer has to duplicate the vocabulary.
 */

/**
 * Strict ownership observation for a run-lock holder. `unknown` is distinct
 * from `dead`: mutation is allowed only when absence is proved.
 */
export type RunLockOwnerState = "live" | "dead" | "unknown";

/**
 * Outcome of the strict, bounded storage-facing event-trail read. Absent,
 * truncated and unreadable evidence stay distinct.
 */
export type StorageEventReadStatus =
  | "complete"
  | "missing"
  | "partial"
  | "malformed"
  | "unreadable"
  | "aborted";

/**
 * Retained for public shape compatibility. Track snapshots are no longer read
 * or written, so `assessStorageEligibility` always reports `"missing"`.
 */
export type StorageTrackObservation = "missing" | "readable" | "unreadable";

export type StorageLockObservation = "missing" | RunLockOwnerState | "malformed" | "unreadable";

export type StorageEligibilityCode =
  | "eligible"
  | "events-missing"
  | "events-partial"
  | "events-malformed"
  | "events-unreadable"
  | "events-aborted"
  | "terminal-missing"
  | "pinned"
  | "pin-unreadable"
  | "lock-live"
  | "lock-owner-unknown"
  | "lock-malformed"
  | "lock-unreadable";
