import { describe, expect, it } from "vitest";

import { argvRequestsMachineJson } from "./machine.js";

describe("argvRequestsMachineJson", () => {
  it.each([
    ["pipe expression --json", ["pipe", "a | b", "--json"], true],
    ["pipe save --json", ["pipe", "a | b", "--save", "name", "--json"], true],
    ["pipe input --json", ["pipe", "a | b", "--input", "{}", "--json"], true],
    ["pipe input-file --json", ["pipe", "a | b", "--input-file", "in.json", "--json"], true],
    ["pipe set --json", ["pipe", "a | b", "--set", "a=b", "--json"], true],
    ["pipe unknown override before --json", ["pipe", "a | b", "--key", "v", "--json"], true],
    ["pipe force --json", ["pipe", "a | b", "--force", "--json"], true],
    ["pipe flags before expression", ["pipe", "--save", "name", "a | b", "--json"], true],
    ["pipe no args", ["pipe"], false],
    ["pipe expression without json", ["pipe", "a | b"], false],
    ["pipe --save consumes --json", ["pipe", "a | b", "--save", "--json"], false],
    ["pipe --input consumes --json", ["pipe", "a | b", "--input", "--json"], false],
    ["pipe --input-file consumes --json", ["pipe", "a | b", "--input-file", "--json"], false],
    ["pipe --set consumes --json", ["pipe", "a | b", "--set", "--json"], false],
    ["pipe unknown flag consumes --json", ["pipe", "a | b", "--config", "--json"], false],
    ["run command --json", ["run", "--json"], true],
    ["fallback workflow --json", ["./wf.mjs", "--json"], true],
    ["workflows --json", ["workflows", "list", "--json"], true],
    ["runs --json", ["runs", "--json"], true],
    ["schedule --json", ["schedule", "due", "--json"], true],
    ["storage status --json", ["storage", "status", "--json"], true],
    ["storage gc --json", ["storage", "gc", "--json"], true],
    ["storage gc --dry-run --json", ["storage", "gc", "--dry-run", "--json"], true],
    ["storage restore --json selects machine", ["storage", "restore", "run-1", "--json"], true],
    ["storage status without json", ["storage", "status"], false],
    ["output --json", ["output", "run-1", "--json"], true],
    ["watch --json", ["watch", "run-1", "--json"], true],
    ["answer --machine-json", ["answer", "run-1", "wait-1", "--machine-json"], true],
    ["answer --json value is not machine", ["answer", "run-1", "wait-1", "--json", "{}"], false],
    ["continue --machine-json", ["continue", "run-1", "--machine-json"], true],
    ["continue --json value is not machine", ["continue", "--json", "{}"], false],
    ["output --field consumes --json", ["output", "run-1", "--field", "--json"], false],
    ["run rejected --resume still selects machine", ["run", "--resume", "--json"], true],
    ["input-template literal without json", ["input-template", "./wf.mjs"], false],
    [
      "input-template literal ignores trailing json",
      ["input-template", "./wf.mjs", "--json"],
      false,
    ],
    ["retry literal without json", ["retry", "a", "run-1"], false],
    ["add literal without json", ["add", "./wf.mjs"], false],
    ["open literal without json", ["open"], false],
  ])("%s", (_label, argv, expected) => {
    expect(argvRequestsMachineJson(argv)).toBe(expected);
  });
});
