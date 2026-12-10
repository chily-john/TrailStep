import { describe, expect, it } from "vitest";

import { CliUsageError } from "../../../command-contract/command-contract.js";
import { parseRunArgs } from "./parse-run-args.js";

describe("parseRunArgs", () => {
  it("rejects legacy --resume and points users to retry", () => {
    expect(() => parseRunArgs(["--resume"])).toThrow(CliUsageError);
    expect(() => parseRunArgs(["--resume"])).toThrow(/trailstep retry/i);
  });
});
