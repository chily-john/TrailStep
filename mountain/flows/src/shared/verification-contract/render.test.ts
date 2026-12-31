import { describe, expect, it } from "vitest";

import {
  type ResolvedVerificationContract,
  verificationContractSection,
} from "./verification-contract.js";

const fullContract: ResolvedVerificationContract = {
  schemaVersion: 1,
  source: "file",
  commands: {
    edit: "pnpm lint",
    focusedTests: "pnpm --filter @mountain/flows test:fast",
    fullGate: "pnpm verify",
    realSurface: "pnpm build",
    generatedSync: "pnpm arch:check --emit-skill .agents/skills/trailstep-architecture/SKILL.md",
  },
  guidance: "Focused variants: `pnpm exec vitest run <file>`.",
};

describe("verificationContractSection", () => {
  it("renders the heading, source, canonical command order, guidance and role guidance", () => {
    const section = verificationContractSection(fullContract);

    expect(section.startsWith("## Project verification contract\n\n")).toBe(true);
    expect(section).toContain("Source: file (.mountain/verification.json)");
    expect(section).toContain("- edit: `pnpm lint`");
    expect(section).toContain("- focusedTests: `pnpm --filter @mountain/flows test:fast`");
    expect(section).toContain("- fullGate: `pnpm verify`");
    expect(section).toContain("- realSurface: `pnpm build`");
    expect(section).toContain(
      "- generatedSync: `pnpm arch:check --emit-skill .agents/skills/trailstep-architecture/SKILL.md`",
    );
    expect(section.indexOf("- edit:")).toBeLessThan(section.indexOf("- focusedTests:"));
    expect(section.indexOf("- focusedTests:")).toBeLessThan(section.indexOf("- fullGate:"));
    expect(section.indexOf("- fullGate:")).toBeLessThan(section.indexOf("- realSurface:"));
    expect(section.indexOf("- realSurface:")).toBeLessThan(section.indexOf("- generatedSync:"));

    expect(section).toContain("Guidance:\nFocused variants: `pnpm exec vitest run <file>`.");
    expect(section).toContain("Implementers:");
    expect(section).toContain("do not run the full gate by default");
    expect(section).toContain("Reviewers:");
    expect(section).toContain("verify the recorded evidence");
    expect(section).toContain("Validators:");
    expect(section).toContain("run fullGate and realSurface as verification");
    expect(section).toContain("generatedSync is regenerate-only and is not validator verification");
    expect(section).toContain("Structural done gate:");
    expect(section).toContain("fresh reviewer evidence plus fresh runner verify evidence");
    expect(section).toContain("validator and real-surface observation are prompt guidance");
    expect(section).toContain(
      "generatedSync is a REGENERATE command that writes tracked generated files",
    );
    expect(section).toContain(
      "not a read-only drift check and is excluded from deterministic verify",
    );
    expect(section).toContain("only synthesizes smoke or test:e2e and never build");
    expect(section).toContain(
      "may still be a self-contained build rather than a full smoke exercise",
    );
  });

  it("renders read-only mode without imperative role guidance or command notes", () => {
    const section = verificationContractSection(fullContract, "readonly");
    expect(section).toContain("Read-only context (read-only rendering mode)");
    expect(section).toContain(
      "this review/retro does not run or gate on these verification commands",
    );
    expect(section).not.toContain("Role guidance:");
    expect(section).not.toContain("Implementers:");
    expect(section).not.toContain("Validators:");
    expect(section).not.toContain("Command notes:");
  });

  it("renders only available commands for a partial package.json fallback", () => {
    const section = verificationContractSection({
      schemaVersion: 1,
      source: "package_json_fallback",
      commands: { edit: "pnpm run lint", focusedTests: "pnpm run test" },
    });

    expect(section).toContain("Source: package_json_fallback (root package.json scripts)");
    expect(section).toContain("- edit: `pnpm run lint`");
    expect(section).toContain("- focusedTests: `pnpm run test`");
    expect(section).not.toContain("- fullGate:");
    expect(section).not.toContain("- realSurface:");
    expect(section).not.toContain("- generatedSync:");
    expect(section).not.toContain("Guidance:");
    expect(section).not.toContain("No verification commands are available");
  });

  it("renders a no-commands notice for source none while keeping role guidance and notes", () => {
    const section = verificationContractSection({
      schemaVersion: 1,
      source: "none",
      commands: {},
      guidance: "Declare .mountain/verification.json to supply project commands.",
    });

    expect(section).toContain("Source: none (no .mountain/verification.json");
    expect(section).toContain("No verification commands are available for this project.");
    expect(section).toContain("report that gap instead of inventing commands");
    expect(section).not.toContain("- edit:");
    expect(section).toContain("Guidance:\nDeclare .mountain/verification.json");
    expect(section).toContain("Role guidance:");
    expect(section).toContain("Command notes:");
  });
});
