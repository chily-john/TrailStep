import { readRunEvents } from "../../run-store/artifacts/artifacts.js";
import { deriveRunState, type RunStateBranch } from "../../run-store/run-state/run-state.js";

export async function readDerivedRunState(runDir: string) {
  return deriveRunState(await readRunEvents(runDir));
}

export async function readDerivedBranches(runDir: string): Promise<readonly RunStateBranch[]> {
  return (await readDerivedRunState(runDir)).branches;
}

export async function readDerivedBranch(runDir: string, branchId: string): Promise<RunStateBranch> {
  const branch = (await readDerivedBranches(runDir)).find((entry) => entry.branchId === branchId);
  if (branch === undefined) {
    throw new Error(`branch ${branchId} missing from derived run state`);
  }
  return branch;
}

export async function readDerivedTrack(runDir: string): Promise<Record<string, unknown>> {
  const state = await readDerivedRunState(runDir);
  return {
    runId: state.runId,
    ...(state.workflowId === undefined ? {} : { workflowId: state.workflowId }),
    status: state.status,
    failurePolicy: state.failurePolicy,
    rootBranchId: state.rootBranchId,
    splitOccurred: state.splitOccurred,
    branches: state.branches.map((branch) => branch.branchId),
    ...(state.terminalBranchId === undefined ? {} : { terminalBranchId: state.terminalBranchId }),
    ...(state.terminalKind === undefined ? {} : { terminalKind: state.terminalKind }),
    ...(state.terminalOutput === undefined ? {} : { terminalOutput: state.terminalOutput }),
    ...(state.failure === undefined ? {} : { failure: state.failure }),
  };
}
