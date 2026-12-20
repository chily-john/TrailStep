import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { writeCapturedStdoutOutput } from "./manifest-working-output.js";

describe("writeCapturedStdoutOutput", () => {
  it("does not extract stdout when extractOutput declares supported: false", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-hook-supported-false-"));
    const outputFile = join(dir, "output.json");
    await writeFile(outputFile, '{"answer":"from-provider-file"}\n', "utf8");

    await writeCapturedStdoutOutput({
      provider: "hook-agent",
      stepId: "review",
      outputFile,
      stdout: 'FINAL ANSWER: {"answer":"from-stdout-hook"}',
      output: { style: "provider-output-file" },
      extractOutputHook: { supported: false },
    });

    await expect(readFile(outputFile, "utf8")).resolves.toBe('{"answer":"from-provider-file"}\n');
  });

  it("extracts stdout when extractOutput declares supported: true", async () => {
    const dir = await mkdtemp(join(tmpdir(), "trailstep-hook-supported-true-"));
    const outputFile = join(dir, "output.json");

    await writeCapturedStdoutOutput({
      provider: "hook-agent",
      stepId: "review",
      outputFile,
      stdout: 'FINAL ANSWER: {"answer":"from-stdout-hook"}',
      output: { style: "provider-output-file" },
      extractOutputHook: { supported: true },
    });

    await expect(readFile(outputFile, "utf8")).resolves.toBe('{"answer":"from-stdout-hook"}\n');
  });
});
