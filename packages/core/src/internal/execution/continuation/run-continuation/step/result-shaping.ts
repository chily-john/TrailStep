import type { ContinuationResult } from "../../../../authoring/step/step.js";
import {
  isAbsoluteDoneNode,
  isAbsoluteFailNode,
  isDoneNode,
  isFailNode,
  isParallelNode,
  isStepNode,
} from "../../../../authoring/step/step.js";
import { isWorkflowInvocationNode } from "../../../../authoring/workflow/workflow.js";
import { continuationFailure, unsupportedContinuationFailure } from "./failures.js";
import type {
  ContinuationPostHandler,
  RunContinuationResult,
  StepPostContinuations,
} from "./step.types.js";

interface ShapeContinuationNodeOptions {
  readonly source: string;
  readonly returnContinuationArrays?: boolean;
  readonly splitPostContinuations: (
    postContinuation: ContinuationPostHandler | undefined,
  ) => StepPostContinuations;
}

type ShapedContinuationNode =
  | { readonly kind: "next"; readonly node: ContinuationResult; readonly source: string }
  | {
      readonly kind: "result";
      readonly result: RunContinuationResult;
      readonly failureKind?: "unsupported" | "invalid" | "fail";
    };

/**
 * The single continuation-result shaping rule shared by every continuation
 * boundary: terminal forms (done/fail/absolute), scheduler split forms with
 * their parallel options and post continuation spreads, unsupported forms,
 * invalid nodes, and pass-through step/invocation/done nodes.
 */
export function shapeContinuationNode(
  node: ContinuationResult,
  options: ShapeContinuationNodeOptions,
): ShapedContinuationNode {
  const { source, returnContinuationArrays, splitPostContinuations } = options;

  if (returnContinuationArrays === true && Array.isArray(node)) {
    return {
      kind: "result",
      result: {
        status: "split",
        nodes: node,
        source,
        ...splitPostContinuations(undefined),
      },
    };
  }

  if (returnContinuationArrays === true && isParallelNode(node)) {
    return {
      kind: "result",
      result: {
        status: "split",
        nodes: node.nodes,
        source,
        ...(node.options === undefined ? {} : { parallelOptions: node.options }),
        ...splitPostContinuations(node.postContinuation),
      },
    };
  }

  if (returnContinuationArrays === true && isAbsoluteDoneNode(node)) {
    return {
      kind: "result",
      result: {
        status: "absoluteSuccess",
        output: node.output,
        ...(node.message === undefined ? {} : { message: node.message }),
      },
    };
  }

  if (returnContinuationArrays === true && isAbsoluteFailNode(node)) {
    return {
      kind: "result",
      result: {
        status: "absoluteFailure",
        failure: node.failure,
        ...(node.message === undefined ? {} : { message: node.message }),
      },
    };
  }

  const unsupportedFailure = unsupportedContinuationFailure(node, source);
  if (unsupportedFailure !== undefined) {
    return {
      kind: "result",
      result: { status: "failure", failure: unsupportedFailure },
      failureKind: "unsupported",
    };
  }

  if (isFailNode(node)) {
    return {
      kind: "result",
      result: {
        status: "failure",
        failure: node.failure,
        ...(node.message === undefined ? {} : { message: node.message }),
      },
      failureKind: "fail",
    };
  }

  if (isDoneNode(node) || isStepNode(node) || isWorkflowInvocationNode(node)) {
    return { kind: "next", node, source };
  }

  return {
    kind: "result",
    result: { status: "failure", failure: continuationFailure(source) },
    failureKind: "invalid",
  };
}
