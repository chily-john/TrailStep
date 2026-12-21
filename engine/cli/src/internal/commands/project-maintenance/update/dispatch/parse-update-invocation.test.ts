import { describe, expect, it } from "vitest";

import { CliUsageError } from "../../../../command-contract/command-contract.js";
import { resolveCommand } from "../../../registry/command-registry.js";
import { parseUpdateInvocation } from "./parse-update-invocation.js";

describe("parseUpdateInvocation", () => {
  it("parses bare update as global CLI update scope", () => {
    expect(parseUpdateInvocation(["update"])).toEqual({
      scope: { kind: "global" },
      force: false,
      assumeYes: false,
    });
  });

  it("parses explicit update scopes", () => {
    expect(parseUpdateInvocation(["update", "--all"])).toMatchObject({
      scope: { kind: "all" },
    });
    expect(parseUpdateInvocation(["update", "--project"])).toMatchObject({
      scope: { kind: "project" },
    });
    expect(parseUpdateInvocation(["update", "--workflows"])).toMatchObject({
      scope: { kind: "workflows" },
    });
    expect(parseUpdateInvocation(["update", "--workflow=review"])).toMatchObject({
      scope: { kind: "workflow", name: "review" },
    });
    expect(parseUpdateInvocation(["update", "--workflow", "review"])).toMatchObject({
      scope: { kind: "workflow", name: "review" },
    });
  });

  it("rejects the retired --check option", () => {
    expect(() => parseUpdateInvocation(["update", "--workflows", "--check"])).toThrow(
      /Unknown option: --check/,
    );
  });

  it("parses force and assume-yes options", () => {
    expect(parseUpdateInvocation(["update", "--force", "--assume-yes"])).toEqual({
      scope: { kind: "global" },
      force: true,
      assumeYes: true,
    });
  });

  it("parses yes as an assume-yes alias", () => {
    expect(parseUpdateInvocation(["update", "--yes"])).toEqual({
      scope: { kind: "global" },
      force: false,
      assumeYes: true,
    });
  });

  it("rejects mutually exclusive scope flags", () => {
    expect(() => parseUpdateInvocation(["update", "--all", "--workflows"])).toThrow(CliUsageError);
    expect(() => parseUpdateInvocation(["update", "--workflows", "--workflow", "review"])).toThrow(
      /Choose only one update scope/,
    );
  });

  it("rejects unknown options with usage text", () => {
    expect(() => parseUpdateInvocation(["update", "--bogus"])).toThrow(/Unknown option: --bogus/);
    expect(() => parseUpdateInvocation(["update", "--bogus"])).toThrow(/trailstep update/);
  });

  it("registers update before workflow fallback", () => {
    expect(resolveCommand(["update"]).name).toBe("update");
  });
});
