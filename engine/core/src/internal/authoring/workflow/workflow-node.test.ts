import { describe, expect, it } from "vitest";

import { done } from "../step/step.js";
import type { Workflow, WorkflowInvocationNode } from "./workflow.js";
import { isWorkflowInvocationNode } from "./workflow.js";

describe("isWorkflowInvocationNode", () => {
  it("identifies workflow invocation nodes and preserves invocation metadata without calling post", () => {
    let postCalls = 0;
    const post = (_output: { ok: boolean }) => {
      postCalls += 1;
      return done({ complete: true });
    };
    const workflow: Workflow<{ value: number }, { ok: boolean }> = {
      id: "child-workflow",
      inputShape: { value: "number" },
      outputShape: { ok: "boolean" },
      start: () => done({ ok: true }),
    };
    const invocationNode: WorkflowInvocationNode<{ value: number }, { ok: boolean }> = {
      kind: "workflowInvocation",
      workflow,
      input: { value: 1 },
      options: {
        branchId: "child-branch",
      },
      postContinuation: post,
      post(continuation) {
        return { ...this, postContinuation: continuation };
      },
    };

    expect(isWorkflowInvocationNode(invocationNode)).toBe(true);
    expect(invocationNode.workflow).toBe(workflow);
    expect(invocationNode.input).toEqual({ value: 1 });
    expect(invocationNode.options?.branchId).toBe("child-branch");
    expect(invocationNode.postContinuation).toBe(post);
    expect(postCalls).toBe(0);
  });
});
