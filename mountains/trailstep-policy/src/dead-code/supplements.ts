/**
 * Typed consumer supplements for the V-10 classification walk.
 *
 * Each entry names a file and records why the static import walk cannot
 * discover it. The reasons are policy, not prose: a test asserts the committed
 * tables still carry a reason, and the classifier reads the entries directly.
 */

/**
 * Files a test loads through a mechanism the static walk cannot see: here a
 * literal path computed with pathToFileURL(...) so the runtime dynamic import
 * never appears as a static `import("...")` string literal.
 */
export const TEST_CONSUMED_FILES = [
  {
    file: "scripts/arch-inventory.ts",
    reason:
      "mountains/arch/src/repo/arch-inventory.test.ts loads it through pathToFileURL(...).href dynamic import; the static import walk cannot resolve the computed URL",
  },
  {
    file: "scripts/check-local-artifact-ignore.ts",
    reason:
      "mountains/trailstep-policy/src/repo/hygiene.test.ts loads it through pathToFileURL(...).href dynamic import; the static import walk cannot resolve the computed URL",
  },
] as const;

/**
 * Dev configs knip --production treats as dev entries. Imports made by a dev
 * config are dev-tooling consumers, never production consumers, so the walk
 * starts from these configs and classifies what they consume as test support.
 */
export const DEV_TOOLING_CONFIGS = [
  {
    file: "engine/dashboard/vite.config.ts",
    reason:
      "Vite dev-server config; knip --production treats it as a dev entry, so trailstepDashboardPlugin is a dev-tooling import, not production runtime",
  },
] as const;
