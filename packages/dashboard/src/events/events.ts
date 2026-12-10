/**
 * Front door for the dashboard's event client.
 *
 * Two modules make one capability: `connector.ts` talks to the local API and
 * turns run events into a stream, `reducer.ts` folds that stream into the rows
 * the app renders. `App.svelte` imports clients through this module and never
 * a sibling file.
 *
 * The list below is explicit on purpose: it is the folder's declared API, not a
 * convenience barrel, so a module that stops exporting a name breaks here
 * rather than silently disappearing from the capability surface.
 */

export {
  type ConnectRunEventStreamOptions,
  connectRunEventStream,
  type DashboardRunsResponse,
  fetchDashboardRuns,
} from "./connector";
export {
  type DashboardEventRow,
  type DashboardEventsAction,
  type DashboardEventsState,
  reduceDashboardEvents,
} from "./reducer";
