/**
 * Public surface of the whole-graph rules: cycles (G1), layer order (G2), and
 * the cross-group metric (G3). Each answers a question about the import graph
 * as a whole, which is what separates this folder from the folder-structure and
 * declaration rule folders.
 */

export {
  computeDispatcherCycles,
  computeGroupSccs,
  computeOwnerSccs,
  type DispatcherCycles,
  g1Cycles,
  groupSccMetric,
  ownerSccMetric,
} from "./rule-g1.js";
export { g2UpwardImports } from "./rule-g2.js";
export type { CrossGroupMetric } from "./rule-g3.js";
export { g3CrossGroupMetric } from "./rule-g3.js";
