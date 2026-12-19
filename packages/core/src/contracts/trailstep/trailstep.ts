// Shared TrailStep project-layout constants and storage-lifecycle duration
// parsing. These are rank-1 primitives: config parsing, the run store and the
// runtime all need them, but none of those layers may import each other for
// them.

/** Name of the per-project TrailStep state directory (e.g. `<cwd>/.trailstep`). */
export const TRAILSTEP_DIR_NAME = ".trailstep";

/** Reserved runs-root child that holds archived run payloads and manifests. */
export const RUNS_ARCHIVE_DIR_NAME = ".archive";

export function parseStorageLifecycleDurationDays(value: string): number | undefined {
  const match = /^(\d+(?:\.\d+)?)(ms|s|m|h|d|w)$/u.exec(value.trim());
  if (match === null) {
    return undefined;
  }
  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount < 0) {
    return undefined;
  }
  const unit = match[2] as "ms" | "s" | "m" | "h" | "d" | "w";
  const daysByUnit: Record<typeof unit, number> = {
    ms: 1 / 86_400_000,
    s: 1 / 86_400,
    m: 1 / 1_440,
    h: 1 / 24,
    d: 1,
    w: 7,
  };
  return amount * daysByUnit[unit];
}
