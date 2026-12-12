/**
 * One repo-shape assertion failure, shared by every shape guard.
 *
 * The package-tsconfig guard and the export-surface guard assert different
 * keys of different files, but a failure is the same record in both: the key
 * that is wrong, the value that was found, and the one-line fix. Keeping one
 * declaration here means a reader of either guard's message learns one shape,
 * and a third repo-shape guard inherits it instead of restating it.
 *
 * It is deliberately not `readonly`: the guards build these records literally
 * as they walk a config, and the record is returned, never mutated afterwards.
 */
export interface RepoShapeViolation {
  key: string;
  actual: unknown;
  fix: string;
}
