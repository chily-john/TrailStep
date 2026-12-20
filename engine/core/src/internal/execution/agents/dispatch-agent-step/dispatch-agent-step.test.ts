import { describe, expect, it } from "vitest";
import { resolvePromptDispatchMode } from "./dispatch-agent-step.js";

describe("resolvePromptDispatchMode", () => {
  it("selects working mode by default and for explicit working prompts", () => {
    expect(resolvePromptDispatchMode({})).toEqual({ kind: "working" });
    expect(resolvePromptDispatchMode({ mode: "working", output: { answer: "string" } })).toEqual({
      kind: "working",
    });
  });

  it("selects interactive mode and derives the output mode from the prompt output", () => {
    expect(resolvePromptDispatchMode({ mode: "interactive" })).toEqual({
      kind: "interactive",
      outputMode: "session-file",
    });
    expect(
      resolvePromptDispatchMode({ mode: "interactive", output: { answer: "string" } }),
    ).toEqual({
      kind: "interactive",
      outputMode: "json",
    });
  });
});
