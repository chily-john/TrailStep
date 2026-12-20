import { describe, expect, it } from "vitest";
import {
  absoluteDone,
  absoluteFail,
  defineWorkflow,
  done,
  fail,
  parallel,
  step,
} from "../../../../../api/authoring.js";
import { shapeContinuationNode } from "./result-shaping.js";

const splitPostMarker = () => done({ post: true });

describe("shapeContinuationNode", () => {
  it("shapes a continuation array split and spreads split post continuations", () => {
    const node = [step({ id: "one" }).do(done)({}), step({ id: "two" }).do(done)({})];
    const shaped = shapeContinuationNode(node, {
      source: "step parent",
      returnContinuationArrays: true,
      splitPostContinuations: () => ({
        postContinuation: splitPostMarker,
        afterPostContinuation: splitPostMarker,
        afterPostContinuations: [splitPostMarker],
      }),
    });

    expect(shaped).toEqual({
      kind: "result",
      result: {
        status: "split",
        nodes: node,
        source: "step parent",
        postContinuation: splitPostMarker,
        afterPostContinuation: splitPostMarker,
        afterPostContinuations: [splitPostMarker],
      },
    });
  });

  it("shapes a parallel split preserving parallel options and the node post continuation", () => {
    const child = step({ id: "child" }).do(done)({});
    const nodePost = () => done({ from: "node-post" });
    const parallelNode = parallel([child], {
      failurePolicy: "all-settled",
      concurrency: 2,
    }).post(nodePost);
    const seenPostArguments: unknown[] = [];

    const shaped = shapeContinuationNode(parallelNode, {
      source: "step parent",
      returnContinuationArrays: true,
      splitPostContinuations: (postContinuation) => {
        seenPostArguments.push(postContinuation);
        return {
          ...(postContinuation === undefined ? {} : { postContinuation }),
          afterPostContinuation: splitPostMarker,
        };
      },
    });

    expect(seenPostArguments).toEqual([nodePost]);
    expect(shaped).toEqual({
      kind: "result",
      result: {
        status: "split",
        nodes: parallelNode.nodes,
        source: "step parent",
        parallelOptions: { failurePolicy: "all-settled", concurrency: 2 },
        postContinuation: nodePost,
        afterPostContinuation: splitPostMarker,
      },
    });
  });

  it("shapes absolute done and absolute fail nodes only when continuation arrays are returned", () => {
    const context = {
      source: "error continuation for step parent",
      splitPostContinuations: () => ({}),
    };
    const absoluteDoneNode = absoluteDone({ value: 3 }, { message: "all done" });
    const absoluteFailNode = absoluteFail(
      { code: "stopped", message: "stopped early" },
      { message: "failed outright" },
    );

    expect(
      shapeContinuationNode(absoluteDoneNode, {
        ...context,
        returnContinuationArrays: true,
      }),
    ).toEqual({
      kind: "result",
      result: { status: "absoluteSuccess", output: { value: 3 }, message: "all done" },
    });
    expect(
      shapeContinuationNode(absoluteFailNode, {
        ...context,
        returnContinuationArrays: true,
      }),
    ).toEqual({
      kind: "result",
      result: {
        status: "absoluteFailure",
        failure: { code: "stopped", message: "stopped early" },
        message: "failed outright",
      },
    });

    expect(shapeContinuationNode(absoluteDoneNode, context)).toEqual({
      kind: "result",
      result: {
        status: "failure",
        failure: {
          code: "unsupported_continuation",
          message:
            "error continuation for step parent returned an absolute done continuation, a continuation form that must be scheduled by the workflow scheduler rather than returned from a step result.",
        },
      },
      failureKind: "unsupported",
    });
    expect(shapeContinuationNode(absoluteFailNode, context)).toEqual({
      kind: "result",
      result: {
        status: "failure",
        failure: {
          code: "unsupported_continuation",
          message:
            "error continuation for step parent returned an absolute fail continuation, a continuation form that must be scheduled by the workflow scheduler rather than returned from a step result.",
        },
      },
      failureKind: "unsupported",
    });
  });

  it("shapes fail and invalid nodes to their failure results and preserves the message", () => {
    const context = {
      source: "step parent",
      splitPostContinuations: () => ({}),
    };

    expect(
      shapeContinuationNode(
        fail({ code: "author_failed", message: "author failure" }, { message: "fail message" }),
        context,
      ),
    ).toEqual({
      kind: "result",
      result: {
        status: "failure",
        failure: { code: "author_failed", message: "author failure" },
        message: "fail message",
      },
      failureKind: "fail",
    });
    expect(shapeContinuationNode({ nope: true } as never, context)).toEqual({
      kind: "result",
      result: {
        status: "failure",
        failure: {
          code: "invalid_continuation",
          message: "step parent returned an invalid continuation node.",
        },
      },
      failureKind: "invalid",
    });
  });

  it("passes done, step, and workflow invocation nodes through as the next node", () => {
    const childWorkflow = defineWorkflow<Record<string, never>, Record<string, never>>({
      id: "shape-continuation-child",
      start: () => done({}),
    });
    const nodes = [done({ value: 1 }), step({ id: "next-step" }).do(done)({}), childWorkflow({})];

    for (const node of nodes) {
      expect(
        shapeContinuationNode(node, {
          source: "step parent",
          splitPostContinuations: () => ({}),
        }),
      ).toEqual({ kind: "next", node, source: "step parent" });
    }
  });
});
