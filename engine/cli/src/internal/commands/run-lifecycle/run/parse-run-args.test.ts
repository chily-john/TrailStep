import { describe, expect, it } from "vitest";

import { CliUsageError } from "../../../command-contract/command-contract.js";
import { parseRunArgs } from "./parse-run-args.js";

describe("parseRunArgs", () => {
  it("rejects legacy --resume and --resume=value forms and points users to retry", () => {
    for (const argv of [["--resume"], ["--resume=1"]]) {
      expect(() => parseRunArgs(argv)).toThrow(CliUsageError);
      expect(() => parseRunArgs(argv)).toThrow(/trailstep retry/i);
    }
  });
});
