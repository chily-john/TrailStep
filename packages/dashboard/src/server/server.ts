/**
 * Front door for the dashboard's local API server.
 *
 * Three modules make one capability: `runs.ts` projects core run summaries,
 * `events.ts` reads and streams a run's event trail, and `vite-plugin.ts`
 * mounts both on the dev server. `vite.config.ts` and the client import this
 * module and never a sibling file.
 *
 * The list below is explicit on purpose: it is the folder's declared API, not a
 * convenience barrel, so a module that stops exporting a name breaks here
 * rather than silently disappearing from the capability surface.
 *
 * `test-fixtures.ts` stays off the door: it is test support, not a surface.
 * `vite-plugin.ts` reaches for `vite` with `import type` alone, so re-exporting
 * it here adds no runtime dependency on the bundler.
 */

export { readDashboardRunEvents, streamRunEvents } from "./events";
export { type DashboardRunSummary, listRuns } from "./runs";
export { trailstepDashboardPlugin } from "./vite-plugin";
