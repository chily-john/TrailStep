// Front door for the wait flow: park on a wait or check phase and resume one.
export { handleResumedWaitPhase, handleWaitPhase } from "./phase.js";
export {
  claimWaitId,
  findStaticDuplicateWaitId,
  waitPhaseMatchesId,
} from "./validation.js";
export type { HandleWaitResult, ResumedWaitDetails, WaitingWait } from "./wait.types.js";
