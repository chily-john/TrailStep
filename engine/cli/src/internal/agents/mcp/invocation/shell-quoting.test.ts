import { describe, expect, it } from "vitest";

import { quoteForShell, quoteShellArgument } from "./shell-quoting.js";

describe("shell-quoting", () => {
  it("keeps existing quoteForShell display behavior", () => {
    expect(quoteForShell("plain")).toBe("plain");
    expect(quoteForShell("two words")).toBe('"two words"');
    expect(quoteForShell('say "hi"')).toBe('"say \\"hi\\""');
  });

  it("single-quotes shell arguments and escapes embedded single quotes", () => {
    expect(quoteShellArgument("plain")).toBe("'plain'");
    expect(quoteShellArgument('{"answer":""}')).toBe('\'{"answer":""}\'');
    expect(quoteShellArgument("it's")).toBe("'it'\\''s'");
    expect(quoteShellArgument('$HOME `date` "quoted"')).toBe("'$HOME `date` \"quoted\"'");
  });
});
